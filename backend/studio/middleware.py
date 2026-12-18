from django.conf import settings
from django.core.exceptions import DisallowedHost
from django.http.request import split_domain_port

URLCONF = "studio.urls"


def is_studio(request):
    return getattr(request, "urlconf", None) == URLCONF


class StudioHostMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        try:
            host = split_domain_port(request.get_host())[0]
        except DisallowedHost:
            host = None  # CommonMiddleware rejects it
        if host in settings.STUDIO_HOSTS:
            request.urlconf = URLCONF
        return self.get_response(request)
