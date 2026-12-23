import importlib.util
import io
from pathlib import Path
import unittest
from unittest import mock
import urllib.error

SCRIPT = Path(__file__).resolve().parents[1] / "check-private-local-apps.py"
SPEC = importlib.util.spec_from_file_location("local_apps", SCRIPT)
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


class Response(io.BytesIO):
    status = 200


class Opener:
    def __init__(self, token_status=401):
        self.token_status = token_status
        self.urls = []

    def open(self, request, timeout):
        self.urls.append(request.full_url)
        if request.full_url.endswith("/api/auth/convex-token"):
            raise urllib.error.HTTPError(request.full_url, self.token_status, "fixture", {}, None)
        return Response(b"")


class LocalAppsTests(unittest.TestCase):
    def test_listener_parser_requires_exact_ipv4_loopback_and_listen(self):
        text = "header\n0: 0100007F:99EE 00000000:0000 0A 0 0 0 0 0 123\n"
        text += "1: 00000000:99EE 00000000:0000 0A 0 0 0 0 0 456\n"
        self.assertEqual(CHECK.listening_inodes(text, 39406), {"123"})
        self.assertEqual(CHECK.listening_inodes(text, 39405), set())

    def test_checks_only_fixed_local_paths_and_anonymous_denial(self):
        opener = Opener()
        with mock.patch.object(CHECK, "service_listens", return_value=True):
            CHECK.check_app("fixture.service", 39362, opener)
        self.assertEqual(opener.urls, ["http://127.0.0.1:39362/operator-login",
                                       "http://127.0.0.1:39362/api/auth/convex-token"])

    def test_refuses_wrong_service_or_token_status(self):
        with mock.patch.object(CHECK, "service_listens", return_value=False):
            with self.assertRaises(ValueError):
                CHECK.check_app("fixture.service", 39362, Opener())
        with mock.patch.object(CHECK, "service_listens", return_value=True):
            with self.assertRaises(ValueError):
                CHECK.check_app("fixture.service", 39362, Opener(200))

    def test_redirects_are_not_followed(self):
        self.assertIsNone(CHECK.NoRedirect().redirect_request(None, None, 302, "", {}, "http://elsewhere"))


if __name__ == "__main__":
    unittest.main()
