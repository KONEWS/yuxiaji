#!/usr/bin/env python3
"""Copy a complete Yuexiaji snapshot from the Worker to a local OpenList mount."""

import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import quote, urlencode, urlsplit
from zipfile import ZipFile


ARCHIVE_ID = re.compile(r"daily-\d{4}-\d{2}-\d{2}")
PARTIAL = re.compile(r"daily-\d{4}-\d{2}-\d{2}\.zip\.partial")
CHUNK_SIZE = 4 * 1024 * 1024
WORKER_PATH = "/api/backup/openlist"


class RequestError(Exception):
    def __init__(self, status):
        self.status = status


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
                    raise RequestError(reply.status)
                data = reply.read(limit + 1)
                if len(data) > limit:
                    raise ValueError("response too large")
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
        return self.endpoint.post(WORKER_PATH + "?action=" + action, fields, self.headers)

    def download(self, partial, archive, size):
        if partial.exists() and partial.stat().st_size > size:
            partial.unlink()
        with partial.open("ab") as output:
            position = output.tell()
            while position < size:
                length = min(CHUNK_SIZE, size - position)
                query = urlencode({"id": archive, "offset": position})
                data = self.endpoint.request("GET", WORKER_PATH + "?" + query, headers=self.headers, limit=length)
                if not data:
                    raise ValueError("empty backup chunk")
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
    worker = Yuexiaji()
    job = worker.report("poll").get("job")
    if job is None:
        return
    archive, size = job["id"], job["size"]
    if not ARCHIVE_ID.fullmatch(archive) or not isinstance(size, int) or size <= 0:
        raise ValueError("invalid backup job")
    partial = directory / (archive + ".zip.partial")
    for old in directory.iterdir():
        if old != partial and PARTIAL.fullmatch(old.name):
            old.unlink()

    stage = "download"
    try:
        worker.download(partial, archive, size)
        stage = "verify"
        digest = verify(partial)
        filename = "月下集-" + archive.removeprefix("daily-") + "-" + digest[:16] + ".zip"
        stage = "login"
        openlist = OpenList()
        openlist.login()
        stage = "upload"
        openlist.save(partial, filename, size)
    except Exception:
        if stage == "verify":
            partial.unlink(missing_ok=True)
        try:
            worker.report("fail", id=archive, stage=stage)
        except Exception:
            pass
        print("Backup failed during " + stage, file=sys.stderr)
        return 1

    worker.report("complete", id=archive, size=size, sha256=digest)
    partial.unlink(missing_ok=True)
    print("Backup confirmed: " + filename)
    return 0


def main():
    os.umask(0o077)
    directory = Path(os.getenv("BACKUP_STATE_DIR", Path.home() / ".local/state/yuexiaji-openlist-backup"))
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / "runner.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        try:
            return run(directory)
        except RequestError as error:
            print(f"Worker backup request failed (HTTP {error.status})", file=sys.stderr)
        except Exception:
            print("Backup runner failed. Check its configuration and local storage.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
