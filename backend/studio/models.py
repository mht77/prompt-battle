import uuid

from django.conf import settings
from django.core.files.storage import storages
from django.core.validators import RegexValidator
from django.db import models
from django.utils import timezone

from .catalog import DEFAULT_MODEL


def studio_storage():
    return storages["studio"]


def default_daily_limit():
    return settings.STUDIO_DEFAULT_DAILY_LIMIT


validate_model_id = RegexValidator(
    r"^[A-Za-z0-9][A-Za-z0-9._-]*\Z", "Enter a model id such as gemini-nano-banana-3."
)


class ImageSettings(models.Model):
    studio_model = models.CharField(max_length=100, default=DEFAULT_MODEL, validators=[validate_model_id])
    game_model = models.CharField(max_length=100, default=DEFAULT_MODEL, validators=[validate_model_id])

    class Meta:
        verbose_name = verbose_name_plural = "image settings"

    def __str__(self):
        return "Image settings"

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)

    @classmethod
    def load(cls):
        return cls.objects.get_or_create(pk=1)[0]


class StudioProfile(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="studio_profile"
    )
    daily_limit = models.PositiveIntegerField(
        null=True,
        blank=True,
        default=default_daily_limit,
        help_text="Images per day, counted from 00:00 UTC. Leave empty for no limit.",
    )

    def __str__(self):
        return f"Studio profile of {self.user}"


class Conversation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="studio_conversations"
    )
    title = models.CharField(max_length=200)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-updated_at"]
        indexes = [models.Index(fields=["user", "-updated_at"])]

    def __str__(self):
        return str(self.id)


class Generation(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending"
        DONE = "done"
        FAILED = "failed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    conversation = models.ForeignKey(Conversation, on_delete=models.CASCADE, related_name="generations")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="studio_generations"
    )
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="children"
    )
    prompt = models.TextField()
    size = models.CharField(max_length=8)
    aspect_ratio = models.CharField(max_length=8)
    photo_count = models.PositiveSmallIntegerField(
        default=0, db_default=0, help_text="Photos the user added. The photos themselves are never stored."
    )
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    error_code = models.CharField(max_length=32, blank=True)
    error_message = models.TextField(blank=True)
    image = models.FileField(upload_to="studio/images/", storage=studio_storage, max_length=200, blank=True)
    preview = models.FileField(upload_to="studio/previews/", storage=studio_storage, max_length=200, blank=True)
    width = models.PositiveIntegerField(null=True, blank=True)
    height = models.PositiveIntegerField(null=True, blank=True)
    mime_type = models.CharField(max_length=50, blank=True)
    interaction_id = models.TextField(blank=True)
    model_name = models.CharField(max_length=100)
    input_tokens = models.PositiveIntegerField(null=True, blank=True)
    output_tokens = models.PositiveIntegerField(null=True, blank=True)
    estimated_cost = models.DecimalField(max_digits=10, decimal_places=4, null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    active_at = models.DateTimeField(
        default=timezone.now, help_text="Last sign of life; a pending row that goes quiet is expired."
    )
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["created_at"]
        indexes = [
            models.Index(fields=["user", "created_at"]),
            models.Index(fields=["conversation", "created_at"]),
            models.Index(fields=["status", "active_at"]),
        ]

    def __str__(self):
        return str(self.id)


class ReferenceImage(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    generation = models.ForeignKey(Generation, on_delete=models.CASCADE, related_name="references")
    source = models.ForeignKey(Generation, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    image = models.FileField(upload_to="studio/references/", storage=studio_storage, max_length=200)
    order = models.PositiveSmallIntegerField(default=0)
    markup = models.JSONField(
        null=True, blank=True, help_text="Set on a marked copy of the source: the typed text, and the comments with their places."
    )

    class Meta:
        ordering = ["order"]

    @property
    def is_markup(self):
        return self.markup is not None

    def __str__(self):
        return str(self.id)
