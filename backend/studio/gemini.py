import base64
import io
import logging
import math
import os
import time
from dataclasses import dataclass
from functools import lru_cache

from django.conf import settings
from google import genai
from google.genai import errors as genai_errors
from PIL import Image, ImageOps

from game.gemini import generate_fallback_image

from .errors import GenerationError

logger = logging.getLogger(__name__)

TIMEOUTS = {"1K": 180, "2K": 180, "4K": 300}
MODEL_CHECK_TIMEOUT = 10
MOCK_DELAY = 1.5

TIMEOUT_MESSAGE = "The image took too long to make. Please try again."
OVERLOADED_MESSAGE = "The image model is busy right now. Please try again in a minute."
UPSTREAM_MESSAGE = "Something went wrong while making the image. Please try again."
REFUSED_MESSAGE = "The model didn't make an image for this prompt. Try wording it differently."


@dataclass
class Result:
    image: bytes
    interaction_id: str = ""
    input_tokens: int | None = None
    output_tokens: int | None = None
    is_mock: bool = False


class PreviousInteractionRejected(Exception):
    pass


def _api_key():
    return os.environ.get("GEMINI_API_KEY")


def check_configured():
    if settings.DEBUG or (_api_key() and settings.STUDIO_GS_BUCKET_NAME):
        return
    logger.error("Studio needs both GEMINI_API_KEY and its own STUDIO_GS_BUCKET_NAME")
    raise GenerationError("not_configured", "Image generation isn't set up on this server yet.")


def _client(**http_options):
    return genai.Client(
        api_key=_api_key(),
        http_options={
            "api_version": "v1beta",
            # The SDK sends a failed call up to 5 times by default, and each may be billed.
            "retry_options": {"attempts": 1},
            **http_options,
        },
    )


def generate(*, model, prompt, size, aspect_ratio, images=(), previous_interaction_id=None, store=True):
    """Makes one image. `images` yields (bytes, mime_type) pairs to place before the prompt.

    Without `store` Gemini keeps no history of the call, so no later one can continue from it.
    """
    if not _api_key():
        return _mock(prompt, size, aspect_ratio)

    response_format = {"type": "image", "image_size": size}
    if aspect_ratio != "auto":
        response_format["aspect_ratio"] = aspect_ratio
    request = {
        "model": model,
        "input": prompt,
        "response_format": response_format,
        "timeout": TIMEOUTS[size],
    }
    image_parts = [
        {"type": "image", "mime_type": mime_type, "data": base64.b64encode(data).decode()}
        for data, mime_type in images
    ]
    if image_parts:
        request["input"] = [*image_parts, {"type": "text", "text": prompt}]
    if previous_interaction_id:
        request["previous_interaction_id"] = previous_interaction_id
    if not store:
        request["store"] = False

    with _client() as client:
        try:
            interaction = client.interactions.create(**request)
        except Exception as e:
            if previous_interaction_id and getattr(e, "status_code", None) in (400, 404):
                raise PreviousInteractionRejected from e
            raise _translate(e) from e
    return _read(interaction)


def _read(interaction):
    usage = interaction.usage
    result = Result(
        image=b"",
        interaction_id=interaction.id or "",
        input_tokens=usage and usage.total_input_tokens,
        output_tokens=usage and (usage.total_output_tokens or 0) + (usage.total_thought_tokens or 0),
    )
    if interaction.output_image and interaction.output_image.data:
        result.image = base64.b64decode(interaction.output_image.data)
        return result
    if interaction.status == "completed":
        raise GenerationError("refused", (interaction.output_text or "").strip()[:1000] or REFUSED_MESSAGE)
    logger.error("Interaction %s ended as %s without an image", interaction.id, interaction.status)
    raise GenerationError("upstream", UPSTREAM_MESSAGE)


def _translate(exc):
    # The SDK's interaction errors live in a private module, so match on what they expose.
    chain = [exc]
    while chain[-1].__cause__:
        chain.append(chain[-1].__cause__)
    status = next((e.status_code for e in chain if getattr(e, "status_code", None)), None)
    timed_out = any("Timeout" in cls.__name__ for e in chain for cls in type(e).__mro__)

    if timed_out or status in (408, 504):
        logger.warning("Gemini timed out: %s", exc)
        return GenerationError("timeout", TIMEOUT_MESSAGE)
    if status in (429, 503):
        logger.warning("Gemini is overloaded: %s", exc)
        return GenerationError("overloaded", OVERLOADED_MESSAGE)
    logger.error("Gemini call failed", exc_info=exc)
    return GenerationError("upstream", UPSTREAM_MESSAGE)


def model_exists(model):
    """True or False when Gemini answered, None when it couldn't be checked."""
    if not _api_key():
        return None
    try:
        with _client(timeout=MODEL_CHECK_TIMEOUT * 1000) as client:
            client.models.get(model=model)
        return True
    except genai_errors.APIError as e:
        if e.code == 404:
            return False
        logger.warning("Could not check model %s: %s", model, e)
    except Exception as e:
        logger.warning("Could not check model %s: %s", model, e)
    return None


def _mock(prompt, size, aspect_ratio):
    time.sleep(MOCK_DELAY)
    if "refuse" in prompt.lower():
        raise GenerationError("refused", "Mock mode: this prompt asked to be refused.")
    detailed = "mock-detailed" in prompt  # noise, for a file as large as a real one
    encoded = _mock_image("" if detailed else prompt, size, aspect_ratio, detailed)
    return Result(image=base64.b64decode(encoded), is_mock=True)


@lru_cache(maxsize=4)
def _mock_image(prompt, size, aspect_ratio, detailed):
    width, height = (1, 1) if aspect_ratio == "auto" else map(int, aspect_ratio.split(":"))
    side = int(size[0]) * 1024
    dimensions = (
        round(side * math.sqrt(width / height)),
        round(side * math.sqrt(height / width)),
    )
    if detailed:
        image = Image.effect_noise(dimensions, 60).convert("RGB")
    else:
        base = Image.open(io.BytesIO(generate_fallback_image(prompt)))
        image = ImageOps.pad(base, dimensions, color=base.getpixel((0, 0)))
    out = io.BytesIO()
    image.save(out, "JPEG", quality=90)
    return base64.b64encode(out.getvalue())
