import logging
import threading
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.core.files.base import ContentFile
from django.db import IntegrityError, close_old_connections, transaction
from django.db.models import Case, FloatField, Q, Sum, Value, When
from django.db.models.functions import Coalesce
from django.utils import timezone

from . import gemini, images
from .catalog import DEFAULT_MODEL, SIZE_WEIGHTS, get_model
from .errors import ApiError, GenerationError, not_found
from .models import Conversation, Generation, ImageSettings, ReferenceImage, StudioProfile

logger = logging.getLogger(__name__)

MAX_PENDING = 3
PENDING_EXPIRY = timedelta(minutes=12)
QUEUE_CHECK_SECONDS = 20
TITLE_LENGTH = 60
REFERENCE_MIME_TYPE = "image/jpeg"
MARKUP_NOTE = (
    "Edit {clean}. Attached picture {marked} of {total} is a copy of that same image with the user's marks drawn on it. "
    "Use this marked copy only as a guide: its pins and drawings show where each change goes. "
    "Each numbered comment below belongs to the pin or drawing with the same number, and also says where that is, "
    "in percent of the image's width and height. "
    "Change only what the request asks for and keep everything else in the image exactly the same. "
    "The result must not show any of the drawn lines, numbers or pins.\n\n"
    "Request:\n"
)

# Bounds memory: the responses of everything in flight are held in RAM.
_large_slots = threading.BoundedSemaphore(2)
_small_slots = threading.BoundedSemaphore(2)


@dataclass
class Markup:
    """What the user marked on `generation`: a JPEG copy with the marks, the typed text, and the comments.

    A comment is {"text", "x", "y"} for a pin or {"text", "box": [left, top, right, bottom]} for a drawing, in percent.
    """

    generation: Generation
    image: bytes
    text: str
    comments: list


class Abandoned(Exception):
    """The row expired, or its conversation or user is gone, before Gemini was called."""


def get_game_model():
    """The model the game should use. Safe to call from a worker thread; never raises."""
    close_old_connections()
    try:
        model = ImageSettings.objects.filter(pk=1).values_list("game_model", flat=True).first()
        return model or DEFAULT_MODEL
    except Exception:
        logger.exception("Could not read the game's image model")
        return DEFAULT_MODEL
    finally:
        close_old_connections()


def get_profile(user):
    return StudioProfile.objects.get_or_create(user=user)[0]


def today_start():
    return timezone.now().replace(hour=0, minute=0, second=0, microsecond=0)


def counted_today():
    """Generations that count towards the daily limit: all but the ones that cost nothing."""
    # Gemini may still finish, and bill, a call that timed out here.
    unbilled = Q(status=Generation.Status.FAILED, interaction_id="", output_tokens=None) & ~Q(error_code="timeout")
    return Q(created_at__gte=today_start()) & ~unbilled


def used_today():
    """An aggregate over generations: what today's use of the daily limit adds up to."""
    cases = [When(size=size, then=Value(weight)) for size, weight in SIZE_WEIGHTS.items()]
    weight = Case(*cases, default=Value(1), output_field=FloatField())
    return Coalesce(Sum(weight, filter=counted_today()), 0.0)


def _used_today(user):
    return Generation.objects.filter(user=user).aggregate(used=used_today())["used"]


def get_usage(user):
    return {
        "used_today": _used_today(user),
        "daily_limit": get_profile(user).daily_limit,
    }


def expire_stale(user):
    now = timezone.now()
    Generation.objects.filter(
        user=user, status=Generation.Status.PENDING, active_at__lt=now - PENDING_EXPIRY
    ).update(
        status=Generation.Status.FAILED,
        error_code="timeout",
        error_message=gemini.TIMEOUT_MESSAGE,
        finished_at=now,
    )


def find_generation(user, generation_id):
    return (
        Generation.objects.select_related("conversation")
        .prefetch_related("references")
        .filter(pk=generation_id, user=user, conversation__deleted_at=None)
        .first()
    )


def check_id(user, generation_id):
    """Returns the user's generation if it exists already, so reposts are never billed."""
    existing = find_generation(user, generation_id)
    if not existing and Generation.objects.filter(pk=generation_id).exists():
        raise not_found()
    return existing


def find_sources(user, generation_ids):
    """The user's finished images with these ids, or None if any of them can't be used."""
    found = (
        Generation.objects.filter(user=user, status=Generation.Status.DONE, conversation__deleted_at=None)
        .exclude(image="")
        .in_bulk(generation_ids)
    )
    return [found[id] for id in generation_ids] if len(found) == len(generation_ids) else None


def start_generation(
    user,
    generation_id,
    *,
    prompt,
    size,
    aspect_ratio,
    model,
    conversation_id=None,
    sources=(),
    photo_count=0,
    markup=None,
    retry_of=None,
):
    """Returns (generation, created). Pass the same `sources` and `markup` on to run_generation."""
    get_profile(user)
    try:
        with transaction.atomic():
            profile = StudioProfile.objects.select_for_update().get(user=user)
            if existing := check_id(user, generation_id):
                return existing, False

            conversation = None
            if conversation_id:
                conversation = (
                    Conversation.objects.select_for_update()
                    .filter(pk=conversation_id, user=user, deleted_at=None)
                    .first()
                )
                if not conversation:
                    raise not_found()

            expire_stale(user)
            _check_limits(user, profile, conversation, size)

            now = timezone.now()
            if conversation:
                conversation.updated_at = now
                conversation.save(update_fields=["updated_at"])
            else:
                conversation = Conversation.objects.create(user=user, title=make_title(prompt))
            parent = retry_of.parent if retry_of else markup.generation if markup else latest_image(conversation)
            generation = Generation.objects.create(
                id=generation_id,
                conversation=conversation,
                user=user,
                parent=parent,
                prompt=prompt,
                size=size,
                aspect_ratio=aspect_ratio,
                model_name=model,
                photo_count=photo_count,
            )
            # Named before they are copied, so if that fails a retry fails too instead of leaving them out.
            if retry_of:
                copies = [(r.source_id, r.image.name, r.markup) for r in retry_of.references.all()]
            else:
                originals = [(source, None) for source in sources]
                if markup:
                    originals.insert(0, (markup.generation, {"text": markup.text, "comments": markup.comments}))
                copies = [
                    (original.pk, f"studio/references/{_random_name('jpg')}", details) for original, details in originals
                ]
            ReferenceImage.objects.bulk_create(
                ReferenceImage(generation=generation, source_id=source_id, image=name, order=order, markup=details)
                for order, (source_id, name, details) in enumerate(copies)
            )
            return generation, True
    except IntegrityError:
        # Another user took this id in the same instant.
        raise not_found() from None


def _check_limits(user, profile, conversation, size):
    pending = Generation.objects.filter(user=user, status=Generation.Status.PENDING)
    if conversation and pending.filter(conversation=conversation).exists():
        raise ApiError("busy", "This conversation is still making an image. Wait for it to finish.")
    if pending.count() >= MAX_PENDING:
        raise ApiError("busy", f"You already have {MAX_PENDING} images in progress. Wait for one to finish.")
    limit = profile.daily_limit
    if limit is None:
        return
    left = limit - _used_today(user)
    if left < min(SIZE_WEIGHTS.values()):
        raise ApiError(
            "daily_limit", f"You've reached your limit of {limit} images for today. It resets at 00:00 UTC."
        )
    if left < SIZE_WEIGHTS[size]:
        raise ApiError(
            "daily_limit",
            f"A {size} image counts as {SIZE_WEIGHTS[size]:g}, and you have {left:g} left today. Choose a smaller size.",
        )


def make_title(prompt):
    title = " ".join(prompt.split())
    return title if len(title) <= TITLE_LENGTH else title[: TITLE_LENGTH - 1].rstrip() + "…"


def latest_image(conversation):
    return (
        conversation.generations.filter(status=Generation.Status.DONE)
        .exclude(image="")
        .order_by("-created_at")
        .first()
    )


def run_generation(generation, sources=(), photos=(), markup=None):
    """Makes the image. Blocks until the row is finished, and always leaves it non-pending.

    `photos` are JPEG bytes that go to Gemini and nowhere else.
    """
    result = None
    references = []
    try:
        references = list(generation.references.all())
        if markup:
            [reference] = [r for r in references if r.is_markup]
            reference.image.storage.save(reference.image.name, ContentFile(markup.image))
        if sources:
            _copy_sources(sources, [r for r in references if not r.is_markup])
        gemini.check_configured()
        with _slot(generation):
            result = _call_gemini(generation, references, photos)
            _finish(generation, result)
    except GenerationError as e:
        _fail(generation, e.code, e.message, result)
    except Abandoned:
        _fail(generation, "upstream", gemini.UPSTREAM_MESSAGE)
        if Conversation.objects.get(pk=generation.conversation_id).deleted_at:
            delete_files(r.image.name for r in references)  # they may have been saved after the deletion
    except Exception:
        logger.exception("Generation %s failed", generation.pk)
        _fail(generation, "upstream", gemini.UPSTREAM_MESSAGE, result)


def _copy_sources(sources, references):
    for source, reference in zip(sources, references, strict=True):
        with source.image.storage.open(source.image.name) as file:
            data = images.make_reference(file)
        reference.image.storage.save(reference.image.name, ContentFile(data))


def _random_name(extension):
    return f"{uuid.uuid4().hex}.{extension}"


@contextmanager
def _slot(generation):
    slots = _large_slots if generation.size == "4K" else _small_slots
    # Waiting and the Gemini call can take minutes; don't sit on a database connection.
    close_old_connections()
    while not slots.acquire(timeout=QUEUE_CHECK_SECONDS):
        _keep_alive(generation)
        close_old_connections()
    try:
        yield
    finally:
        slots.release()


def _keep_alive(generation):
    alive = Generation.objects.filter(
        pk=generation.pk,
        status=Generation.Status.PENDING,
        conversation__deleted_at=None,
        user__is_active=True,
    ).update(active_at=timezone.now())
    if not alive:
        raise Abandoned


def _call_gemini(generation, references, photos):
    _keep_alive(generation)
    model = generation.model_name
    parent = generation.parent
    marked = next(((n, reference.markup) for n, reference in enumerate(references, 1) if reference.is_markup), None)
    references = [reference.image for reference in references]
    previous_id = None
    if parent and parent.model_name == model and not photos and not parent.photo_count:
        previous_id = parent.interaction_id
    request = {
        "model": model,
        "size": generation.size,
        "aspect_ratio": generation.aspect_ratio,
        "store": not photos,
    }
    # Nothing below may query before Gemini answers, or the connection stays open for minutes.
    close_old_connections()
    if previous_id:
        try:
            return gemini.generate(
                **request,
                prompt=_prompt(generation, marked, len(references)),
                images=_read_images(references),
                previous_interaction_id=previous_id,
            )
        except gemini.PreviousInteractionRejected:
            logger.warning("Interaction of generation %s is gone; sending its image instead", parent.pk)
            _keep_alive(generation)
            close_old_connections()
    return gemini.generate(
        **request,
        prompt=_prompt(generation, marked, len(references) + len(photos), parent),
        images=_read_images(references, parent, photos),
    )


def _prompt(generation, marked, total, parent=None):
    """What Gemini is told. `marked` is the place and markup of the marked reference, and `parent` is sent first."""
    if not marked:
        return generation.prompt
    place, markup = marked
    if parent:
        note = MARKUP_NOTE.format(clean="attached picture 1", marked=place + 1, total=total + 1)
    else:
        note = MARKUP_NOTE.format(clean="the last image you made", marked=place, total=total)
    return note + compose_prompt(markup["text"], [f"{_place(c)}: {c['text']}" for c in markup["comments"]])


def compose_prompt(text, comments):
    """The typed text, then the numbered comments."""
    numbered = "\n".join(f"{n}. {comment}" for n, comment in enumerate(comments, 1))
    return "\n\n".join(filter(None, [text, numbered]))


def _place(comment):
    if "box" not in comment:
        return f"At {comment['x']:.0f}% from the left, {comment['y']:.0f}% from the top"
    left, top, right, bottom = (f"{side:.0f}%" for side in comment["box"])
    return f"In the drawn area from {left} to {right} across and {top} to {bottom} down"


def _read_images(references, parent=None, photos=()):
    """Yields one (bytes, mime_type) at a time, so that only the encoded request is ever held whole."""
    if parent:
        with parent.image.storage.open(parent.image.name) as file:
            data = images.make_reference(file)
        yield data, REFERENCE_MIME_TYPE
    for reference in references:
        with reference.storage.open(reference.name) as file:
            yield file.read(), REFERENCE_MIME_TYPE
    for photo in photos:
        yield photo, REFERENCE_MIME_TYPE


def _finish(generation, result):
    rendered = images.render_output(result.image)
    try:
        generation.image.save(_random_name(rendered.extension), ContentFile(result.image), save=False)
        result.image = b""
        generation.preview.save(_random_name("jpg"), ContentFile(rendered.preview), save=False)
        kept = _mark_done(generation, result, rendered)
    except Exception:
        delete_files([generation.image.name, generation.preview.name])
        raise
    if not kept:
        delete_files([generation.image.name, generation.preview.name])


def _mark_done(generation, result, rendered):
    """Returns whether the files are still wanted."""
    with transaction.atomic():
        conversation = Conversation.objects.select_for_update().get(pk=generation.conversation_id)
        kept = not conversation.deleted_at
        now = timezone.now()
        # An image that arrives after the row expired was still paid for, so it counts and is kept.
        Generation.objects.filter(pk=generation.pk).update(
            status=Generation.Status.DONE,
            error_code="",
            error_message="",
            image=generation.image.name if kept else "",
            preview=generation.preview.name if kept else "",
            width=rendered.width,
            height=rendered.height,
            mime_type=rendered.mime_type,
            finished_at=now,
            **_billing(generation, result),
        )
        if kept:
            conversation.updated_at = now
            conversation.save(update_fields=["updated_at"])
    return kept


def _billing(generation, result):
    cost = Decimal(0) if result.is_mock else get_model(generation.model_name).price(generation.size)
    return {
        "interaction_id": result.interaction_id,
        "input_tokens": result.input_tokens,
        "output_tokens": result.output_tokens,
        "estimated_cost": cost,
    }


def _fail(generation, code, message, result=None):
    Generation.objects.filter(pk=generation.pk, status=Generation.Status.PENDING).update(
        status=Generation.Status.FAILED,
        error_code=code,
        error_message=message,
        finished_at=timezone.now(),
        **(_billing(generation, result) if result else {}),
    )


def delete_conversation(conversation):
    with transaction.atomic():
        conversation = Conversation.objects.select_for_update().get(pk=conversation.pk)
        conversation.deleted_at = timezone.now()
        conversation.save(update_fields=["deleted_at"])
        generations = Generation.objects.filter(conversation=conversation)
        references = ReferenceImage.objects.filter(generation__conversation=conversation)
        names = {name for pair in generations.values_list("image", "preview") for name in pair if name}
        names.update(references.values_list("image", flat=True))
        generations.update(image="", preview="")
        references.delete()
        ReferenceImage.objects.filter(source__conversation=conversation).update(source=None)
        transaction.on_commit(lambda: delete_files(names))


def delete_files(names):
    storage = Generation._meta.get_field("image").storage
    for name in filter(None, names):
        try:
            storage.delete(name)
        except Exception:
            logger.exception("Could not delete %s", name)
