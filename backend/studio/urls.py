from django.contrib import admin
from django.urls import include, path, re_path
from django.views.generic import TemplateView

from game.views import health_check

from . import views

api_urls = [
    path("me", views.me),
    path("signup", views.signup),
    path("login", views.log_in),
    path("logout", views.log_out),
    path("conversations", views.conversations),
    path("conversations/<uuid:pk>", views.conversation),
    path("generations", views.generations),
    path("generations/<uuid:pk>", views.generation),
    path("generations/<uuid:pk>/retry", views.retry),
    path("generations/<uuid:pk>/image", views.image, name="image"),
    path("generations/<uuid:pk>/preview", views.preview, name="preview"),
    path("generations/<uuid:pk>/download", views.download, name="download"),
    path("references/<uuid:pk>", views.reference, name="reference"),
    re_path(r"^.*$", views.api_not_found),
]

urlpatterns = [
    path("api/", include((api_urls, "studio"))),
    path("admin/", admin.site.urls),
    path("healthz", health_check),
    re_path(r"^.*$", TemplateView.as_view(template_name="studio.html")),
]

handler400 = views.bad_request
handler500 = views.server_error
