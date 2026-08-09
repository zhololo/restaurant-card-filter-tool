#!/usr/bin/env python3

from __future__ import annotations

import json
import os
import re
import tempfile
import unicodedata
import uuid
import webbrowser
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse


TOOL_DIRECTORY = Path(__file__).resolve().parent.parent
DIST_DIRECTORY = TOOL_DIRECTORY / "dist"
DATA_DIRECTORY = TOOL_DIRECTORY / "data"
ROSTER_FILE = DATA_DIRECTORY / "fixed-roster.json"
ROSTER_API_PATH = "/api/roster"
MAX_ROSTER_BYTES = 1024 * 1024
HOST = "127.0.0.1"
PORT = 43127


def normalize_card_number(value: object) -> str:
    normalized = unicodedata.normalize("NFKC", str(value))
    return "".join(character for character in normalized if not character.isspace()).upper()


def normalize_name(value: object) -> str:
    normalized = unicodedata.normalize("NFKC", str(value)).strip()
    return re.sub(r"\s+", " ", normalized)


def validate_roster(value: object) -> list[dict[str, str]]:
    if not isinstance(value, list):
        raise ValueError("Roster must be a JSON array.")

    unique_cards: set[str] = set()
    validated: list[dict[str, str]] = []

    for item in value:
        if not isinstance(item, dict):
            raise ValueError("Each roster item must be an object.")

        card_number = normalize_card_number(item.get("cardNumber", ""))
        name = normalize_name(item.get("name", ""))
        unit = normalize_name(item.get("unit", ""))
        if not card_number or not name or not unit:
            raise ValueError("Card number, name, and unit are required.")
        if card_number in unique_cards:
            raise ValueError(f"Duplicate card number: {card_number}")

        unique_cards.add(card_number)
        person_id = item.get("id")
        updated_at = item.get("updatedAt")
        validated.append(
            {
                "id": person_id if isinstance(person_id, str) and person_id else str(uuid.uuid4()),
                "cardNumber": card_number,
                "name": name,
                "unit": unit,
                "updatedAt": (
                    updated_at
                    if isinstance(updated_at, str) and updated_at
                    else datetime.now(timezone.utc).isoformat()
                ),
            }
        )

    return validated


def ensure_roster_file() -> None:
    DATA_DIRECTORY.mkdir(parents=True, exist_ok=True)
    if not ROSTER_FILE.exists():
        ROSTER_FILE.write_text("[]\n", encoding="utf-8")


def save_roster(roster: list[dict[str, str]]) -> None:
    payload = json.dumps(roster, ensure_ascii=False, indent=2) + "\n"
    temporary_path: Path | None = None

    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            dir=DATA_DIRECTORY,
            prefix="fixed-roster.",
            suffix=".tmp",
            delete=False,
        ) as temporary_file:
            temporary_file.write(payload)
            temporary_file.flush()
            os.fsync(temporary_file.fileno())
            temporary_path = Path(temporary_file.name)

        os.replace(temporary_path, ROSTER_FILE)
        temporary_path = None
    finally:
        if temporary_path and temporary_path.exists():
            temporary_path.unlink()


class ToolRequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: object, **kwargs: object) -> None:
        super().__init__(*args, directory=str(DIST_DIRECTORY), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def send_json(self, status: HTTPStatus, value: object) -> None:
        content = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def do_GET(self) -> None:
        if urlparse(self.path).path != ROSTER_API_PATH:
            super().do_GET()
            return

        try:
            ensure_roster_file()
            roster = validate_roster(json.loads(ROSTER_FILE.read_text(encoding="utf-8")))
            self.send_json(HTTPStatus.OK, roster)
        except (OSError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(error)})

    def do_HEAD(self) -> None:
        if urlparse(self.path).path == ROSTER_API_PATH:
            self.do_GET()
            return
        super().do_HEAD()

    def do_PUT(self) -> None:
        if urlparse(self.path).path != ROSTER_API_PATH:
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Not Found"})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length"})
            return

        if content_length <= 0 or content_length > MAX_ROSTER_BYTES:
            self.send_json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                {"error": "Roster file must be between 1 byte and 1 MB."},
            )
            return

        try:
            raw_content = self.rfile.read(content_length)
            roster = validate_roster(json.loads(raw_content.decode("utf-8")))
            ensure_roster_file()
            save_roster(roster)
            self.send_json(HTTPStatus.OK, {"ok": True, "count": len(roster)})
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(error)})
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(error)})

    def do_POST(self) -> None:
        self.send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Method Not Allowed"})

    def do_DELETE(self) -> None:
        self.send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Method Not Allowed"})


def main() -> None:
    if not (DIST_DIRECTORY / "index.html").is_file():
        raise SystemExit("Build output is missing. Run pnpm build first.")

    ensure_roster_file()
    try:
        server = ThreadingHTTPServer((HOST, PORT), ToolRequestHandler)
    except OSError as error:
        raise SystemExit(f"Port {PORT} is unavailable: {error}") from error

    tool_url = f"http://{HOST}:{PORT}/"
    print(f"北区餐厅固定名单筛选已启动：{tool_url}")
    print("关闭本窗口即可停止工具。")
    webbrowser.open(tool_url)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n工具已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
