"""Run with Python 3.9+ and -B. No network access or credentials needed."""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import ssl
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

script = Path(__file__).resolve().parents[1] / "scripts" / "openlist-backup.py"
spec = importlib.util.spec_from_file_location("runner", script)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class Response(io.BytesIO):
    def __init__(self, data, status=200, length=None):
        super().__init__(data)
        self.status = status
        self.length = len(data) if length is None else length
        self.meta = {}

    def getheader(self, key):
        return self.meta.get(key)


class RunnerTests(unittest.TestCase):
    def setUp(self):
        env = {"YUEXIAJI_URL": "https://demo.invalid", "YUEXIAJI_OPENLIST_BACKUP_TOKEN": "test-only",
               "OPENLIST_BACKUP_USERNAME": "local-only", "OPENLIST_BACKUP_PASSWORD": "private"}
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        enter = self.stack.enter_context
        enter(patch.dict(os.environ, env, clear=True))
        self.err = enter(contextlib.redirect_stderr(io.StringIO()))
        self.out = enter(contextlib.redirect_stdout(io.StringIO()))
        self.sleep = enter(patch.object(runner.time, "sleep"))
        self.remote = enter(patch.object(runner.http.client, "HTTPSConnection")).return_value
        self.local = enter(patch.object(runner.http.client, "HTTPConnection")).return_value
        self.tmp = Path(enter(TemporaryDirectory()))
        self.worker = runner.Yuexiaji()

    def tearDown(self):
        for secret in ("test-only", "private", "demo.invalid", "Bearer", "server-secret"):
            self.assertNotIn(secret, self.err.getvalue())

    def test_poll_busy_and_transient_failures(self):
        for failure in (Response(b'{"error":"backup_busy"}', 409), TimeoutError("server-secret"),
                        ConnectionResetError(), socket.gaierror(socket.EAI_AGAIN, "private"),
                        Response(b'{"error":"backup_unavailable"}', 503)):
            self.sleep.reset_mock()
            self.remote.getresponse.side_effect = [failure, Response(b'{"job":null}')]
            self.assertEqual(runner.run(self.tmp), 0)
            self.sleep.assert_called_once()
        self.assertIn("stage=poll", self.err.getvalue())
        self.assertIn("elapsed=", self.err.getvalue())
        self.assertIn("code=backup_busy", self.err.getvalue())

    def test_non_retryable_errors_do_not_repeat(self):
        for failure in (Response(b"server-secret", 401), Response(b'{"error":"no_pending_backup"}', 409),
                        Response(b'{"error":"server-secret"}', 409), Response(b"private", 409),
                        ssl.SSLCertVerificationError("server-secret"), Response(b'{"job":false}'),
                        Response(b'{"error":"server-secret"}')):
            self.remote.getresponse.reset_mock()
            self.remote.getresponse.side_effect = [failure]
            self.assertEqual(runner.run(self.tmp), 1)
            self.remote.getresponse.assert_called_once()
            self.sleep.assert_not_called()
        self.assertIn("http=401", self.err.getvalue())
        self.assertIn("result=failed", self.err.getvalue())

    def test_unauthorized_has_safe_diagnostics(self):
        denial = Response(b'{"error":"unauthorized","detail":"server-secret"}', 401)
        denial.meta["CF-Ray"] = "0123456789abcdef-HKG"
        self.remote.getresponse.return_value = denial
        self.assertEqual(runner.run(self.tmp), 1)
        self.assertIn("http=401 code=unauthorized ray=0123456789abcdef-HKG", self.err.getvalue())
        blocked = Response(b"<html>private</html>", 401)
        blocked.meta["CF-Ray"] = "server-secret"
        self.remote.getresponse.return_value = blocked
        self.assertEqual(runner.run(self.tmp), 1)
        self.assertIn("http=401 code=unknown", self.err.getvalue())
        self.sleep.assert_not_called()

    def test_two_retries_then_fail(self):
        self.remote.getresponse.side_effect = TimeoutError("server-secret")
        self.assertEqual(runner.run(self.tmp), 1)
        self.assertEqual(self.remote.getresponse.call_count, 3)
        delays = [call.args[0] for call in self.sleep.call_args_list]
        self.assertEqual(len(delays), 2)
        self.assertTrue(4 <= delays[0] <= 6 and 12 <= delays[1] <= 14)
        self.local.request.assert_not_called()

    def test_resume_short_chunks_and_truncated_response(self):
        partial = self.tmp / "daily-2026-12-20.zip.partial"
        partial.write_bytes(b"ab")
        self.remote.getresponse.side_effect = [
            Response(b"cd", length=5), Response(b"cd"), TimeoutError(), Response(b"efg")]
        self.worker.download(partial, "daily-2026-12-20", 7)
        self.assertEqual(partial.read_bytes(), b"abcdefg")
        paths = [call.args[1] for call in self.remote.request.call_args_list]
        self.assertEqual([path.split("offset=")[1] for path in paths], ["2", "2", "4", "4"])

    def test_interrupted_upload_confirmed_without_second_put_and_repeat_receipt(self):
        buf = io.BytesIO()
        with ZipFile(buf, "w") as archive:
            archive.writestr("backup.json", "{}")
        data = buf.getvalue()
        name = "月下集-2026-12-20-" + hashlib.sha256(data).hexdigest()[:16] + ".zip"
        job = {"id": "daily-2026-12-20", "size": len(data)}
        entry = {"name": name, "size": len(data), "is_dir": False}
        self.remote.getresponse.side_effect = [
            Response(json.dumps({"job": job}).encode()), Response(data),
            Response(b'{"error":"backup_busy"}', 409), Response(b'{"ok":true}')]
        self.local.getresponse.side_effect = [
            Response(b'{"code":200,"data":{"token":"local-only"}}'),
            Response(b'{"code":200,"data":{"content":[]}}'), ConnectionResetError(),
            Response(json.dumps({"code": 200, "data": {"content": [entry]}}).encode())]
        self.assertEqual(runner.run(self.tmp), 0)
        self.assertIn("Backup confirmed", self.out.getvalue())
        self.assertFalse(list(self.tmp.glob("*.partial")))
        calls = self.remote.request.call_args_list
        self.assertIn("action=complete", calls[-1].args[1])
        self.assertEqual(calls[-1], calls[-2])
        puts = [c for c in self.local.request.call_args_list if c.args[0] == "PUT"]
        self.assertEqual(len(puts), 1)
        self.assertEqual(puts[0].kwargs["headers"]["Overwrite"], "false")

    def test_unconfirmed_receipt_preserves_partial(self):
        data = self.tmp / "daily-2026-12-20.zip.partial"
        with ZipFile(data, "w") as archive:
            archive.writestr("backup.json", "{}")
        job = {"id": "daily-2026-12-20", "size": data.stat().st_size}
        self.remote.getresponse.side_effect = [Response(json.dumps({"job": job}).encode()), Response(b"{}")]
        with patch.object(runner, "OpenList"):
            self.assertEqual(runner.run(self.tmp), 1)
        self.assertTrue(data.exists())
        self.assertIn("stage=complete", self.err.getvalue())
        self.assertEqual(self.remote.request.call_count, 2)

        # A later poll can see the same job after an acknowledgement was lost.
        # The verified local ZIP and matching remote entry require no new transfer.
        name = "月下集-2026-12-20-" + hashlib.sha256(data.read_bytes()).hexdigest()[:16] + ".zip"
        entry = {"name": name, "size": job["size"], "is_dir": False}
        self.remote.getresponse.side_effect = [
            Response(json.dumps({"job": job}).encode()), Response(b'{"ok":true}')]
        self.local.getresponse.side_effect = [
            Response(b'{"code":200,"data":{"token":"local-only"}}'),
            Response(json.dumps({"code": 200, "data": {"content": [entry]}}).encode())]
        self.assertEqual(runner.run(self.tmp), 0)
        self.assertFalse(data.exists())
        self.assertTrue(all(c.args[0] == "POST" for c in self.remote.request.call_args_list))
        self.assertTrue(all(c.args[0] == "POST" for c in self.local.request.call_args_list))

    def test_bad_zip_is_reported_not_uploaded(self):
        old = self.tmp / "daily-2026-12-15.zip"
        old.write_bytes(b"old backup")
        self.remote.getresponse.side_effect = [
            Response(b'{"job":{"id":"daily-2026-12-20","size":3}}'), Response(b"bad"), Response(b'{"ok":true}')]
        self.assertEqual(runner.run(self.tmp), 1)
        self.assertIn("stage=verify", self.err.getvalue())
        self.assertIn("action=fail", self.remote.request.call_args.args[1])
        self.assertFalse(list(self.tmp.glob("*.partial")))
        self.assertEqual(old.read_bytes(), b"old backup")
        self.local.request.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
