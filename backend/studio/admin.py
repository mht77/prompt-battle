from django import forms
from django.contrib import admin, messages
from django.contrib.auth.admin import UserAdmin
from django.contrib.auth.models import User
from django.db.models import Count, DecimalField, FloatField, IntegerField, OuterRef, Subquery, Sum
from django.db.models.functions import Coalesce
from django.http import HttpResponseRedirect
from django.urls import reverse
from django.utils.html import format_html, format_html_join

from . import gemini, services
from .catalog import KNOWN_MODELS, SIZE_WEIGHTS, SIZES
from .models import Generation, ImageSettings, StudioProfile

DONE = Generation.Status.DONE
WEIGHTS = ", ".join(f"{size} counts as {weight}" for size, weight in SIZE_WEIGHTS.items())


class ModelIdInput(forms.TextInput):
    def render(self, name, value, attrs=None, renderer=None):
        list_id = f"{name}-known-models"
        attrs = {**(attrs or {}), "list": list_id, "size": 40, "autocomplete": "off"}
        options = format_html_join("", '<option value="{}">{}</option>', ((m.id, m.label) for m in KNOWN_MODELS.values()))
        return format_html(
            '{}<datalist id="{}">{}</datalist>', super().render(name, value, attrs, renderer), list_id, options
        )


class ImageSettingsForm(forms.ModelForm):
    class Meta:
        model = ImageSettings
        fields = ["studio_model", "game_model"]
        widgets = {"studio_model": ModelIdInput, "game_model": ModelIdInput}

    def clean(self):
        data = super().clean()
        self.unchecked = []
        results = {}
        for field in self.changed_data:
            model = data.get(field)
            if not model:
                continue
            if model not in results:
                results[model] = gemini.model_exists(model)
            if results[model] is False:
                self.add_error(field, "Gemini has no model with this id.")
            elif results[model] is None:
                self.unchecked.append(model)
        return data


@admin.register(ImageSettings)
class ImageSettingsAdmin(admin.ModelAdmin):
    form = ImageSettingsForm
    readonly_fields = ["known_models"]
    fieldsets = [(None, {"fields": ["studio_model", "game_model", "known_models"]})]

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def changelist_view(self, request, extra_context=None):
        settings = ImageSettings.load()
        return HttpResponseRedirect(reverse("admin:studio_imagesettings_change", args=[settings.pk]))

    def save_model(self, request, obj, form, change):
        super().save_model(request, obj, form, change)
        if form.unchecked:
            messages.warning(
                request, f"Saved, but Gemini couldn't confirm that these exist: {', '.join(sorted(set(form.unchecked)))}."
            )

    @admin.display(description="Known models, price per image")
    def known_models(self, obj):
        rows = format_html_join(
            "",
            "<tr><td>{}</td><td><code>{}</code></td><td>{}</td></tr>",
            (
                (m.label, m.id, ", ".join(f"{size} ${m.price(size)}" for size in SIZES))
                for m in KNOWN_MODELS.values()
            ),
        )
        return format_html(
            "<table>{}</table><p>Any other Gemini image model works too, but its cost won't be estimated.</p>", rows
        )


class StudioProfileInline(admin.StackedInline):
    model = StudioProfile
    can_delete = False
    verbose_name_plural = "Studio"
    fieldsets = [(None, {"fields": ["daily_limit"], "description": f"Towards the daily limit, {WEIGHTS}."})]


def _per_user(aggregate, output_field, **filters):
    rows = Generation.objects.filter(user=OuterRef("pk"), **filters).order_by().values("user")
    return Subquery(rows.annotate(value=aggregate).values("value"), output_field=output_field)


admin.site.unregister(User)


@admin.register(User)
class StudioUserAdmin(UserAdmin):
    list_display = [
        "username", "email", "date_joined", "access", "images_today", "images_total", "estimated_spend",
    ]
    list_filter = ["is_active", "is_staff"]
    ordering = ["is_active", "-date_joined"]
    actions = ["approve", "revoke"]
    inlines = [StudioProfileInline]

    def get_queryset(self, request):
        count = IntegerField()
        return (
            super()
            .get_queryset(request)
            .annotate(
                _today=Coalesce(_per_user(services.used_today(), FloatField()), 0.0),
                _total=Coalesce(_per_user(Count("pk"), count, status=DONE), 0),
                _unknown=Coalesce(
                    _per_user(Count("pk"), count, status=DONE, estimated_cost=None), 0
                ),
                _spend=_per_user(Sum("estimated_cost"), DecimalField()),
            )
        )

    @admin.display(description="Approved", ordering="is_active")
    def access(self, user):
        if user.is_active:
            return format_html('<span style="color:#2e7d32">{}</span>', "✓ Approved")
        if user.last_login:
            return format_html('<span style="color:#888">{}</span>', "Revoked")
        return format_html(
            '<strong style="background:#f9a825;color:#222;padding:2px 8px;border-radius:9px">{}</strong>',
            "Waiting for approval",
        )

    @admin.display(description=f"Images today ({WEIGHTS})", ordering="_today")
    def images_today(self, user):
        return f"{user._today:g}"

    @admin.display(description="Images total", ordering="_total")
    def images_total(self, user):
        return user._total

    @admin.display(description="Estimated spend (without failed calls and input tokens)", ordering="_spend")
    def estimated_spend(self, user):
        spend = f"${user._spend or 0:.2f}"
        return f"{spend} + {user._unknown} of unknown cost" if user._unknown else spend

    @admin.action(description="Approve selected users", permissions=["change"])
    def approve(self, request, queryset):
        count = self._set_active(queryset.filter(is_active=False), True)
        self.message_user(request, f"Approved {count} user(s).", messages.SUCCESS)

    @admin.action(description="Revoke access", permissions=["change"])
    def revoke(self, request, queryset):
        if queryset.filter(pk=request.user.pk).exists():
            self.message_user(request, "Your own account was left as it is.", messages.WARNING)
        count = self._set_active(queryset.filter(is_active=True).exclude(pk=request.user.pk), False)
        self.message_user(request, f"Revoked access for {count} user(s).", messages.SUCCESS)

    def _set_active(self, queryset, is_active):
        return User.objects.filter(pk__in=list(queryset.values_list("pk", flat=True))).update(is_active=is_active)


@admin.register(Generation)
class GenerationAdmin(admin.ModelAdmin):
    list_display = ["created_at", "user", "size", "model_name", "status", "cost", "prompt_excerpt"]
    list_filter = ["status", "size", "model_name", ("user", admin.RelatedOnlyFieldListFilter), "created_at"]
    list_select_related = ["user"]
    date_hierarchy = "created_at"
    ordering = ["-created_at"]
    fields = [
        "user", "created_at", "finished_at", "size", "aspect_ratio", "model_name", "status",
        "error_code", "error_message", "input_tokens", "output_tokens", "cost", "prompt_excerpt",
    ]
    readonly_fields = fields

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    @admin.display(description="Est. cost", ordering="estimated_cost")
    def cost(self, generation):
        if generation.estimated_cost is not None:
            return f"${generation.estimated_cost}"
        return "Unknown" if generation.status == DONE else "-"

    @admin.display(description="Prompt")
    def prompt_excerpt(self, generation):
        prompt = generation.prompt
        return prompt if len(prompt) <= 80 else prompt[:79] + "…"
