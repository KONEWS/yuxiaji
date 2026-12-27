#!/usr/bin/env python3
"""Copy a complete Yuexiaji snapshot from the Worker to a local OpenList mount."""

import errno
import hashlib
import http.client
import json
import os
from pathlib import Path
import random
import re
import socket
import sys
import time
from urllib.parse import quote, urlencode, urlsplit
from zipfile import ZipFile


ARCHIVE_ID = re.compile(r"daily-\d{4}-\d{2}-\d{2}")
PARTIAL = re.compile(r"daily-\d{4}-\d{2}-\d{2}\.zip\.partial")
CHUNK_SIZE = 4 * 1024 * 1024
WORKER_PATH = "/api/backup/openlist"
RETRY_DELAYS = (4, 12)


class RequestError(Exception):
    def __init__(self, status, code=None, ray=None):
        super().__init__(status)
        self.status = status
        self.code = code if code in ("unauthorized", "backup_busy", "no_pending_backup", "backup_unavailable") else None
        self.ray = ray if ray and re.fullmatch(r"[0-9a-fA-F]{16,32}-[A-Z]{3}", ray) else None


def response_error(reply):
    # Only a machine-readable busy lease can make a conflict safe to retry.
    code = None
    if reply.status in (401, 409, 503):
        try:
            body = json.loads(reply.read(2049))
            if isinstance(body, dict):
                code = body.get("error")
        except (ValueError, OSError, http.client.HTTPException, RecursionError):
            pass
    return RequestError(reply.status, code, reply.getheader("CF-Ray"))


def transient(error):
    if isinstance(error, RequestError):
        return (error.status == 409 and error.code == "backup_busy") or error.status in (408, 500, 502, 503, 504)
    if isinstance(error, socket.gaierror):
        return error.errno == socket.EAI_AGAIN
    return (isinstance(error, (TimeoutError, socket.timeout, ConnectionError, http.client.IncompleteRead))
            or isinstance(error, OSError) and error.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ETIMEDOUT))


def log_failure(stage, error, started, extra=""):
    # Exception messages, request data and URLs can contain private information.
    details = f"type={type(error).__name__}"
    if isinstance(error, RequestError):
        details += f" http={error.status} code={error.code or 'unknown'}"
        if error.ray:
            details += f" ray={error.ray}"
    elif isinstance(error, OSError) and isinstance(error.errno, int):
        details += f" errno={error.errno}"
    print(f"backup stage={stage} {details} elapsed={time.monotonic() - started:.2f}s {extra}".rstrip(),
          file=sys.stderr, flush=True)


def worker_request(stage, operation):
    """Retry only the Worker's idempotent requests, never a cloud upload."""
    for attempt in range(1, len(RETRY_DELAYS) + 2):
        started = time.monotonic()
        try:
            return operation()
        except Exception as error:
            if attempt > len(RETRY_DELAYS) or not transient(error):
                raise
            delay = RETRY_DELAYS[attempt - 1] + random.uniform(0, 2)
            log_failure(stage, error, started, f"attempt={attempt} retry_in={delay:.1f}s")
            time.sleep(delay)


class Endpoint:
    def __init__(self, address, *, loopback_only=False, timeout=90):
        self.url = urlsplit(address)
        local = self.url.hostname in ("127.0.0.1", "::1", "localhost")
        if (not self.url.hostname or self.url.username or self.url.password or self.url.query
                or self.url.fragment or (loopback_only and not local)
                or self.url.scheme not in (("https", "http") if local else ("https",))):
            raise ValueError("invalid service URL")
        self.timeout = timeout

    def request(self, method, path, *, headers=None, body=None, limit=CHUNK_SIZE):
        connection_type = http.client.HTTPSConnection if self.url.scheme == "https" else http.client.HTTPConnection
        connection = connection_type(self.url.hostname, self.url.port, timeout=self.timeout)
        try:
            connection.request(method, self.url.path.rstrip("/") + path, body=body, headers=headers or {})
            with connection.getresponse() as reply:
                if reply.status != 200:
                    raise response_error(reply)
                declared = reply.length
                data = reply.read(limit + 1)
                if len(data) > limit:
                    raise ValueError("response too large")
                if declared is not None and len(data) < declared:
                    raise http.client.IncompleteRead(data, declared - len(data))
                return data
        finally:
            connection.close()

    def post(self, path, payload, headers=None):
        return json.loads(self.request("POST", path, body=json.dumps(payload).encode(), limit=1024 * 1024,
                                       headers={**(headers or {}), "Content-Type": "application/json"}))


class Yuexiaji:
    def __init__(self):
        self.endpoint = Endpoint(os.environ["YUEXIAJI_URL"])
        self.headers = {"Authorization": "Bearer " + os.environ["YUEXIAJI_OPENLIST_BACKUP_TOKEN"]}

    def report(self, action, **fields):
        return worker_request(action, lambda: self.endpoint.post(
            WORKER_PATH + "?action=" + action, fields, self.headers))

    def chunk(self, query, length):
        # The Worker may deliberately return fewer bytes to cap R2 reads.
        data = self.endpoint.request("GET", WORKER_PATH + "?" + query, headers=self.headers, limit=length)
        if not data:
            raise http.client.IncompleteRead(b"", length)
        return data

    def download(self, partial, archive, size):
        if partial.exists() and partial.stat().st_size > size:
            partial.unlink()
        with partial.open("ab") as output:
            position = output.tell()
            while position < size:
                length = min(CHUNK_SIZE, size - position)
                query = urlencode({"id": archive, "offset": position})
                data = worker_request("download", lambda: self.chunk(query, length))
                output.write(data)
                position += len(data)
            output.flush()
            os.fsync(output.fileno())


class OpenList:
    def __init__(self):
        self.endpoint = Endpoint(os.getenv("OPENLIST_URL", "http://127.0.0.1:5244"),
                                 loopback_only=True, timeout=1800)
        self.folder = os.getenv("OPENLIST_BACKUP_FOLDER", "/").rstrip("/") or "/"
        if not self.folder.startswith("/") or any(part in (".", "..") for part in self.folder.split("/")):
            raise ValueError("invalid OpenList folder")
        self.headers = {}

    def login(self):
        record = self.endpoint.post("/api/auth/login", {
            "username": os.environ["OPENLIST_BACKUP_USERNAME"],
            "password": os.environ["OPENLIST_BACKUP_PASSWORD"],
        })
        if record.get("code") != 200 or not record.get("data", {}).get("token"):
            raise ValueError("OpenList login failed")
        self.headers = {"Authorization": record["data"]["token"]}

    def exists(self, filename, size):
        entries = self.endpoint.post("/api/fs/list", {"path": self.folder, "refresh": True, "per_page": 0},
                                     self.headers)
        if entries.get("code") != 200 or not isinstance(entries.get("data"), dict):
            raise ValueError("cannot check target directory")
        matches = [entry for entry in entries["data"].get("content") or [] if entry["name"] == filename]
        if not matches:
            return False
        if len(matches) != 1 or matches[0].get("is_dir") is not False or matches[0].get("size") != size:
            raise ValueError("backup filename already exists with different metadata")
        return True

    def save(self, file, filename, size):
        if self.exists(filename, size):
            return
        path = self.folder.rstrip("/") + "/" + filename
        headers = {**self.headers, "File-Path": quote(path), "As-Task": "false", "Overwrite": "false",
                   "Content-Type": "application/zip", "Content-Length": str(size)}
        try:
            with file.open("rb") as body:
                reply = self.endpoint.request("PUT", "/api/fs/put", headers=headers, body=body, limit=1024 * 1024)
            if json.loads(reply).get("code") != 200:
                raise ValueError("upload rejected")
        except (OSError, http.client.HTTPException, RequestError, ValueError):
            # An interrupted response can follow a successful write. Confirm before retrying.
            if self.exists(filename, size):
                return
            raise
        if not self.exists(filename, size):
            raise ValueError("uploaded file is not visible")


def verify(file):
    with ZipFile(file) as archive:
        if "backup.json" not in archive.namelist() or archive.testzip() is not None:
            raise ValueError("invalid archive")
    digest = hashlib.sha256()
    with file.open("rb") as source:
        for block in iter(lambda: source.read(CHUNK_SIZE), b""):
            digest.update(block)
    return digest.hexdigest()


def run(directory):
    stage = "poll"
    started = time.monotonic()
    try:
        worker = Yuexiaji()
        job = worker.report("poll")["job"]
        if job is None:
            return 0
        archive, size = job["id"], job["size"]
        if not ARCHIVE_ID.fullmatch(archive) or type(size) is not int or size <= 0:
            raise ValueError("invalid backup job")
        stage = "prepare"
        partial = directory / (archive + ".zip.partial")
        for old in directory.iterdir():
            if old != partial and PARTIAL.fullmatch(old.name):
                old.unlink()

        stage = "download"
        worker.download(partial, archive, size)
        stage = "verify"
        digest = verify(partial)
        filename = "月下集-" + archive.removeprefix("daily-") + "-" + digest[:16] + ".zip"
        stage = "login"
        openlist = OpenList()
        openlist.login()
        stage = "upload"
        openlist.save(partial, filename, size)
        stage = "complete"
        if worker.report("complete", id=archive, size=size, sha256=digest).get("ok") is not True:
            raise ValueError("missing backup acknowledgement")
        stage = "cleanup"
        partial.unlink(missing_ok=True)
        print("Backup confirmed: " + filename)
        return 0
    except Exception as error:
        log_failure(stage, error, started, "result=failed")
        if stage == "verify":
            partial.unlink(missing_ok=True)
        if stage in ("download", "verify", "login", "upload"):
            try:
                worker.report("fail", id=archive, stage=stage)
            except Exception as report_error:
                log_failure("fail", report_error, started, "result=failed")
        return 1


def main():
    # The Linux service must take the lock. Offline tests only import the runner.
    import fcntl

    os.umask(0o077)
    directory = Path(os.getenv("BACKUP_STATE_DIR", Path.home() / ".local/state/yuexiaji-openlist-backup"))
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / "runner.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        return run(directory)


if __name__ == "__main__":
    started = time.monotonic()
    try:
        sys.exit(main())
    except Exception as error:
        log_failure("local", error, started, "result=failed")
        sys.exit(1)
