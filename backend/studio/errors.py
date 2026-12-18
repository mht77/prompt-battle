from django.http import JsonResponse

STATUS = {
    "unauthenticated": 401,
    "bad_credentials": 401,
    "pending": 403,
    "csrf": 403,
    "invalid": 400,
    "not_found": 404,
    "busy": 409,
    "daily_limit": 429,
    "server_error": 500,
}


class ApiError(Exception):
    """The request is rejected; sent to the client as an error response."""

    def __init__(self, code, message, fields=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.fields = fields


class GenerationError(Exception):
    """The generation failed; stored on the row and shown to the user."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def not_found():
    return ApiError("not_found", "That doesn't exist, or it was deleted.")


def invalid(field, message):
    return ApiError("invalid", message, {field: [message]})


def error_response(code, message, fields=None, status=None):
    error = {"code": code, "message": message}
    if fields:
        error["fields"] = fields
    response = JsonResponse({"error": error}, status=status or STATUS[code])
    response["Cache-Control"] = "no-store"
    return response
