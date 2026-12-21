import json
import uuid

from asgiref.sync import sync_to_async
from django.contrib.auth import get_user_model, login, logout
from django.contrib.auth.hashers import make_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import IntegrityError
from django.db.models import OuterRef, Subquery
from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
from django.middleware.csrf import get_token
from django.urls import reverse
from django.utils.http import content_disposition_header
from django.utils.text import slugify
from django.views.csrf import csrf_failure as default_csrf_failure
from django.views.decorators.debug import sensitive_variables
from django.views.defaults import bad_request as default_bad_request
from django.views.defaults import server_error as default_server_error
from google.api_core.exceptions import NotFound

from . import images, services
from .catalog import DEFAULT_SIZE, SIZE_WEIGHTS, SIZES, get_model
from .errors import ApiError, error_response, invalid, not_found
from .middleware import URLCONF, is_studio
from .models import Conversation, Generation, ImageSettings, ReferenceImage

User = get_user_model()

AUTH_BACKEND = "django.contrib.auth.backends.ModelBackend"
MAX_REFERENCES = 4
# Two tokens a character still fits the smallest model limit (65,536), with room for images.
MAX_PROMPT_CHARS = 20_000
MAX_TITLE_CHARS = 200
MAX_COMMENTS = 20
STREAM_CHUNK = 256 * 1024


def api(login_required=True, **handlers):
    """A JSON view dispatching on method, e.g. api(GET=show, DELETE=remove)."""

    def view(request, **kwargs):
        try:
            handler = handlers.get("GET" if request.method == "HEAD" else request.method)
            if not handler:
                return error_response("invalid", "Method not allowed.", status=405)
            if login_required and not request.user.is_authenticated:
                raise ApiError("unauthenticated", "Please log in.")
            response = handler(request, **kwargs)
            if isinstance(response, dict):
                response = JsonResponse(response)
            response.setdefault("Cache-Control", "no-store")
            return response
        except ApiError as e:
            return error_response(e.code, e.message, e.fields)

    return view


def _text(value):
    """User text that any database can store: no NULs, no lone surrogates."""
    if not isinstance(value, str):
        return ""
    return value.replace("\x00", "").encode("utf-8", "replace").decode()


def _json(request):
    if request.content_type != "application/json":
        raise ApiError("invalid", "The request wasn't understood.")
    return _parse(request.body)


def _json_and_photos(request):
    """Reads plain JSON, or a form with the JSON in `data` next to the files in `photos` and `markup`."""
    if request.content_type != "multipart/form-data":
        return _json(request), []
    return _parse(request.POST.get("data", "")), request.FILES.getlist("photos")


def _parse(body):
    try:
        data = json.loads(body)
    except ValueError:
        data = None
    if not isinstance(data, dict):
        raise ApiError("invalid", "The request wasn't understood.")
    return data


def _uuid(value, field):
    try:
        return uuid.UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise invalid(field, "This isn't a valid id.") from None


def _me(request):
    get_token(request)
    user = request.user
    model = get_model(ImageSettings.load().studio_model)
    return {
        "user": {
            "username": user.username,
            "email": user.email,
            "usage": _usage(user),
        }
        if user.is_authenticated
        else None,
        "config": {
            "model_label": model.label,
            "sizes": SIZES,
            "default_size": DEFAULT_SIZE,
            "size_weights": SIZE_WEIGHTS,
            "aspect_ratios": model.aspect_ratios,
            "max_comments": MAX_COMMENTS,
            "max_references": MAX_REFERENCES,
            "max_prompt_chars": MAX_PROMPT_CHARS,
        },
    }


def _usage(user):
    services.expire_stale(user)
    return services.get_usage(user)


@sensitive_variables("data", "password")
def _signup(request):
    data = _json(request)
    username = User.normalize_username(_text(data.get("username")).strip())
    email = User.objects.normalize_email(_text(data.get("email")).strip())
    password = _text(data.get("password"))

    user = User(username=username, email=email)
    errors = {}
    try:
        user.clean_fields(exclude=["password"])
    except ValidationError as e:
        errors = e.message_dict
    if not email:
        errors["email"] = ["Enter your email address."]
    if "username" not in errors and User.objects.filter(username__iexact=username).exists():
        errors["username"] = ["This username is taken."]
    if "email" not in errors and User.objects.filter(email__iexact=email).exists():
        errors["email"] = ["An account with this email already exists."]
    if not password:
        errors["password"] = ["Choose a password."]
    else:
        try:
            validate_password(password, user)
        except ValidationError as e:
            errors["password"] = e.messages
    if errors:
        raise ApiError("invalid", "Please check the highlighted fields.", errors)

    try:
        user = User.objects.create_user(username, email, password, is_active=False)
    except IntegrityError:
        raise invalid("username", "This username is taken.") from None
    services.get_profile(user)
    return JsonResponse({"status": "pending"}, status=201)


def _find_user(username):
    exact = User.objects.filter(username=username).first()
    if exact:
        return exact
    matches = User.objects.filter(username__iexact=username)[:2]
    return matches[0] if len(matches) == 1 else None


@sensitive_variables("data", "password")
def _login(request):
    data = _json(request)
    user = _find_user(User.normalize_username(_text(data.get("username")).strip()))
    password = _text(data.get("password"))
    if not user:
        make_password(password)  # same response time as a wrong password
    if not user or not user.check_password(password):
        raise ApiError("bad_credentials", "Wrong username or password.")
    if not user.is_active:
        raise ApiError("pending", "Your account is waiting for approval.")
    login(request, user, backend=AUTH_BACKEND)
    return _me(request)


def _logout(request):
    logout(request)
    return HttpResponse(status=204)


def _conversations(user):
    latest = (
        Generation.objects.filter(conversation=OuterRef("pk"), status=Generation.Status.DONE)
        .exclude(preview="")
        .order_by("-created_at")
        .values("pk")[:1]
    )
    return Conversation.objects.filter(user=user, deleted_at=None).annotate(latest_image_id=Subquery(latest))


def _get_conversation(user, pk):
    conversation = _conversations(user).filter(pk=pk).first()
    if not conversation:
        raise not_found()
    return conversation


def _list_conversations(request):
    return {"conversations": [_conversation_json(c) for c in _conversations(request.user)]}


def _show_conversation(request, pk):
    services.expire_stale(request.user)
    conversation = _get_conversation(request.user, pk)
    generations = conversation.generations.prefetch_related("references")
    return {
        "conversation": _conversation_json(conversation),
        "generations": [_generation_json(g) for g in generations],
    }


def _rename_conversation(request, pk):
    title = " ".join(_text(_json(request).get("title")).split())
    if not title:
        raise invalid("title", "Enter a title.")
    if len(title) > MAX_TITLE_CHARS:
        raise invalid("title", f"Keep the title under {MAX_TITLE_CHARS} characters.")
    conversation = _get_conversation(request.user, pk)
    conversation.title = title
    conversation.save(update_fields=["title"])
    return {"conversation": _conversation_json(conversation)}


def _delete_conversation(request, pk):
    services.delete_conversation(_get_conversation(request.user, pk))
    return HttpResponse(status=204)


def _create_generation(request):
    data, files = _json_and_photos(request)
    generation_id = _uuid(data.get("id"), "id")
    if existing := services.check_id(request.user, generation_id):
        return _generation_response(request.user, existing.pk)

    text = _text(data.get("prompt")).strip()
    comments = _read_comments(data.get("comments") or [])
    prompt = services.compose_prompt(text, [comment["text"] for comment in comments])
    if not prompt:
        raise invalid("prompt", "Describe the image you want.")
    if len(prompt) > MAX_PROMPT_CHARS:
        raise invalid("prompt", f"Keep the prompt under {MAX_PROMPT_CHARS:,} characters.")
    size = data.get("size") or DEFAULT_SIZE
    if size not in SIZES:
        raise invalid("size", "Pick one of the listed sizes.")
    aspect_ratio = data.get("aspect_ratio") or "auto"
    model = _current_model(aspect_ratio)
    conversation_id = data.get("conversation_id")
    conversation_id = _uuid(conversation_id, "conversation_id") if conversation_id else None
    sources = _find_sources(request.user, data.get("references") or [], MAX_REFERENCES - len(files))
    markup = _read_markup(request, data, conversation_id, text, comments)
    photos = _read_photos(files)

    generation, created = services.start_generation(
        request.user,
        generation_id,
        prompt=prompt,
        size=size,
        aspect_ratio=aspect_ratio,
        model=model,
        conversation_id=conversation_id,
        sources=sources,
        photo_count=len(photos),
        markup=markup,
    )
    if created:
        services.run_generation(generation, sources, photos, markup)
    return _generation_response(request.user, generation.pk)


def _retry_generation(request, pk):
    original = services.find_generation(request.user, pk)
    if not original:
        raise not_found()
    data, files = _json_and_photos(request)
    generation_id = _uuid(data.get("id"), "id")
    if existing := services.check_id(request.user, generation_id):
        return _generation_response(request.user, existing.pk)
    if len(files) != original.photo_count:
        raise invalid("photos", "Photos aren't kept, so this can't be tried again. Add the photo to a new prompt.")
    photos = _read_photos(files)

    generation, created = services.start_generation(
        request.user,
        generation_id,
        prompt=original.prompt,
        size=original.size,
        aspect_ratio=original.aspect_ratio,
        model=_current_model(original.aspect_ratio),
        conversation_id=original.conversation_id,
        photo_count=len(photos),
        retry_of=original,
    )
    if created:
        services.run_generation(generation, photos=photos)
    return _generation_response(request.user, generation.pk)


def _current_model(aspect_ratio):
    model = get_model(ImageSettings.load().studio_model)
    if aspect_ratio not in model.aspect_ratios:
        raise invalid("aspect_ratio", f"{model.label} can't make this shape. Pick another one.")
    return model.id


def _read_photos(files):
    photos = [images.read_photo(file) for file in files]
    if None in photos:
        raise invalid("photos", "Only photos can be added. Remove this one and pick another.")
    return photos


def _read_comments(comments):
    """The comments on a marked image. Each is a pin with `x` and `y` or a drawing with a `box`, in percent."""
    if not isinstance(comments, list):
        raise invalid("comments", "Your comments couldn't be read. Add them again.")
    if len(comments) > MAX_COMMENTS:
        raise invalid("comments", f"Add at most {MAX_COMMENTS} comments.")
    return [_read_comment(comment if isinstance(comment, dict) else {}) for comment in comments]


def _read_comment(comment):
    text = " ".join(_text(comment.get("text")).split())
    if "box" in comment:
        box = comment["box"] if isinstance(comment["box"], list) else []
        fits = len(box) == 4 and all(map(_is_percent, box)) and box[0] <= box[2] and box[1] <= box[3]
        found = {"box": box}
    else:
        place = [comment.get("x"), comment.get("y")]
        fits = all(map(_is_percent, place))
        found = {"x": place[0], "y": place[1]}
    if not text or not fits:
        raise invalid("comments", "Your comments couldn't be read. Add them again.")
    return {"text": text, **found}


def _is_percent(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 100


def _read_markup(request, data, conversation_id, text, comments):
    marked_id = data.get("marked_generation_id")
    file = request.FILES.get("markup")
    if not marked_id and not file and not comments:
        return None
    if not marked_id or not file:
        raise invalid("markup", "Your marks didn't arrive. Add them again.")
    found = services.find_sources(request.user, [_uuid(marked_id, "marked_generation_id")])
    if not found or found[0].conversation_id != conversation_id:
        raise invalid(
            "marked_generation_id", "The image you marked isn't available any more. Remove the marks and try again."
        )
    image = images.read_photo(file)
    if not image:
        raise invalid("markup", "Your marks couldn't be read. Remove them and mark up the image again.")
    return services.Markup(found[0], image, text, comments)


def _find_sources(user, ids, limit):
    unusable = invalid("references", "An image you picked isn't available any more. Remove it and try again.")
    if not isinstance(ids, list):
        raise unusable
    try:
        ids = list(dict.fromkeys(uuid.UUID(id) for id in ids))
    except (ValueError, TypeError, AttributeError):
        raise unusable from None
    if len(ids) > limit:
        raise invalid("references", f"Pick at most {MAX_REFERENCES} images.")
    sources = services.find_sources(user, ids)
    if sources is None:
        raise unusable
    return sources


def _show_generation(request, pk):
    services.expire_stale(request.user)
    return _generation_response(request.user, pk)


def _generation_response(user, pk):
    generation = services.find_generation(user, pk)
    if not generation:
        raise not_found()
    return {
        "conversation": _conversation_json(_get_conversation(user, generation.conversation_id)),
        "generation": _generation_json(generation),
        "usage": services.get_usage(user),
    }


class FileStream:
    """Feeds a file to ASGI in chunks; Django reads a sync iterator into memory whole."""

    def __init__(self, file, first_chunk):
        self.file = file
        self.first_chunk = first_chunk

    async def __aiter__(self):
        chunk, self.first_chunk = self.first_chunk, None
        while chunk:
            yield chunk
            chunk = await sync_to_async(self.file.read, thread_sensitive=False)(STREAM_CHUNK)

    def close(self):
        self.file.close()


def _open_for_streaming(field):
    storage = field.storage
    if hasattr(storage, "bucket"):
        # The storage backend's own file downloads the whole blob before the first byte.
        return storage.bucket.blob(field.name).open("rb", chunk_size=storage.blob_chunk_size)
    return storage.open(field.name)


def _file_response(field, content_type, filename=None):
    try:
        file = _open_for_streaming(field)
        first_chunk = file.read(STREAM_CHUNK)
    except (FileNotFoundError, NotFound):
        raise not_found() from None
    # No Content-Length: Cloud Run rejects unchunked HTTP/1 responses over 32 MB.
    response = StreamingHttpResponse(FileStream(file, first_chunk), content_type=content_type)
    response["Cache-Control"] = "private, max-age=31536000, immutable"
    response["X-Content-Type-Options"] = "nosniff"
    if filename:
        response["Content-Disposition"] = content_disposition_header(True, filename)
    return response


def _get_image(request, pk):
    generation = services.find_generation(request.user, pk)
    if not generation or not generation.image:
        raise not_found()
    return generation


def _serve_image(request, pk):
    generation = _get_image(request, pk)
    return _file_response(generation.image, generation.mime_type)


def _serve_preview(request, pk):
    return _file_response(_get_image(request, pk).preview, "image/jpeg")


def _serve_download(request, pk):
    generation = _get_image(request, pk)
    name = slugify(generation.prompt[:80], allow_unicode=True)[:50].strip("-") or "image"
    extension = generation.image.name.rpartition(".")[2]
    return _file_response(
        generation.image, generation.mime_type, f"{name}-{generation.size.lower()}.{extension}"
    )


def _serve_reference(request, pk):
    reference = ReferenceImage.objects.filter(
        pk=pk, generation__user=request.user, generation__conversation__deleted_at=None
    ).first()
    if not reference:
        raise not_found()
    return _file_response(reference.image, services.REFERENCE_MIME_TYPE)


def _url(name, pk):
    return reverse(f"studio:{name}", urlconf=URLCONF, kwargs={"pk": pk})


def _conversation_json(conversation):
    return {
        "id": str(conversation.pk),
        "title": conversation.title,
        "updated_at": conversation.updated_at,
        "thumbnail_url": _url("preview", conversation.latest_image_id) if conversation.latest_image_id else None,
    }


def _generation_json(generation):
    done = generation.status == Generation.Status.DONE
    failed = generation.status == Generation.Status.FAILED
    return {
        "id": str(generation.pk),
        "prompt": generation.prompt,
        "size": generation.size,
        "aspect_ratio": generation.aspect_ratio,
        "status": generation.status,
        "error": {"code": generation.error_code, "message": generation.error_message} if failed else None,
        "width": generation.width if done else None,
        "height": generation.height if done else None,
        "image_url": _url("image", generation.pk) if done else None,
        "preview_url": _url("preview", generation.pk) if done else None,
        "download_url": _url("download", generation.pk) if done else None,
        "references": [
            {
                "id": str(reference.pk),
                "source_id": str(reference.source_id) if reference.source_id else None,
                "url": _url("reference", reference.pk),
                "is_markup": reference.is_markup,
            }
            for reference in generation.references.all()
        ],
        "photo_count": generation.photo_count,
        "created_at": generation.created_at,
    }


def _is_studio_api(request):
    return is_studio(request) and request.path.startswith("/api/")


def csrf_failure(request, reason="", **kwargs):
    if _is_studio_api(request):
        return error_response("csrf", "Your session changed. Reload the page and try again.")
    return default_csrf_failure(request, reason=reason, **kwargs)


def api_not_found(request, **kwargs):
    return error_response("not_found", "There's nothing here.")


def bad_request(request, exception):
    if _is_studio_api(request):
        return error_response("invalid", "The request wasn't understood.")
    return default_bad_request(request, exception)


def server_error(request):
    if _is_studio_api(request):
        return error_response("server_error", "Something went wrong. Please try again.")
    return default_server_error(request)


me = api(login_required=False, GET=_me)
signup = api(login_required=False, POST=_signup)
log_in = api(login_required=False, POST=_login)
log_out = api(login_required=False, POST=_logout)
conversations = api(GET=_list_conversations)
conversation = api(GET=_show_conversation, PATCH=_rename_conversation, DELETE=_delete_conversation)
generations = api(POST=_create_generation)
generation = api(GET=_show_generation)
retry = api(POST=_retry_generation)
image = api(GET=_serve_image)
preview = api(GET=_serve_preview)
download = api(GET=_serve_download)
reference = api(GET=_serve_reference)
