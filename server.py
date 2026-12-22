#!/usr/bin/env python3
"""Lightweight persistent local server (SQLite + file storage + SSE sync) for the mobile screen mockup."""

from __future__ import annotations

import json
import mimetypes
import os
import queue
import re
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingMixIn
from http.server import HTTPServer
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "mockup.db"
MEDIA_FILENAME = "media_active"
MEDIA_PATH = DATA_DIR / MEDIA_FILENAME
CHUNK_SIZE = 65536

DEFAULT_SETTINGS = {
    "time": "11:26",
    "barFontSize": 14,
    "battery": 17,
    "signal": 4,
    "roaming": True,
    "wifi": True,
    "notifs": True,
    "charging": False,
    "camera": True,
    "mediaFit": "cover",
    "mediaBg": "white",
    "showTopBarOnVideo": False,
    "videoPaused": False,
    "videoMuted": True,
    "videoLoop": True,
    "videoRate": 1,
    "restartNonce": 0,
}

db_lock = threading.Lock()
sse_lock = threading.Lock()
sse_clients: set[queue.Queue[str]] = set()


def init_storage() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with db_lock:
        conn = sqlite3.connect(DB_PATH, timeout=15)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS app_state (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    settings_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS active_media (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    kind TEXT NOT NULL,
                    name TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )
                """
            )
            now_ms = int(time.time() * 1000)
            conn.execute(
                "INSERT OR IGNORE INTO app_state (id, settings_json, updated_at) VALUES (1, ?, ?)",
                (json.dumps(DEFAULT_SETTINGS), now_ms),
            )
            conn.commit()
        finally:
            conn.close()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    return conn


def read_state() -> dict:
    with db_lock:
        conn = get_conn()
        try:
            row = conn.execute("SELECT settings_json FROM app_state WHERE id = 1").fetchone()
            settings = dict(DEFAULT_SETTINGS)
            if row and row["settings_json"]:
                try:
                    parsed = json.loads(row["settings_json"])
                    if isinstance(parsed, dict):
                        settings.update(parsed)
                except json.JSONDecodeError:
                    pass

            mrow = conn.execute(
                "SELECT kind, name, mime_type, filename, size, updated_at FROM active_media WHERE id = 1"
            ).fetchone()
            media = None
            if mrow and (DATA_DIR / mrow["filename"]).is_file():
                media = {
                    "url": f"/api/media?v={mrow['updated_at']}",
                    "kind": mrow["kind"],
                    "name": mrow["name"],
                    "mimeType": mrow["mime_type"],
                    "size": mrow["size"],
                    "updatedAt": mrow["updated_at"],
                }
            return {"backend": "sqlite", "settings": settings, "media": media}
        finally:
            conn.close()


def update_settings(partial: dict) -> dict:
    now_ms = int(time.time() * 1000)
    if isinstance(partial.get("settings"), dict):
        partial = partial["settings"]
    with db_lock:
        conn = get_conn()
        try:
            row = conn.execute("SELECT settings_json FROM app_state WHERE id = 1").fetchone()
            settings = dict(DEFAULT_SETTINGS)
            if row and row["settings_json"]:
                try:
                    parsed = json.loads(row["settings_json"])
                    if isinstance(parsed, dict):
                        settings.update(parsed)
                except json.JSONDecodeError:
                    pass

            for key in DEFAULT_SETTINGS:
                if key in partial:
                    settings[key] = partial[key]

            conn.execute(
                """
                INSERT INTO app_state (id, settings_json, updated_at)
                VALUES (1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at
                """,
                (json.dumps(settings), now_ms),
            )
            conn.commit()
        finally:
            conn.close()

    broadcast_event({"type": "settings"})
    return read_state()


def broadcast_event(payload: dict) -> None:
    encoded = f"data: {json.dumps(payload)}\n\n"
    with sse_lock:
        dead: list[queue.Queue[str]] = []
        for q in sse_clients:
            try:
                q.put_nowait(encoded)
            except queue.Full:
                dead.append(q)
        for q in dead:
            sse_clients.discard(q)


class ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class MockupHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/state":
            self.send_json(200, read_state())
            return

        if path == "/api/events":
            self.handle_sse()
            return

        if path == "/api/media":
            self.handle_media_read(head_only=False)
            return

        if path in ("/video", "/video/"):
            self.handle_static("/video/index.html", head_only=False)
            return

        self.handle_static(path, head_only=False)

    def do_HEAD(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/media":
            self.handle_media_read(head_only=True)
            return

        if path in ("/video", "/video/"):
            self.handle_static("/video/index.html", head_only=True)
            return

        self.handle_static(path, head_only=True)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/state":
            self.send_json(404, {"error": "Not found"})
            return

        content_length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(content_length) if content_length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("Expected object")
        except (ValueError, UnicodeDecodeError):
            self.send_json(400, {"error": "Invalid JSON body"})
            return

        self.send_json(200, update_settings(payload))

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/media":
            self.send_json(404, {"error": "Not found"})
            return

        content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if not (content_type.startswith("image/") or content_type.startswith("video/")):
            self.send_json(400, {"error": "Only image/* and video/* uploads are allowed"})
            return

        content_length = int(self.headers.get("Content-Length", "0") or "0")
        if content_length <= 0:
            self.send_json(400, {"error": "Empty upload body"})
            return

        raw_name = self.headers.get("X-File-Name") or ""
        name = Path(unquote(raw_name)).name if raw_name else ("video" if content_type.startswith("video/") else "image")
        kind = "video" if content_type.startswith("video/") else "image"

        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp_path = DATA_DIR / f"{MEDIA_FILENAME}.{threading.get_ident()}.{time.time_ns()}.tmp"
        remaining = content_length
        written = 0
        try:
            with open(tmp_path, "wb") as out:
                while remaining > 0:
                    chunk = self.rfile.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    out.write(chunk)
                    remaining -= len(chunk)
                    written += len(chunk)
            if written == 0:
                tmp_path.unlink(missing_ok=True)
                self.send_json(400, {"error": "Empty upload body"})
                return
            os.replace(tmp_path, MEDIA_PATH)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            self.send_json(500, {"error": "Failed to store media file"})
            return

        now_ms = int(time.time() * 1000)
        with db_lock:
            conn = get_conn()
            try:
                conn.execute(
                    """
                    INSERT INTO active_media (id, kind, name, mime_type, filename, size, updated_at)
                    VALUES (1, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        kind = excluded.kind,
                        name = excluded.name,
                        mime_type = excluded.mime_type,
                        filename = excluded.filename,
                        size = excluded.size,
                        updated_at = excluded.updated_at
                    """,
                    (kind, name, content_type, MEDIA_FILENAME, written, now_ms),
                )
                conn.commit()
            finally:
                conn.close()

        broadcast_event({"type": "media-updated"})
        self.send_json(
            200,
            {
                "media": {
                    "url": f"/api/media?v={now_ms}",
                    "kind": kind,
                    "name": name,
                    "mimeType": content_type,
                    "size": written,
                    "updatedAt": now_ms,
                }
            },
        )

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/media":
            self.send_json(404, {"error": "Not found"})
            return

        with db_lock:
            conn = get_conn()
            try:
                conn.execute("DELETE FROM active_media WHERE id = 1")
                conn.commit()
            finally:
                conn.close()
        MEDIA_PATH.unlink(missing_ok=True)
        broadcast_event({"type": "media-cleared"})
        self.send_json(200, {"ok": True})

    def handle_media_read(self, head_only: bool) -> None:
        with db_lock:
            conn = get_conn()
            try:
                mrow = conn.execute(
                    "SELECT mime_type, filename, size FROM active_media WHERE id = 1"
                ).fetchone()
            finally:
                conn.close()

        if not mrow:
            self.send_json(404, {"error": "No media stored"})
            return

        file_path = DATA_DIR / mrow["filename"]
        if not file_path.is_file():
            self.send_json(404, {"error": "Media file missing"})
            return

        total_size = file_path.stat().st_size
        mime_type = mrow["mime_type"] or "application/octet-stream"
        range_header = self.headers.get("Range")

        start = 0
        end = max(total_size - 1, 0)
        status = 200

        if range_header and total_size > 0:
            m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if m:
                start_str, end_str = m.groups()
                if start_str == "" and end_str != "":
                    suffix = int(end_str)
                    start = max(total_size - suffix, 0)
                    end = total_size - 1
                else:
                    if start_str != "":
                        start = int(start_str)
                    if end_str != "":
                        end = min(int(end_str), total_size - 1)
                if start > end or start >= total_size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{total_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = 206

        length = 0 if total_size == 0 else (end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", mime_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()

        if head_only or length == 0:
            return

        try:
            with open(file_path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def handle_sse(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        q: queue.Queue[str] = queue.Queue(maxsize=32)
        with sse_lock:
            sse_clients.add(q)

        try:
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                try:
                    msg = q.get(timeout=15)
                    self.wfile.write(msg.encode("utf-8"))
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with sse_lock:
                sse_clients.discard(q)

    def handle_static(self, raw_path: str, head_only: bool) -> None:
        rel = unquote(raw_path).lstrip("/")
        if rel == "":
            target = BASE_DIR / "index.html"
        elif rel == "video/":
            target = BASE_DIR / "video" / "index.html"
        else:
            target = (BASE_DIR / rel).resolve()
            if BASE_DIR not in target.parents and target != BASE_DIR:
                self.send_json(404, {"error": "Not found"})
                return
            rel_parts = target.relative_to(BASE_DIR).parts
            if not rel_parts or rel_parts[0] in ("data", "__pycache__", "api") or target.name == "server.py" or rel_parts[0].startswith("."):
                self.send_json(404, {"error": "Not found"})
                return
            if target.is_dir():
                target = target / "index.html"

        if not target.is_file():
            self.send_json(404, {"error": "Not found"})
            return

        content_type, _ = mimetypes.guess_type(str(target))
        if not content_type:
            content_type = "application/octet-stream"
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if not head_only:
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass


def main() -> None:
    init_storage()
    port = int(os.environ.get("PORT", "8765"))
    host = os.environ.get("HOST", "127.0.0.1")
    server = ThreadingHTTPServer((host, port), MockupHandler)
    print(f"Persistent mockup server running at http://{host}:{port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
