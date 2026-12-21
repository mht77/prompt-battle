import base64
import io
import json
import runpy
import shutil
import tempfile
import threading
import time
import uuid
from datetime import timedelta
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from asgiref.sync import async_to_sync
from django.conf import settings
from django.contrib.auth.models import User
from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import Client, SimpleTestCase, TestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from google import genai
from PIL import Image

from . import gemini, images, services, views
from .errors import GenerationError
from .models import Conversation, Generation, ImageSettings, StudioProfile
from .views import MAX_PROMPT_CHARS

HOST = "studio.thecityfriends.com"
PASSWORD = "correct-horse-battery"
PLAIN_STATIC = {
    **settings.STORAGES,
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}


def make_image(width=64, height=48, format="JPEG", mode="RGB", color="red", **save):
    out = io.BytesIO()
    Image.new(mode, (width, height), color).save(out, format, **save)
    return out.getvalue()


def read_stream(response):
    async def read():
        return [chunk async for chunk in response.streaming_content]

    return async_to_sync(read)()


class FakeGemini:
    """Stands in for gemini.generate and records its calls."""

    def __init__(self):
        self.calls = []
        self.errors = []
        self.during = None

    def __call__(self, **request):
        self.calls.append({**request, "images": list(request["images"])})
        if self.during:
            self.during()
        if self.errors and (error := self.errors.pop(0)):
            raise error
        return gemini.Result(make_image(200, 100), f"v1_{len(self.calls)}", 10, 1120)


class StudioTestMixin:
    def setUp(self):
        super().setUp()
        media = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, media, ignore_errors=True)
        self.media = Path(media)
        overrides = override_settings(MEDIA_ROOT=media, DEBUG=True, STORAGES=PLAIN_STATIC)
        overrides.enable()
        self.addCleanup(overrides.disable)
        self._patch(mock.patch.dict("os.environ", {"GEMINI_API_KEY": ""}))
        self._patch(mock.patch.object(gemini, "MOCK_DELAY", 0))
        self.gemini = FakeGemini()
        self._patch(mock.patch.object(gemini, "generate", self.gemini))
        self.user = self.make_user("alice")
        self.client = self.login("alice")

    def _patch(self, patcher):
        patcher.start()
        self.addCleanup(patcher.stop)

    def make_user(self, username, **kwargs):
        return User.objects.create_user(username, f"{username}@example.com", PASSWORD, **kwargs)

    def login(self, username):
        client = Client(headers={"host": HOST})
        response = self.post(client, "/api/login", {"username": username, "password": PASSWORD})
        self.assertEqual(response.status_code, 200)
        return client

    def post(self, client, path, data):
        return client.post(path, data, content_type="application/json")

    def generate(self, client=None, id=None, **data):
        data = {"id": str(id or uuid.uuid4()), "prompt": "A red bicycle", "size": "1K", "aspect_ratio": "auto", **data}
        return self.post(client or self.client, "/api/generations", data)

    def source(self):
        """A finished image to use as a reference, with its own chat."""
        id = self.generate(prompt="Source").json()["generation"]["id"]
        self.gemini.calls.clear()
        return id

    def retry(self, generation_id, id=None):
        return self.post(self.client, f"/api/generations/{generation_id}/retry", {"id": str(id or uuid.uuid4())})

    def assertError(self, response, status, code):
        self.assertEqual((response.status_code, response.json()["error"]["code"]), (status, code))
        return response.json()["error"]

    def files(self):
        return [p for p in self.media.rglob("*") if p.is_file()]


class RoutingTests(StudioTestMixin, TestCase):
    def test_studio_host(self):
        for host in [HOST, HOST.upper(), f"{HOST}:443", "studio.localhost:8000"]:
            response = self.client.get("/anything/here", headers={"host": host})
            self.assertTemplateUsed(response, "studio.html")
        self.assertError(self.client.get("/api/nope"), 404, "not_found")
        self.assertEqual(self.client.get("/healthz").json(), {"status": "ok"})
        self.assertEqual(self.client.get("/admin/login/").status_code, 200)

    def test_game_host_is_unchanged(self):
        for path in ["/", "/room/ABC", "/api/me", "/api/generations"]:
            response = self.client.get(path, headers={"host": "thecityfriends.com"})
            self.assertTemplateUsed(response, "index.html")
        self.assertEqual(self.client.get("/healthz", headers={"host": "thecityfriends.com"}).json(), {"status": "ok"})

    def test_wrong_method(self):
        self.assertError(self.client.delete("/api/me"), 405, "invalid")


class AccountTests(StudioTestMixin, TestCase):
    def signup(self, **data):
        data = {"username": "bob", "email": "Bob@Example.com", "password": PASSWORD, **data}
        return self.post(Client(headers={"host": HOST}), "/api/signup", data)

    def log_in(self, username="bob", password=PASSWORD):
        client = Client(headers={"host": HOST})
        return client, self.post(client, "/api/login", {"username": username, "password": password})

    def test_signup_approval_login_revocation(self):
        response = self.signup()
        self.assertEqual((response.status_code, response.json()), (201, {"status": "pending"}))
        bob = User.objects.get(username="bob")
        self.assertEqual((bob.is_active, bob.is_staff, bob.is_superuser), (False, False, False))

        self.assertError(self.log_in()[1], 403, "pending")
        self.assertError(self.log_in(password="wrong")[1], 401, "bad_credentials")
        self.assertError(self.log_in(username="nobody")[1], 401, "bad_credentials")

        User.objects.filter(pk=bob.pk).update(is_active=True)
        client, response = self.log_in(username="BOB")
        self.assertEqual(response.json()["user"]["username"], "bob")
        self.assertEqual(response.json()["user"]["usage"], {"used_today": 0, "daily_limit": 50})

        User.objects.filter(pk=bob.pk).update(is_active=False)
        self.assertIsNone(client.get("/api/me").json()["user"])
        self.assertError(client.get("/api/conversations"), 401, "unauthenticated")
        self.assertError(self.generate(client), 401, "unauthenticated")

    def test_signup_validation(self):
        cases = [
            ({"email": ""}, "email"),
            ({"email": None}, "email"),
            ({"email": "nope"}, "email"),
            ({"email": "ALICE@example.com"}, "email"),
            ({"username": ""}, "username"),
            ({"username": "has space"}, "username"),
            ({"username": "Alice"}, "username"),
            ({"username": "x" * 151}, "username"),
            ({"password": ""}, "password"),
            ({"password": "12345678"}, "password"),
            ({"username": "barbara99", "password": "barbara99"}, "password"),
        ]
        for data, field in cases:
            with self.subTest(data):
                error = self.assertError(self.signup(**data), 400, "invalid")
                self.assertEqual(list(error["fields"]), [field])
        self.assertEqual(User.objects.count(), 1)

    def test_signup_cannot_grant_privileges(self):
        self.signup(is_active=True, is_staff=True, is_superuser=True)
        bob = User.objects.get(username="bob")
        self.assertEqual((bob.is_active, bob.is_staff, bob.is_superuser), (False, False, False))

    def test_odd_bodies(self):
        client = Client(headers={"host": HOST})
        for body in ["", "[]", "nope", '{"username": 5, "password": []}', '{"username": "a\\u0000", "password": "\\ud800"}']:
            response = client.post("/api/login", body, content_type="application/json")
            self.assertIn(response.status_code, (400, 401))

    def test_existing_user_without_profile(self):
        self.assertFalse(StudioProfile.objects.exclude(user=self.user).exists())
        self.make_user("owner", is_staff=True, is_superuser=True)
        self.assertEqual(self.login("owner").get("/api/me").json()["user"]["usage"]["daily_limit"], 50)

    def test_me_and_logout(self):
        config = self.client.get("/api/me").json()["config"]
        self.assertEqual(config["model_label"], "Nano Banana 3")
        self.assertEqual(config["sizes"], ["1K", "2K", "4K"])
        self.assertEqual(len(config["aspect_ratios"]), 15)
        self.assertEqual(self.post(self.client, "/api/logout", {}).status_code, 204)
        self.assertIsNone(self.client.get("/api/me").json()["user"])


@override_settings(SESSION_COOKIE_SECURE=True, CSRF_COOKIE_SECURE=True)
class CsrfTests(StudioTestMixin, TestCase):
    """Cloud Run ends TLS and forwards plain HTTP with X-Forwarded-Proto."""

    def setUp(self):
        super().setUp()
        self.browser = Client(
            enforce_csrf_checks=True, headers={"host": HOST, "x-forwarded-proto": "https"}
        )

    def log_in(self, **headers):
        return self.browser.post(
            "/api/login",
            {"username": "alice", "password": PASSWORD},
            content_type="application/json",
            headers=headers,
        )

    def test_login_from_our_origin(self):
        self.browser.get("/api/me")
        token = self.browser.cookies["csrftoken"]
        self.assertTrue(token["secure"])
        response = self.log_in(origin=f"https://{HOST}", **{"x-csrftoken": token.value})
        self.assertEqual(response.status_code, 200)
        self.assertNotEqual(self.browser.cookies["csrftoken"].value, token.value)

    def test_failures_are_json(self):
        self.browser.get("/api/me")
        token = self.browser.cookies["csrftoken"].value
        self.assertError(self.log_in(origin=f"https://{HOST}"), 403, "csrf")
        self.assertError(self.log_in(origin="https://evil.example", **{"x-csrftoken": token}), 403, "csrf")

    def test_default_page_elsewhere(self):
        for host, path in [(HOST, "/admin/login/"), ("thecityfriends.com", "/admin/login/")]:
            response = self.browser.post(path, {}, headers={"host": host})
            self.assertEqual(response.status_code, 403)
            self.assertIn("text/html", response["Content-Type"])


class GenerationTests(StudioTestMixin, TestCase):
    def test_first_image(self):
        id = uuid.uuid4()
        response = self.generate(id=id, aspect_ratio="16:9")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        generation = body["generation"]
        self.assertEqual(generation["id"], str(id))
        self.assertEqual((generation["status"], generation["error"]), ("done", None))
        self.assertEqual((generation["width"], generation["height"]), (200, 100))
        self.assertEqual(generation["image_url"], f"/api/generations/{id}/image")
        self.assertEqual(body["conversation"]["title"], "A red bicycle")
        self.assertEqual(body["conversation"]["thumbnail_url"], generation["preview_url"])
        self.assertEqual(body["usage"], {"used_today": 1, "daily_limit": 50})
        row = Generation.objects.get(pk=id)
        self.assertEqual(row.estimated_cost, Decimal("0.0336"))
        self.assertEqual((row.interaction_id, row.output_tokens), ("v1_1", 1120))
        self.assertNotIn(id.hex, row.image.name)
        self.assertEqual(self.client.get(f"/api/generations/{id}").json(), body)

    def test_follow_up_continues_from_latest_success(self):
        first = self.generate().json()
        conversation = first["conversation"]["id"]
        self.gemini.errors = [GenerationError("refused", "No.")]
        refused = self.generate(conversation_id=conversation).json()["generation"]
        self.assertEqual(refused["error"], {"code": "refused", "message": "No."})
        self.assertIsNone(refused["image_url"])
        third = self.generate(conversation_id=conversation, prompt="Make it blue").json()
        self.assertEqual(self.gemini.calls[-1]["previous_interaction_id"], "v1_1")
        self.assertEqual(str(Generation.objects.get(pk=third["generation"]["id"]).parent_id), first["generation"]["id"])

        shown = self.client.get(f"/api/conversations/{conversation}").json()
        self.assertEqual([g["status"] for g in shown["generations"]], ["done", "failed", "done"])
        self.assertEqual(shown["conversation"]["thumbnail_url"], third["generation"]["preview_url"])

    def test_validation(self):
        cases = [
            ({"id": "nope"}, "id"),
            ({"prompt": "  "}, "prompt"),
            ({"prompt": "x" * (MAX_PROMPT_CHARS + 1)}, "prompt"),
            ({"size": "8K"}, "size"),
            ({"aspect_ratio": "7:3"}, "aspect_ratio"),
            ({"conversation_id": "nope"}, "conversation_id"),
            ({"prompt": 5}, "prompt"),
            ({"size": ["1K"]}, "size"),
            ({"aspect_ratio": {}, "size": "1K", "prompt": ""}, "prompt"),
            ({"aspect_ratio": ["1:1"]}, "aspect_ratio"),
        ]
        for data, field in cases:
            with self.subTest(field):
                self.assertIn(field, self.assertError(self.generate(**data), 400, "invalid")["fields"])
        self.assertEqual(Generation.objects.count(), 0)
        self.assertEqual(self.gemini.calls, [])

    def test_longest_prompt(self):
        prompt = "é" * MAX_PROMPT_CHARS
        body = self.generate(prompt=prompt).json()
        self.assertEqual((body["generation"]["status"], body["generation"]["prompt"]), ("done", prompt))
        self.assertEqual(self.gemini.calls[-1]["prompt"], prompt)

        error = self.assertError(self.generate(prompt=prompt + "é"), 400, "invalid")
        self.assertIn("20,000", error["fields"]["prompt"][0])

    def test_only_json_is_accepted(self):
        data = {"id": str(uuid.uuid4()), "prompt": "x"}
        self.assertError(self.client.post("/api/generations", data), 400, "invalid")
        self.assertError(self.client.post("/api/generations", data, headers={"x-csrftoken": "x"}), 400, "invalid")
        browser = Client(enforce_csrf_checks=True, headers={"host": HOST})
        browser.cookies = self.client.cookies
        browser.get("/api/me")
        token = browser.cookies["csrftoken"].value
        self.assertError(browser.post("/api/generations", data, headers={"x-csrftoken": token}), 400, "invalid")
        self.assertEqual(Generation.objects.count(), 0)

    def test_references_are_copies_of_finished_images(self):
        first, second = (self.generate().json()["generation"]["id"] for _ in range(2))
        response = self.generate(references=[second, first, second])
        generation = response.json()["generation"]
        self.assertEqual((generation["status"], len(generation["references"])), ("done", 2))
        sent = self.gemini.calls[-1]["images"]
        self.assertEqual([mime_type for _, mime_type in sent], ["image/jpeg"] * 2)
        self.assertNotIn("previous_interaction_id", {k: v for k, v in self.gemini.calls[-1].items() if v})

        for source in (first, second):
            conversation = Generation.objects.get(pk=source).conversation
            with self.captureOnCommitCallbacks(execute=True):
                self.client.delete(f"/api/conversations/{conversation.pk}")
        served = self.client.get(generation["references"][0]["url"])
        self.assertEqual((served["Content-Type"], b"".join(read_stream(served))), ("image/jpeg", sent[0][0]))
        self.assertEqual(self.retry(generation["id"]).json()["generation"]["status"], "done")
        self.assertEqual(self.gemini.calls[-1]["images"], sent)

    def test_unusable_references(self):
        good = self.generate().json()["generation"]["id"]
        self.gemini.errors = [GenerationError("refused", "x")]
        failed = self.generate().json()["generation"]["id"]
        deleted = self.generate().json()
        self.client.delete(f"/api/conversations/{deleted['conversation']['id']}")
        self.make_user("bob")
        foreign = self.generate(self.login("bob")).json()["generation"]["id"]
        pending = str(self._pending().pk)
        rows, calls, conversations = Generation.objects.count(), len(self.gemini.calls), Conversation.objects.count()

        messages = set()
        for bad in [failed, deleted["generation"]["id"], foreign, pending, str(uuid.uuid4()), "nope", 5, None]:
            with self.subTest(bad):
                error = self.assertError(self.generate(references=[good, bad]), 400, "invalid")
                messages.add(error["fields"]["references"][0])
        for bad in ["nope", {"a": 1}, 5]:
            error = self.assertError(self.generate(references=bad), 400, "invalid")
            messages.add(error["fields"]["references"][0])
        self.assertEqual(len(messages), 1)
        self.assertEqual(
            (Generation.objects.count(), len(self.gemini.calls), Conversation.objects.count()),
            (rows, calls, conversations),
        )

    def test_at_most_four_references(self):
        ids = [self.generate().json()["generation"]["id"] for _ in range(5)]
        self.assertIn("references", self.assertError(self.generate(references=ids), 400, "invalid")["fields"])
        self.assertEqual(len(self.generate(references=ids[:4]).json()["generation"]["references"]), 4)

    def test_no_query_while_gemini_works(self):
        source = self.generate().json()
        conversation = source["conversation"]["id"]
        events = []

        def log_query(execute, *args):
            events.append("query")
            return execute(*args)

        def check():
            self.assertEqual(events[-1], "close")

        self.gemini.during = check
        with (
            mock.patch.object(services, "close_old_connections", lambda: events.append("close")),
            connection.execute_wrapper(log_query),
            self.assertLogs("studio", "WARNING"),
        ):
            self.gemini.errors = [gemini.PreviousInteractionRejected()]
            body = self.generate(conversation_id=conversation, references=[source["generation"]["id"]]).json()
            self.assertEqual(body["generation"]["status"], "done")
            self.assertEqual(self.retry(body["generation"]["id"]).json()["generation"]["status"], "done")
        self.assertEqual(len(self.gemini.calls), 4)

    def test_repost_returns_the_same_generation(self):
        id = uuid.uuid4()
        first = self.generate(id=id).json()
        again = self.generate(id=id, prompt="Something else").json()
        self.assertEqual(again, first)
        self.assertEqual(len(self.gemini.calls), 1)

    def test_repost_works_at_the_limit_and_while_pending(self):
        id = uuid.uuid4()
        StudioProfile.objects.update(daily_limit=1)
        seen = []
        self.gemini.during = lambda: seen.append(self.generate(id=id).json()["generation"]["status"])
        self.generate(id=id)
        self.gemini.during = None
        self.assertEqual(seen, ["pending"])
        self.assertEqual(self.generate(id=id).status_code, 200)
        self.assertEqual(len(self.gemini.calls), 1)

    def test_repost_is_caught_under_the_lock_too(self):
        id = uuid.uuid4()
        self.generate(id=id)
        with mock.patch.object(services, "check_id", side_effect=[None, services.check_id(self.user, id)]):
            self.assertEqual(self.generate(id=id).status_code, 200)
        self.assertEqual(len(self.gemini.calls), 1)

    def test_daily_limit(self):
        StudioProfile.objects.update(daily_limit=2)
        self.generate()
        self.gemini.errors = [GenerationError("upstream", "x")]
        self.generate()
        self.assertEqual(self.generate().status_code, 200)
        self.assertError(self.generate(), 429, "daily_limit")
        self.assertEqual(len(self.gemini.calls), 3)
        self.assertEqual(Conversation.objects.count(), 3)

        Generation.objects.update(created_at=services.today_start() - timedelta(seconds=1))
        self.assertEqual(self.generate().status_code, 200)
        StudioProfile.objects.update(daily_limit=None)
        for _ in range(3):
            self.assertEqual(self.generate().status_code, 200)

    def test_larger_images_use_more_of_the_limit(self):
        StudioProfile.objects.update(daily_limit=5)
        for size, used in [("1K", 1), ("2K", 2.5), ("4K", 4.5)]:
            self.assertEqual(self.generate(size=size).json()["usage"]["used_today"], used)
        self.assertIn("reached your limit", self.assertError(self.generate(), 429, "daily_limit")["message"])

        StudioProfile.objects.update(daily_limit=6)
        error = self.assertError(self.generate(size="4K"), 429, "daily_limit")
        self.assertIn("A 4K image counts as 2, and you have 1.5 left today.", error["message"])
        self.assertEqual(self.generate(size="2K").json()["usage"]["used_today"], 6)

    def test_pending_rows_count_towards_the_limit(self):
        StudioProfile.objects.update(daily_limit=1)
        self.gemini.during = lambda: self.assertError(self.generate(), 429, "daily_limit")
        self.assertEqual(self.generate().json()["generation"]["status"], "done")
        self.assertEqual(len(self.gemini.calls), 1)

    def _pending(self, **kwargs):
        conversation = Conversation.objects.create(user=self.user, title="x")
        return Generation.objects.create(
            conversation=conversation, user=self.user, prompt="x", size="1K", aspect_ratio="auto",
            model_name="m", **kwargs,
        )

    def test_busy(self):
        rows = [self._pending()]
        self.assertError(self.generate(conversation_id=rows[0].conversation_id), 409, "busy")
        rows += [self._pending(), self._pending()]
        self.assertError(self.generate(), 409, "busy")
        rows[0].delete()
        self.assertEqual(self.generate().status_code, 200)

    def test_expiry_follows_the_last_sign_of_life(self):
        old = timezone.now() - timedelta(minutes=13)
        dead = self._pending(created_at=old, active_at=old)
        waiting = self._pending(created_at=old)
        body = self.client.get(f"/api/generations/{dead.pk}").json()["generation"]
        self.assertEqual((body["status"], body["error"]["code"]), ("failed", "timeout"))
        self.assertEqual(self.client.get(f"/api/generations/{waiting.pk}").json()["generation"]["status"], "pending")

    def test_late_image_is_kept(self):
        self.gemini.during = lambda: Generation.objects.update(status="failed", error_code="timeout")
        generation = self.generate().json()["generation"]
        self.assertEqual((generation["status"], generation["error"]), ("done", None))

    def test_every_failure_leaves_the_row_finished(self):
        for target, error, code in [
            ("studio.gemini.generate", GenerationError("overloaded", "x"), "overloaded"),
            ("studio.gemini.generate", RuntimeError("boom"), "upstream"),
            ("studio.images.render_output", OSError("broken"), "upstream"),
            ("django.core.files.storage.FileSystemStorage.save", OSError("bucket down"), "upstream"),
        ]:
            with self.subTest(target), mock.patch(target, side_effect=error), self.assertLogs("studio"):
                services.logger.warning("assertLogs needs one line; GenerationError logs nothing here")
                generation = self.generate().json()["generation"]
                self.assertEqual((generation["status"], generation["error"]["code"]), ("failed", code))
                self.assertNotIn("boom", generation["error"]["message"])
        self.assertFalse(Generation.objects.filter(status="pending").exists())
        self.assertEqual(self.files(), [])

    def test_references_name_their_source_until_it_is_deleted(self):
        first = self.generate().json()
        source = first["generation"]["id"]
        made = self.generate(references=[source]).json()["generation"]
        retried = self.retry(made["id"]).json()["generation"]
        for generation in (made, retried):
            self.assertEqual([r["source_id"] for r in generation["references"]], [source])

        self.client.delete(f"/api/conversations/{first['conversation']['id']}")
        kept = self.client.get(f"/api/generations/{made['id']}").json()["generation"]["references"]
        self.assertEqual([(r["id"], r["source_id"]) for r in kept], [(made["references"][0]["id"], None)])

    def test_failure_to_store_references(self):
        source = self.source()
        with mock.patch("django.core.files.storage.FileSystemStorage.save", side_effect=OSError):
            with self.assertLogs("studio"):
                generation = self.generate(references=[source]).json()["generation"]
        self.assertEqual((generation["status"], generation["error"]["code"]), ("failed", "upstream"))
        self.assertEqual(len(generation["references"]), 1)
        with self.assertLogs("studio"):
            self.assertEqual(self.retry(generation["id"]).json()["generation"]["status"], "failed")
        self.assertEqual(self.gemini.calls, [])

    def test_failed_save_still_records_the_cost_and_counts(self):
        with mock.patch("studio.images.render_output", side_effect=OSError), self.assertLogs("studio"):
            response = self.generate()
        self.assertEqual(Generation.objects.get().estimated_cost, Decimal("0.0336"))
        self.assertEqual(response.json()["usage"]["used_today"], 1)

    def test_only_failures_that_may_be_billed_count(self):
        for code, used in [("refused", 0), ("overloaded", 0), ("upstream", 0), ("timeout", 1)]:
            with self.subTest(code):
                self.gemini.errors = [GenerationError(code, "x")]
                self.assertEqual(self.generate().json()["usage"]["used_today"], used)

    def test_previous_id_fallback(self):
        source = self.source()
        conversation = self.generate().json()["conversation"]["id"]
        self.gemini.errors = [gemini.PreviousInteractionRejected()]
        with self.assertLogs("studio", "WARNING"):
            response = self.generate(conversation_id=conversation, references=[source])
        self.assertEqual(response.json()["generation"]["status"], "done")
        _, rejected, fallback = self.gemini.calls
        self.assertEqual((rejected["previous_interaction_id"], len(rejected["images"])), ("v1_1", 1))
        self.assertNotIn("previous_interaction_id", fallback)
        self.assertEqual(Image.open(io.BytesIO(fallback["images"][0][0])).size, (200, 100))
        self.assertEqual(len(fallback["images"]), 2)

    def test_retry(self):
        source = self.source()
        first = self.generate().json()
        conversation = first["conversation"]["id"]
        self.gemini.errors = [GenerationError("overloaded", "x")]
        failed = self.generate(
            conversation_id=conversation, prompt="Blue", size="2K", aspect_ratio="3:2", references=[source]
        ).json()["generation"]
        self.generate(conversation_id=conversation, prompt="Green")

        id = uuid.uuid4()
        retried = self.retry(failed["id"], id).json()["generation"]
        self.assertEqual(self.retry(failed["id"], id).json()["generation"], retried)
        self.assertEqual(len(self.gemini.calls), 4)
        self.assertEqual({k: retried[k] for k in ("prompt", "size", "aspect_ratio")},
                         {"prompt": "Blue", "size": "2K", "aspect_ratio": "3:2"})
        self.assertEqual(self.gemini.calls[1], self.gemini.calls[3])
        self.assertEqual(str(Generation.objects.get(pk=id).parent_id), first["generation"]["id"])
        self.assertNotEqual(retried["references"][0]["id"], failed["references"][0]["id"])
        self.assertEqual(self.client.get(retried["references"][0]["url"]).status_code, 200)

        StudioProfile.objects.update(daily_limit=1)
        self.assertError(self.retry(failed["id"]), 429, "daily_limit")

    def test_not_configured_outside_debug(self):
        for key, bucket in [("", "studio-bucket"), ("key", None)]:
            with self.subTest(key=key), self.assertLogs("studio"), override_settings(
                DEBUG=False, STUDIO_GS_BUCKET_NAME=bucket
            ), mock.patch.dict("os.environ", {"GEMINI_API_KEY": key}):
                self.assertEqual(self.generate().json()["generation"]["error"]["code"], "not_configured")
        self.assertEqual(self.gemini.calls, [])


class PhotoTests(StudioTestMixin, TestCase):
    def upload(self, path="/api/generations", photos=None, **data):
        data = {"id": str(uuid.uuid4()), "prompt": "Make it a painting", **data}
        photos = [make_image()] if photos is None else photos
        files = [SimpleUploadedFile(f"{n}.jpg", photo, "image/jpeg") for n, photo in enumerate(photos)]
        return self.client.post(path, {"data": json.dumps(data), "photos": files})

    def test_photo_reaches_gemini_and_is_never_saved(self):
        exif = Image.Exif()
        exif[0x010E] = "secret place"
        photo = make_image(300, 200, exif=exif)
        self.assertIn(b"secret place", photo)
        generation = self.upload(photos=[photo]).json()["generation"]
        self.assertEqual((generation["status"], generation["photo_count"], generation["references"]), ("done", 1, []))
        [call] = self.gemini.calls
        [(sent, mime_type)] = call["images"]
        self.assertEqual((Image.open(io.BytesIO(sent)).size, mime_type, call["store"]), ((300, 200), "image/jpeg", False))
        self.assertNotIn(b"secret place", sent)
        self.assertEqual({p.parent.name for p in self.files()}, {"images", "previews"})
        self.assertEqual(len(self.files()), 2)

    def test_next_edit_uses_the_last_image_instead_of_the_photo(self):
        conversation = self.upload(photos=[make_image(300, 200)]).json()["conversation"]["id"]
        self.generate(conversation_id=conversation)
        self.generate(conversation_id=conversation)
        _, second, third = self.gemini.calls
        self.assertEqual([Image.open(io.BytesIO(data)).size for data, _ in second["images"]], [(200, 100)])
        self.assertNotIn("previous_interaction_id", second)
        self.assertTrue(second["store"])
        self.assertEqual(third["previous_interaction_id"], "v1_2")

    def test_photo_added_to_a_chat_joins_its_last_image(self):
        source = self.source()
        conversation = self.generate().json()["conversation"]["id"]
        self.upload(photos=[make_image(300, 200)], conversation_id=conversation, references=[source])
        call = self.gemini.calls[-1]
        sizes = [Image.open(io.BytesIO(data)).size for data, _ in call["images"]]
        self.assertEqual(sizes, [(200, 100), (200, 100), (300, 200)])
        self.assertNotIn("previous_interaction_id", call)

    def test_anything_but_a_photo_is_rejected(self):
        bad = {
            "text": b"hello",
            "empty": b"",
            "svg": b"<svg xmlns='http://www.w3.org/2000/svg'/>",
            "pdf": b"%PDF-1.7",
            "mp4": b"\x00\x00\x00\x18ftypmp42",
            "png": make_image(format="PNG"),
            "gif": make_image(format="GIF"),
            "truncated": make_image(600, 600)[:900],
            "huge": make_image(images.MAX_PHOTO_SIDE + 1, 8),
            "heavy": make_image() + b"\x00" * images.MAX_PHOTO_BYTES,
        }
        for name, photo in bad.items():
            with self.subTest(name):
                error = self.assertError(self.upload(photos=[make_image(), photo]), 400, "invalid")
                self.assertIn("photos", error["fields"])
        self.assertEqual((Generation.objects.count(), self.gemini.calls, self.files()), (0, [], []))

    def test_photos_and_references_share_the_limit(self):
        source = self.source()
        self.assertError(self.upload(photos=[make_image()] * 5), 400, "invalid")
        self.assertError(self.upload(photos=[make_image()] * 4, references=[source]), 400, "invalid")
        self.assertEqual(self.upload(photos=[make_image()] * 3, references=[source]).status_code, 200)

    def test_retry_needs_the_photo_again(self):
        self.gemini.errors = [GenerationError("overloaded", "x")]
        failed = self.upload().json()["generation"]
        self.assertIn("photos", self.assertError(self.retry(failed["id"]), 400, "invalid")["fields"])
        retried = self.upload(f"/api/generations/{failed['id']}/retry").json()["generation"]
        self.assertEqual((retried["status"], retried["photo_count"]), ("done", 1))
        self.assertEqual(self.gemini.calls[0], self.gemini.calls[1])

    def test_photos_stay_in_memory(self):
        photos = [make_image() + b"\x00" * (4 * 1024 * 1024)] * 4
        with mock.patch("django.core.files.uploadhandler.TemporaryUploadedFile", side_effect=AssertionError):
            self.assertEqual(self.upload(photos=photos).status_code, 200)


class MarkupTests(StudioTestMixin, TestCase):
    CLEAN, MARKED, REFERENCE, PHOTO = (200, 100), (160, 80), (60, 30), (90, 90)
    PIN = {"text": "make this brass", "x": 42, "y": 30.6}
    DRAWING = {"text": "put a plant here", "box": [10, 50.2, 35, 80]}
    SENT = (
        "Warmer light\n\n"
        "1. At 42% from the left, 31% from the top: make this brass\n"
        "2. In the drawn area from 10% to 35% across and 50% to 80% down: put a plant here"
    )
    SHOWN = "Warmer light\n\n1. make this brass\n2. put a plant here"

    def setUp(self):
        super().setUp()
        body = self.generate(prompt="A lamp").json()
        self.first, self.conversation = body["generation"]["id"], body["conversation"]["id"]
        self.gemini.calls.clear()

    def mark(self, client=None, marked=None, markup=None, photos=(), **data):
        data = {
            "id": str(uuid.uuid4()), "prompt": "Warmer light", "comments": [self.PIN, self.DRAWING],
            "conversation_id": self.conversation, "marked_generation_id": marked or self.first, **data,
        }
        form = {"photos": [SimpleUploadedFile("photo.jpg", photo, "image/jpeg") for photo in photos]}
        if markup is not False:
            form["markup"] = SimpleUploadedFile("markup.jpg", markup or make_image(*self.MARKED), "image/jpeg")
        return (client or self.client).post("/api/generations", {"data": json.dumps(data), **form})

    def small_source(self):
        """A finished image in another chat that can be told apart from the others by its size."""
        body = self.generate(prompt="Source").json()
        Path(self.media / Generation.objects.get(pk=body["generation"]["id"]).image.name).write_bytes(
            make_image(*self.REFERENCE)
        )
        self.gemini.calls.clear()
        return body["generation"]["id"]

    def assertSent(self, call, sizes, clean, marked, previous=None):
        self.assertEqual([Image.open(io.BytesIO(data)).size for data, _ in call["images"]], sizes)
        self.assertEqual(call.get("previous_interaction_id"), previous)
        self.assertTrue(
            call["prompt"].startswith(f"Edit {clean}. Attached picture {marked} of {len(sizes)} is"), call["prompt"]
        )
        self.assertTrue(call["prompt"].endswith(f"\n\nRequest:\n{self.SENT}"), call["prompt"])

    def test_continues_from_the_marked_image(self):
        body = self.mark().json()
        generation = body["generation"]
        self.assertEqual((generation["status"], generation["prompt"]), ("done", self.SHOWN))
        [reference] = generation["references"]
        self.assertEqual((reference["is_markup"], reference["source_id"]), (True, self.first))
        [call] = self.gemini.calls
        self.assertSent(call, [self.MARKED], "the last image you made", 1, previous="v1_1")
        self.assertTrue(call["store"])
        served = b"".join(read_stream(self.client.get(reference["url"])))
        self.assertEqual(served, call["images"][0][0])

        row = Generation.objects.get(pk=generation["id"])
        self.assertEqual((str(row.parent_id), row.prompt), (self.first, self.SHOWN))
        for hidden in ("Attached picture", "from the left", "30.6"):
            self.assertNotIn(hidden, json.dumps(body))

    def test_an_older_image_becomes_the_parent(self):
        self.generate(conversation_id=self.conversation)
        made = self.mark().json()["generation"]["id"]
        self.assertEqual(str(Generation.objects.get(pk=made).parent_id), self.first)
        self.assertEqual(self.gemini.calls[-1]["previous_interaction_id"], "v1_1")

        self.generate(conversation_id=self.conversation, prompt="Bigger")
        self.assertEqual(self.gemini.calls[-1]["previous_interaction_id"], "v1_2")
        self.assertEqual((self.gemini.calls[-1]["prompt"], self.gemini.calls[-1]["images"]), ("Bigger", []))

    def test_lost_interaction_sends_both_pictures(self):
        source = self.small_source()
        self.gemini.errors = [gemini.PreviousInteractionRejected()]
        with self.assertLogs("studio", "WARNING"):
            self.assertEqual(self.mark(references=[source]).json()["generation"]["status"], "done")
        rejected, fallback = self.gemini.calls
        self.assertSent(rejected, [self.MARKED, self.REFERENCE], "the last image you made", 1, previous="v1_1")
        self.assertSent(fallback, [self.CLEAN, self.MARKED, self.REFERENCE], "attached picture 1", 2)

    def test_with_photos_and_references(self):
        source = self.small_source()
        generation = self.mark(photos=[make_image(*self.PHOTO)], references=[source]).json()["generation"]
        self.assertEqual([r["is_markup"] for r in generation["references"]], [True, False])
        self.assertEqual(generation["photo_count"], 1)
        [call] = self.gemini.calls
        self.assertSent(call, [self.CLEAN, self.MARKED, self.REFERENCE, self.PHOTO], "attached picture 1", 2)
        self.assertFalse(call["store"])

    def test_parent_without_a_usable_interaction(self):
        ways = [{"photo_count": 1}, {"model_name": "gemini-3-pro-image"}, {"interaction_id": ""}]
        for change in ways:
            with self.subTest(change):
                parent = self.generate().json()
                Generation.objects.filter(pk=parent["generation"]["id"]).update(**change)
                self.gemini.calls.clear()
                self.mark(marked=parent["generation"]["id"], conversation_id=parent["conversation"]["id"])
                self.assertSent(self.gemini.calls[0], [self.CLEAN, self.MARKED], "attached picture 1", 2)

    def test_does_not_use_up_a_reference(self):
        source = self.small_source()
        photos = [make_image()] * 3
        self.assertEqual(self.mark(photos=photos, references=[source]).status_code, 200)
        self.assertEqual(len(self.gemini.calls[0]["images"]), 6)
        self.assertError(self.mark(photos=[*photos, make_image()], references=[source]), 400, "invalid")

    def test_a_full_set_of_files_stays_in_memory(self):
        full = make_image() + b"\x00" * (images.MAX_PHOTO_BYTES - 1024)
        with mock.patch("django.core.files.uploadhandler.TemporaryUploadedFile", side_effect=AssertionError):
            self.assertEqual(self.mark(photos=[full] * 4, markup=full).status_code, 200)

    def test_retry_and_retry_of_a_retry(self):
        self.gemini.errors = [GenerationError("overloaded", "x")]
        failed = self.mark().json()["generation"]
        self.assertEqual(failed["status"], "failed")
        self.generate(conversation_id=self.conversation, prompt="Something else")
        retried = self.retry(failed["id"]).json()["generation"]
        again = self.retry(retried["id"]).json()["generation"]
        self.assertEqual((retried["prompt"], again["prompt"]), (self.SHOWN, self.SHOWN))
        first, _, second, third = self.gemini.calls
        self.assertSent(first, [self.MARKED], "the last image you made", 1, previous="v1_1")
        self.assertEqual((second, third), (first, first))
        for generation in (retried, again):
            self.assertEqual([r["is_markup"] for r in generation["references"]], [True])
            self.assertEqual(self.client.get(generation["references"][0]["url"]).status_code, 200)
            self.assertEqual(str(Generation.objects.get(pk=generation["id"]).parent_id), self.first)

        Generation.objects.filter(pk=self.first).update(interaction_id="")
        self.retry(again["id"])
        self.assertSent(self.gemini.calls[-1], [self.CLEAN, self.MARKED], "attached picture 1", 2)

    def test_repost_is_billed_once(self):
        id = str(uuid.uuid4())
        first = self.mark(id=id).json()
        files = self.files()
        self.assertEqual(self.mark(id=id).json(), first)
        self.assertEqual(self.mark(id=id, markup=b"broken").json(), first)
        self.assertEqual((len(self.gemini.calls), self.files()), (1, files))

    def test_unusable_images(self):
        elsewhere = self.generate().json()["generation"]["id"]
        self.gemini.errors = [GenerationError("refused", "x")]
        failed = self.generate(conversation_id=self.conversation).json()["generation"]["id"]
        self.make_user("bob")
        bob = self.login("bob")
        foreign = self.generate(bob).json()
        rows, files, calls = Generation.objects.count(), self.files(), len(self.gemini.calls)

        foreign_id, foreign_chat = foreign["generation"]["id"], foreign["conversation"]["id"]
        cases = [
            {"marked": elsewhere},
            {"marked": failed},
            {"marked": foreign_id},
            {"marked": foreign_id, "conversation_id": foreign_chat},
            {"marked": str(uuid.uuid4())},
            {"marked": "nope"},
            {"marked": 5},
            {"conversation_id": None},
            {"client": bob},
            {"client": bob, "conversation_id": foreign_chat},
        ]
        for case in cases:
            with self.subTest(case):
                error = self.assertError(self.mark(**case), 400, "invalid")
                self.assertEqual(list(error["fields"]), ["marked_generation_id"])
        Generation.objects.filter(pk=self.first).update(image="")
        self.assertIn("marked_generation_id", self.assertError(self.mark(), 400, "invalid")["fields"])
        self.assertEqual((Generation.objects.count(), self.files(), len(self.gemini.calls)), (rows, files, calls))

    def test_comments_or_text_alone(self):
        self.assertEqual(self.mark(prompt="", comments=[self.PIN]).json()["generation"]["prompt"], "1. make this brass")
        self.assertTrue(
            self.gemini.calls[-1]["prompt"].endswith("Request:\n1. At 42% from the left, 31% from the top: make this brass")
        )
        generation = self.mark(comments=[]).json()["generation"]
        self.assertEqual((generation["prompt"], generation["references"][0]["is_markup"]), ("Warmer light", True))
        self.assertTrue(self.gemini.calls[-1]["prompt"].endswith("Request:\nWarmer light"))
        self.assertIn("prompt", self.assertError(self.mark(prompt=" ", comments=[]), 400, "invalid")["fields"])

    def test_comment_text_is_cleaned(self):
        comment = {**self.PIN, "text": "  make\x00 this\n2. brass \ud800 "}
        self.assertEqual(self.mark(prompt="", comments=[comment]).json()["generation"]["prompt"], "1. make this 2. brass ?")

    def test_comments_count_towards_the_prompt_limit(self):
        long = [{**self.PIN, "text": "x" * (views.MAX_PROMPT_CHARS // 2)}] * 2
        self.assertIn("prompt", self.assertError(self.mark(comments=long), 400, "invalid")["fields"])

    def test_unusable_comments(self):
        pin, box = self.PIN, self.DRAWING["box"]
        bad = [
            "nope", {"a": 1}, 5, ["nope"], [None], [{}], [pin] * (views.MAX_COMMENTS + 1),
            [{**pin, "text": " "}], [{**pin, "text": 5}], [{"text": "x", "x": 1}],
            *([{**pin, "x": x}] for x in (-1, 100.1, "5", None, True, float("nan"), float("inf"), [1])),
            *([{"text": "x", "box": b}] for b in (None, 5, "abcd", [], box[:3], [*box, 1], [35, 50, 10, 80], [10, 80, 35, 50], [0, 0, 101, 5])),
        ]
        for comments in bad:
            with self.subTest(comments):
                error = self.assertError(self.mark(comments=comments), 400, "invalid")
                self.assertEqual(list(error["fields"]), ["comments"])
        self.assertIn("markup", self.assertError(self.generate(comments=[pin]), 400, "invalid")["fields"])
        self.assertEqual(self.mark(comments=[pin] * views.MAX_COMMENTS).status_code, 200)
        self.assertEqual(self.mark(comments=[{"text": "x", "x": 0, "y": 100}, {"text": "x", "box": [5, 5, 5, 5]}]).status_code, 200)
        self.assertEqual(Generation.objects.count(), 3)

    def test_unusable_files(self):
        bad = {
            "missing": False,
            "text": b"hello",
            "png": make_image(format="PNG"),
            "truncated": make_image(600, 600)[:900],
            "heavy": make_image() + b"\x00" * images.MAX_PHOTO_BYTES,
        }
        for name, markup in bad.items():
            with self.subTest(name):
                error = self.assertError(self.mark(markup=markup), 400, "invalid")
                self.assertEqual(list(error["fields"]), ["markup"])
        form = {"markup": SimpleUploadedFile("markup.jpg", make_image(), "image/jpeg")}
        data = {"id": str(uuid.uuid4()), "prompt": "x", "conversation_id": self.conversation}
        response = self.client.post("/api/generations", {"data": json.dumps(data), **form})
        self.assertIn("markup", self.assertError(response, 400, "invalid")["fields"])
        self.assertEqual((Generation.objects.count(), self.gemini.calls), (1, []))

    def test_marked_copy_is_private_and_deleted_with_the_chat(self):
        source = self.small_source()
        before = self.files()
        generation = self.mark(references=[source]).json()["generation"]
        self.retry(generation["id"])
        self.assertEqual(len(self.files()), len(before) + 6)
        url = generation["references"][0]["url"]
        self.make_user("mallory")
        self.assertError(self.login("mallory").get(url), 404, "not_found")
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f"/api/conversations/{self.conversation}")
        self.assertEqual(len(self.files()), len(before) - 2)
        self.assertError(self.client.get(url), 404, "not_found")

    def test_deleting_the_chat_while_the_marked_copy_is_saved(self):
        id, save = uuid.uuid4(), FileSystemStorage.save

        def delete_first(*args, **kwargs):
            with self.captureOnCommitCallbacks(execute=True):
                services.delete_conversation(Conversation.objects.get(pk=self.conversation))
            return save(*args, **kwargs)

        with mock.patch.object(FileSystemStorage, "save", delete_first):
            self.assertError(self.mark(id=str(id)), 404, "not_found")
        self.assertEqual((self.gemini.calls, self.files()), ([], []))
        self.assertEqual(Generation.objects.get(pk=id).status, "failed")

    def test_failure_to_store_the_marked_copy(self):
        with mock.patch("django.core.files.storage.FileSystemStorage.save", side_effect=OSError):
            with self.assertLogs("studio"):
                generation = self.mark().json()["generation"]
        self.assertEqual((generation["status"], len(generation["references"])), ("failed", 1))
        with self.assertLogs("studio"):
            self.assertEqual(self.retry(generation["id"]).json()["generation"]["status"], "failed")
        self.assertEqual(self.gemini.calls, [])

    def test_no_query_while_gemini_works(self):
        events = []

        def log_query(execute, *args):
            events.append("query")
            return execute(*args)

        self.gemini.during = lambda: self.assertEqual(events[-1], "close")
        self.gemini.errors = [gemini.PreviousInteractionRejected()]
        with (
            mock.patch.object(services, "close_old_connections", lambda: events.append("close")),
            connection.execute_wrapper(log_query),
            self.assertLogs("studio", "WARNING"),
        ):
            self.assertEqual(self.mark().json()["generation"]["status"], "done")
        self.assertEqual(len(self.gemini.calls), 2)


class ConversationTests(StudioTestMixin, TestCase):
    def test_list_and_rename(self):
        old = self.generate(prompt="First " * 40).json()["conversation"]
        new = self.generate(prompt="Second").json()["conversation"]
        self.assertLessEqual(len(old["title"]), services.TITLE_LENGTH)
        self.generate(conversation_id=old["id"])
        listed = self.client.get("/api/conversations").json()["conversations"]
        self.assertEqual([c["id"] for c in listed], [old["id"], new["id"]])

        path = f"/api/conversations/{new['id']}"
        response = self.client.patch(path, {"title": "  Bikes\n and more "}, content_type="application/json")
        self.assertEqual(response.json()["conversation"]["title"], "Bikes and more")
        self.assertEqual(response.json()["conversation"]["updated_at"], listed[1]["updated_at"])
        self.assertError(self.client.patch(path, {"title": " "}, content_type="application/json"), 400, "invalid")

    def test_list_does_not_query_per_row(self):
        self.generate()
        with self.assertNumQueries(3):
            self.client.get("/api/conversations")
        self.generate()
        with self.assertNumQueries(3):
            self.client.get("/api/conversations")

    def test_delete_removes_files_but_not_usage(self):
        source = self.source()
        StudioProfile.objects.update(daily_limit=2)
        before = self.files()
        body = self.generate(references=[source]).json()
        self.assertEqual(len(self.files()), len(before) + 3)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete(f"/api/conversations/{body['conversation']['id']}")
        self.assertEqual(response.status_code, 204)
        self.assertCountEqual(self.files(), before)
        generation = body["generation"]
        for path in [
            f"/api/conversations/{body['conversation']['id']}",
            f"/api/generations/{generation['id']}",
            generation["image_url"],
            generation["references"][0]["url"],
        ]:
            self.assertError(self.client.get(path), 404, "not_found")
        self.assertError(self.retry(generation["id"]), 404, "not_found")
        self.assertError(self.generate(id=generation["id"]), 404, "not_found")
        self.assertError(self.generate(conversation_id=body["conversation"]["id"]), 404, "not_found")
        self.assertEqual(len(self.client.get("/api/conversations").json()["conversations"]), 1)
        self.assertEqual(self.client.get("/api/me").json()["user"]["usage"]["used_today"], 2)
        self.assertError(self.generate(), 429, "daily_limit")

    def _delete_chat_of(self, id):
        services.delete_conversation(Generation.objects.get(pk=id).conversation)

    def test_delete_while_generating(self):
        source, id = self.source(), uuid.uuid4()
        before = self.files()
        self.gemini.during = lambda: self._delete_chat_of(id)
        with self.captureOnCommitCallbacks(execute=True):
            self.assertError(self.generate(id=id, references=[source]), 404, "not_found")
        row = Generation.objects.get(pk=id)
        self.assertEqual((row.status, row.image.name, row.estimated_cost), ("done", "", Decimal("0.0336")))
        self.assertCountEqual(self.files(), before)

    def test_delete_before_the_call_is_never_billed(self):
        source, id = self.source(), uuid.uuid4()
        before = self.files()
        copy_sources = services._copy_sources

        def delete_first(*args):
            self._delete_chat_of(id)
            copy_sources(*args)

        with mock.patch.object(services, "_copy_sources", delete_first):
            with self.captureOnCommitCallbacks(execute=True):
                self.assertError(self.generate(id=id, references=[source]), 404, "not_found")
        self.assertEqual(self.gemini.calls, [])
        self.assertEqual(Generation.objects.get(pk=id).status, "failed")
        self.assertEqual(services.get_usage(self.user)["used_today"], 1)
        self.assertCountEqual(self.files(), before)


class IsolationTests(StudioTestMixin, TestCase):
    def test_other_users_see_nothing(self):
        source = self.source()
        body = self.generate(references=[source]).json()
        generation, conversation = body["generation"], body["conversation"]["id"]
        self.make_user("mallory", is_staff=True, is_superuser=True)
        mallory = self.login("mallory")
        urls = [
            f"/api/conversations/{conversation}",
            f"/api/generations/{generation['id']}",
            generation["image_url"],
            generation["preview_url"],
            generation["download_url"],
            generation["references"][0]["url"],
        ]
        for url in urls:
            with self.subTest(url):
                self.assertEqual(self.client.get(url).status_code, 200)
                self.assertError(mallory.get(url), 404, "not_found")
                self.assertError(Client(headers={"host": HOST}).get(url), 401, "unauthenticated")
        self.assertEqual(mallory.get("/api/conversations").json(), {"conversations": []})
        path = f"/api/conversations/{conversation}"
        self.assertError(mallory.patch(path, {"title": "x"}, content_type="application/json"), 404, "not_found")
        self.assertError(mallory.delete(path), 404, "not_found")
        self.assertError(self.generate(mallory, conversation_id=conversation), 404, "not_found")
        self.assertError(self.generate(mallory, id=generation["id"]), 404, "not_found")
        retry = self.post(mallory, f"/api/generations/{generation['id']}/retry", {"id": str(uuid.uuid4())})
        self.assertError(retry, 404, "not_found")
        self.assertEqual(len(self.gemini.calls), 1)


class FileTests(StudioTestMixin, TestCase):
    def test_headers_and_content(self):
        generation = self.generate(prompt="Ein Fahrrad, دوچرخه قرمز!").json()["generation"]
        row = Generation.objects.get()
        response = self.client.get(generation["image_url"])
        self.assertTrue(response.is_async)
        self.assertEqual(b"".join(read_stream(response)), row.image.read())
        self.assertEqual(response["Content-Type"], "image/jpeg")
        self.assertEqual(response["Cache-Control"], "private, max-age=31536000, immutable")
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertNotIn("Content-Length", response)
        self.assertNotIn("Content-Disposition", response)
        disposition = self.client.get(generation["download_url"])["Content-Disposition"]
        self.assertTrue(disposition.startswith("attachment; filename*=utf-8''ein-fahrrad-"), disposition)
        self.assertTrue(disposition.endswith("-1k.jpg"))

    def test_streams_in_chunks(self):
        generation = self.generate().json()["generation"]
        row = Generation.objects.get()
        Path(self.media / row.image.name).write_bytes(b"x" * 1_000_000)
        chunks = read_stream(self.client.get(generation["image_url"]))
        self.assertEqual([len(c) for c in chunks], [262144, 262144, 262144, 213568])

    def test_missing_file(self):
        generation = self.generate().json()["generation"]
        for file in self.files():
            file.unlink()
        self.assertError(self.client.get(generation["image_url"]), 404, "not_found")


class ImageTests(SimpleTestCase):
    def test_reference_is_a_small_jpeg(self):
        for format, size, expected in [("JPEG", (8000, 2000), (3072, 768)), ("PNG", (60, 40), (60, 40))]:
            data = images.make_reference(io.BytesIO(make_image(*size, format=format, mode="RGB")))
            image = Image.open(io.BytesIO(data))
            self.assertEqual((image.format, image.size), ("JPEG", expected))

    def test_preview_of_a_4k_image_never_decodes_it_whole(self):
        data = make_image(5440, 3060)
        sizes = []
        load = Image.Image.thumbnail

        def spy(image, *args, **kwargs):
            sizes.append(image.size)
            return load(image, *args, **kwargs)

        with mock.patch.object(Image.Image, "thumbnail", spy):
            rendered = images.render_output(data)
        self.assertEqual((rendered.width, rendered.height, rendered.mime_type), (5440, 3060, "image/jpeg"))
        self.assertEqual(sizes, [(2720, 1530)])
        self.assertEqual(Image.open(io.BytesIO(rendered.preview)).size, (1600, 900))


class QueueTests(StudioTestMixin, TransactionTestCase):
    def test_waits_for_a_slot_without_expiring(self):
        conversation = Conversation.objects.create(user=self.user, title="x")
        generation = Generation.objects.create(
            conversation=conversation, user=self.user, prompt="x", size="4K", aspect_ratio="auto", model_name="m"
        )
        slots = mock.Mock(acquire=mock.Mock(side_effect=[False, False, True]))
        stale = timezone.now() - timedelta(minutes=11)

        def almost_expired():
            Generation.objects.update(active_at=stale)
            return mock.DEFAULT

        with mock.patch.object(services, "_large_slots", slots):
            almost_expired()
            services.run_generation(generation)
        generation.refresh_from_db()
        self.assertEqual(generation.status, "done")
        self.assertGreater(generation.active_at, stale + timedelta(minutes=10))
        self.assertEqual((slots.acquire.call_count, slots.release.call_count), (3, 1))

    def test_at_most_two_4k_at_once(self):
        running, peak, lock = 0, 0, threading.Lock()

        def work():
            nonlocal running, peak
            with services._slot(mock.Mock(size="4K")):
                with lock:
                    running += 1
                    peak = max(peak, running)
                time.sleep(0.05)
                with lock:
                    running -= 1

        with mock.patch.object(services, "close_old_connections"):
            threads = [threading.Thread(target=work) for _ in range(6)]
            [t.start() for t in threads]
            [t.join() for t in threads]
        self.assertEqual(peak, 2)

    def test_get_game_model(self):
        self.assertEqual(services.get_game_model(), "gemini-nano-banana-3")
        ImageSettings(game_model="gemini-3.1-flash-image").save()
        results = []
        thread = threading.Thread(target=lambda: results.append(services.get_game_model()))
        thread.start()
        thread.join()
        self.assertEqual(results, ["gemini-3.1-flash-image"])
        with mock.patch.object(ImageSettings.objects, "filter", side_effect=RuntimeError), self.assertLogs("studio"):
            self.assertEqual(services.get_game_model(), "gemini-nano-banana-3")


class ModelChoiceTests(StudioTestMixin, TestCase):
    def choose(self, model):
        settings = ImageSettings.load()
        settings.studio_model = model
        settings.save()

    def test_config_follows_the_model(self):
        self.choose("gemini-3-pro-image")
        config = self.client.get("/api/me").json()["config"]
        self.assertEqual((config["model_label"], len(config["aspect_ratios"])), ("Nano Banana Pro", 11))
        self.assertError(self.generate(aspect_ratio="1:8"), 400, "invalid")
        self.generate(size="4K")
        self.assertEqual(Generation.objects.get().estimated_cost, Decimal("0.24"))

    def test_unknown_model(self):
        self.choose("gemini-9-image")
        config = self.client.get("/api/me").json()["config"]
        self.assertEqual((config["model_label"], len(config["aspect_ratios"])), ("gemini-9-image", 15))
        self.assertEqual(self.generate().json()["generation"]["status"], "done")
        self.assertIsNone(Generation.objects.get().estimated_cost)

    def test_switching_models_sends_the_image_and_retry_uses_the_current_one(self):
        first = self.generate().json()
        conversation = first["conversation"]["id"]
        self.choose("gemini-3.1-flash-image")
        second = self.generate(conversation_id=conversation).json()["generation"]
        self.choose("gemini-3-pro-image")
        self.retry(second["id"])
        for call, model in zip(self.gemini.calls[1:], ["gemini-3.1-flash-image", "gemini-3-pro-image"], strict=True):
            self.assertEqual(call["model"], model)
            self.assertNotIn("previous_interaction_id", call)
            self.assertEqual(len(call["images"]), 1)

    def test_singleton(self):
        self.choose("a")
        ImageSettings(studio_model="b").save()
        self.assertEqual(ImageSettings.objects.count(), 1)
        self.assertEqual(ImageSettings.load().studio_model, "b")


class AdminTests(StudioTestMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.make_user("owner", is_staff=True, is_superuser=True)
        self.admin = self.login("owner")
        self.make_user("pending", is_active=False)

    def act(self, action, *usernames):
        ids = list(User.objects.filter(username__in=usernames).values_list("pk", flat=True))
        return self.admin.post("/admin/auth/user/", {"action": action, "_selected_action": ids}, follow=True)

    def test_user_list(self):
        self.generate()
        self.generate()
        Generation.objects.filter(pk=Generation.objects.first().pk).update(estimated_cost=None)
        response = self.admin.get("/admin/auth/user/")
        self.assertContains(response, "Waiting for approval", 1)
        self.assertContains(response, "$0.03 + 1 of unknown cost")
        users = list(response.context["cl"].result_list)
        self.assertEqual(users[0].username, "pending")
        alice = next(u for u in users if u.username == "alice")
        self.assertEqual((alice._today, alice._total, alice._unknown), (2, 2, 1))
        for column in range(8):
            self.assertEqual(self.admin.get(f"/admin/auth/user/?o={column}").status_code, 200)

    def test_user_list_does_not_query_per_row(self):
        def count():
            with CaptureQueriesContext(connection) as context:
                self.admin.get("/admin/auth/user/")
            return len(context)

        before = count()
        for i in range(5):
            self.make_user(f"more{i}")
        self.assertEqual(count(), before)

    def test_approve_and_revoke(self):
        self.act("approve", "pending")
        client = self.login("pending")
        self.act("revoke", "pending", "owner")
        self.assertError(client.get("/api/conversations"), 401, "unauthenticated")
        self.assertTrue(User.objects.get(username="owner").is_active)
        self.assertContains(self.admin.get("/admin/auth/user/"), "Revoked")

    def test_images_today_are_weighted(self):
        self.generate(size="2K")
        self.generate(size="4K")
        response = self.admin.get("/admin/auth/user/")
        self.assertContains(response, '<td class="field-images_today">3.5</td>', html=True)
        self.assertContains(response, '<td class="field-images_total">2</td>', html=True)

    def test_user_page_has_the_limit(self):
        response = self.admin.get(f"/admin/auth/user/{self.user.pk}/change/")
        self.assertContains(response, "studio_profile-0-daily_limit")
        self.assertEqual(self.admin.get("/admin/auth/user/add/").status_code, 200)

    def test_generations_are_read_only(self):
        self.generate(prompt="p" * 200)
        pk = Generation.objects.get().pk
        self.assertContains(self.admin.get("/admin/studio/generation/"), "$0.0336")
        response = self.admin.get(f"/admin/studio/generation/{pk}/change/")
        self.assertContains(response, "p" * 79 + "…")
        self.assertNotContains(response, "p" * 81)
        self.assertNotContains(response, "studio/images/")
        self.assertEqual(self.admin.get("/admin/studio/generation/add/").status_code, 403)
        self.assertEqual(self.admin.post(f"/admin/studio/generation/{pk}/delete/", {"post": "yes"}).status_code, 403)

    def save_models(self, **data):
        data = {"studio_model": "gemini-nano-banana-3", "game_model": "gemini-nano-banana-3", **data}
        return self.admin.post("/admin/studio/imagesettings/1/change/", data, follow=True)

    def test_image_settings_page(self):
        response = self.admin.get("/admin/studio/imagesettings/", follow=True)
        self.assertEqual(response.redirect_chain, [("/admin/studio/imagesettings/1/change/", 302)])
        self.assertContains(response, '<option value="gemini-3-pro-image">Nano Banana Pro</option>')
        self.assertEqual(self.admin.get("/admin/studio/imagesettings/add/").status_code, 403)
        self.assertEqual(self.admin.get("/admin/studio/imagesettings/1/delete/").status_code, 403)

    def test_changed_models_are_checked(self):
        ImageSettings.load()
        with mock.patch.object(gemini, "model_exists", return_value=True) as check:
            self.save_models(game_model="gemini-4")
            check.assert_called_once_with("gemini-4")
            self.assertEqual(ImageSettings.load().game_model, "gemini-4")
            check.return_value = False
            response = self.save_models(studio_model="gemini-typo", game_model="gemini-4")
            self.assertContains(response, "Gemini has no model with this id.")
            self.assertEqual(ImageSettings.load().studio_model, "gemini-nano-banana-3")
            check.return_value = None
            response = self.save_models(studio_model="gemini-5", game_model="gemini-4")
            self.assertContains(response, "couldn&#x27;t confirm")
            self.assertEqual(ImageSettings.load().studio_model, "gemini-5")
            self.assertContains(self.save_models(studio_model="no/slashes or spaces"), "Enter a model id")


class FakeServer:
    """A local stand-in for the Gemini API that counts requests."""

    def __init__(self, respond):
        self.requests = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                self.answer(body)

            def do_GET(self):
                self.answer(None)

            def answer(self, body):
                fake.requests.append((self.path, body))
                status, payload = respond(len(fake.requests))
                data = json.dumps(payload).encode()
                try:
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except OSError:
                    pass

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        patcher = mock.patch.dict("os.environ", {"GEMINI_API_KEY": "test-key", "GOOGLE_GEMINI_BASE_URL": self.url})
        self.patcher = patcher
        patcher.start()
        return self

    def __exit__(self, *args):
        self.patcher.stop()
        self.server.shutdown()
        self.server.server_close()


def api_error(status, message="nope"):
    return status, {"error": {"code": status, "message": message, "status": "X"}}


def interaction(**kwargs):
    return 200, {"id": "v1_abc", "status": "completed", "model": "m", "steps": [], **kwargs}


def image_step(data):
    content = {"type": "image", "mime_type": "image/jpeg", "data": base64.b64encode(data).decode()}
    return [{"type": "model_output", "content": [content]}]


class GeminiClientTests(SimpleTestCase):
    """Runs the real SDK against a local server."""

    def call(self, respond, **kwargs):
        with FakeServer(respond) as server:
            try:
                result = gemini.generate(
                    **{"model": "m", "prompt": "hi", "size": "1K", "aspect_ratio": "auto", **kwargs}
                )
            except Exception as e:
                result = e
        return result, server.requests

    def test_sdk_retries_by_default(self):
        """The control for the next test: without our option, a 503 is sent again."""
        with FakeServer(lambda n: api_error(503)) as server:
            options = {"api_version": "v1beta", "retry_options": {"initial_delay": 0.01, "max_delay": 0.01}}
            client = genai.Client(http_options=options)
            with self.assertRaises(Exception) as caught:
                client.interactions.create(model="m", input="hi")
        self.assertEqual((caught.exception.status_code, len(server.requests)), (503, 5))

    def test_503_is_sent_once(self):
        with self.assertLogs("studio"):
            result, requests = self.call(lambda n: api_error(503))
        self.assertEqual((result.code, len(requests)), ("overloaded", 1))

    def test_timeout_is_sent_once(self):
        with mock.patch.dict(gemini.TIMEOUTS, {"1K": 0.2}), self.assertLogs("studio"):
            result, requests = self.call(lambda n: time.sleep(1) or interaction())
            self.assertEqual((result.code, len(requests)), ("timeout", 1))

    def test_error_mapping(self):
        for status, code in [(429, "overloaded"), (504, "timeout"), (500, "upstream"), (400, "upstream"), (403, "upstream")]:
            with self.subTest(status), self.assertLogs("studio"):
                result, requests = self.call(lambda n: api_error(status))
                self.assertEqual((result.code, len(requests)), (code, 1))
        with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "k", "GOOGLE_GEMINI_BASE_URL": "http://127.0.0.1:9"}):
            with self.assertLogs("studio"), self.assertRaises(GenerationError) as caught:
                gemini.generate(model="m", prompt="hi", size="1K", aspect_ratio="auto")
        self.assertEqual(caught.exception.code, "upstream")

    def test_success(self):
        data = make_image()
        usage = {"total_input_tokens": 7, "total_output_tokens": 1000, "total_thought_tokens": 20}
        result, [(path, body)] = self.call(
            lambda n: interaction(steps=image_step(data), usage=usage),
            size="4K", aspect_ratio="16:9", images=[(b"abc", "image/jpeg")], previous_interaction_id="v1_x",
        )
        self.assertEqual(result, gemini.Result(data, "v1_abc", 7, 1020))
        self.assertEqual(path, "/v1beta/interactions")
        self.assertEqual(body["previous_interaction_id"], "v1_x")
        self.assertEqual(body["response_format"], {"type": "image", "image_size": "4K", "aspect_ratio": "16:9"})
        [turn] = body["input"]
        self.assertEqual([part["type"] for part in turn["content"]], ["image", "text"])

    def test_auto_ratio_is_left_out(self):
        _, [(_, body)] = self.call(lambda n: interaction(steps=image_step(make_image())))
        self.assertEqual(body["response_format"], {"type": "image", "image_size": "1K"})
        self.assertEqual(body["input"], "hi")

    def test_unstored_call(self):
        _, [(_, body)] = self.call(lambda n: interaction(steps=image_step(make_image())), store=False)
        self.assertIs(body["store"], False)
        _, [(_, body)] = self.call(lambda n: interaction(steps=image_step(make_image())))
        self.assertNotIn("store", body)

    def test_refusal(self):
        steps = [{"type": "model_output", "content": [{"type": "text", "text": "I can't draw that."}]}]
        result, _ = self.call(lambda n: interaction(steps=steps))
        self.assertEqual((result.code, result.message), ("refused", "I can't draw that."))
        result, _ = self.call(lambda n: interaction())
        self.assertEqual((result.code, result.message), ("refused", gemini.REFUSED_MESSAGE))
        with self.assertLogs("studio"):
            result, _ = self.call(lambda n: interaction(status="failed"))
        self.assertEqual(result.code, "upstream")

    def test_bad_previous_id(self):
        for status in (400, 404):
            result, requests = self.call(lambda n: api_error(status), previous_interaction_id="v1_old")
            self.assertIsInstance(result, gemini.PreviousInteractionRejected)
            self.assertEqual(len(requests), 1)

    def test_model_exists(self):
        answers = {200: True, 404: False, 403: None, 503: None}
        for status, expected in answers.items():
            respond = lambda n: (200, {"name": "models/m"}) if status == 200 else api_error(status)
            with self.subTest(status), FakeServer(respond) as server:
                self.assertIs(gemini.model_exists("m"), expected)
                self.assertEqual([path for path, _ in server.requests], ["/v1beta/models/m"])
        with mock.patch.dict("os.environ", {"GEMINI_API_KEY": ""}):
            self.assertIsNone(gemini.model_exists("m"))


@override_settings(DEBUG=True)
class MockModeTests(SimpleTestCase):
    def setUp(self):
        for patcher in [
            mock.patch.dict("os.environ", {"GEMINI_API_KEY": ""}),
            mock.patch.object(gemini, "MOCK_DELAY", 0),
        ]:
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_mock(self):
        result = gemini.generate(model="m", prompt="hi", size="1K", aspect_ratio="16:9")
        self.assertEqual(Image.open(io.BytesIO(result.image)).size, (1365, 768))
        with self.assertRaises(GenerationError) as caught:
            gemini.generate(model="m", prompt="please refuse", size="1K", aspect_ratio="1:1")
        self.assertEqual(caught.exception.code, "refused")


class SettingsTests(SimpleTestCase):
    def load(self, **env):
        with mock.patch.dict("os.environ", env, clear=True):
            return runpy.run_path(settings.BASE_DIR / "core" / "settings.py")

    def test_hosts_are_always_trusted(self):
        loaded = self.load(
            DJANGO_DEBUG="False", ALLOWED_HOSTS="thecityfriends.com", CSRF_TRUSTED_ORIGINS="https://x.run.app"
        )
        self.assertEqual(loaded["ALLOWED_HOSTS"], ["thecityfriends.com", HOST, "studio.localhost"])
        self.assertIn(f"https://{HOST}", loaded["CSRF_TRUSTED_ORIGINS"])
        self.assertIn("https://x.run.app", loaded["CSRF_TRUSTED_ORIGINS"])
        self.assertNotIn("http://localhost:5173", loaded["CSRF_TRUSTED_ORIGINS"])
        self.assertTrue(loaded["SESSION_COOKIE_SECURE"] and loaded["CSRF_COOKIE_SECURE"])
        self.assertEqual(self.load(ALLOWED_HOSTS="*")["ALLOWED_HOSTS"], ["*"])

    def test_studio_never_uses_the_public_bucket(self):
        loaded = self.load(GS_BUCKET_NAME="game", STUDIO_GS_BUCKET_NAME="studio")
        self.assertEqual(loaded["STORAGES"]["studio"]["OPTIONS"]["bucket_name"], "studio")
        for env in [{"GS_BUCKET_NAME": "game"}, {"GS_BUCKET_NAME": "game", "STUDIO_GS_BUCKET_NAME": "game"}]:
            loaded = self.load(**env)
            self.assertIsNone(loaded["STUDIO_GS_BUCKET_NAME"])
            self.assertIn("FileSystemStorage", loaded["STORAGES"]["studio"]["BACKEND"])
