#!/usr/bin/env python3
"""Antigravity CLI Stop hook: automatically sets a concise Korean conversation title.

When `agy` finishes a turn, this hook immediately returns `{}` and spawns a
detached background worker. If the conversation's `annotations.title` has no
Hangul characters (or is empty for a non-trivial prompt) and has not already been
processed by this hook, the worker generates a concise Korean title using
`agy -p` (Gemini Helium Low), deletes the temporary helper conversation, and
updates `annotations.title` via `ConversationService/UpdateConversation`.
Generation is attempted at most MAX_ATTEMPTS times per conversation.
"""

import glob
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

CACHE_DIR = os.path.expanduser("~/.gemini/antigravity-cli/cache/ko-title")
DAEMON_DIR = os.path.expanduser("~/.gemini/antigravity-cli/daemon")
AGY_BIN = os.path.expanduser("~/.local/bin/agy")
HANGUL_RE = re.compile(r"[\uac00-\ud7a3]")
VALID_CONV_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,128}$")
MAX_ATTEMPTS = 3


def has_hangul(text: str) -> bool:
    return bool(text and HANGUL_RE.search(text))


def call_service(address: str, csrf_token: str, method: str, payload: dict, timeout: float = 5.0) -> dict:
    url = f"http://{address}/product.v1.ConversationService/{method}"
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrf_token,
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read().decode("utf-8", errors="replace")
        return json.loads(body) if body.strip() else {}


def is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def discover_server(conv_id: str) -> tuple:
    """Find (address, csrf_token) that serves `conv_id`, returning (None, None) on failure."""
    env_addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    env_csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    if env_addr and env_csrf:
        try:
            res = call_service(env_addr, env_csrf, "GetConversation", {"conversationId": conv_id})
            if res.get("id") == conv_id:
                return env_addr, env_csrf
        except Exception:
            pass

    daemon_files = sorted(
        glob.glob(os.path.join(DAEMON_DIR, "cli_*.json")),
        key=lambda p: os.path.getmtime(p),
        reverse=True,
    )
    for path in daemon_files:
        try:
            with open(path, "r", encoding="utf-8") as f:
                info = json.load(f)
            pid = int(info.get("pid", 0))
            port = int(info.get("httpPort", 0))
            csrf = str(info.get("csrfToken", ""))
            if not port or not csrf or not is_pid_alive(pid):
                continue
            addr = f"127.0.0.1:{port}"
            res = call_service(addr, csrf, "GetConversation", {"conversationId": conv_id})
            if res.get("id") == conv_id:
                return addr, csrf
        except Exception:
            continue
    return None, None


def clean_title(raw: str) -> str:
    """Normalize LLM output to a clean single-line title."""
    for line in raw.splitlines():
        s = line.strip()
        if not s:
            continue
        # Strip wrapping quotes or markdown formatting
        s = re.sub(r'^[`"\'“”‘’#*\-\s]+|[`"\'“”‘’.]+$', "", s).strip()
        s = re.sub(r"\s+", " ", s)
        if s:
            return s[:60]
    return ""


def generate_korean_title(address: str, csrf: str, cur_title: str, source_text: str) -> str:
    """Call agy -p (Gemini Helium Low) to produce a concise Korean title and delete the temp chat."""
    snippet = re.sub(r"\s+", " ", source_text).strip()[:300]
    prompt_parts = [
        "다음 대화 정보를 바탕으로 한국어 위주의 간결한 대화 제목을 한 줄로만 만들어줘.",
        "규칙: 반드시 한국어를 중심으로 작성하고, 설명·따옴표·마침표·마크다운 없이 제목 텍스트만 출력해(25자 이내 권장, 필요한 고유명사·기술용어만 영어 유지).",
    ]
    if cur_title:
        prompt_parts.append(f"기존 영어 제목: {cur_title}")
    if snippet:
        prompt_parts.append(f"사용자 첫 요청: {snippet}")
    prompt = "\n".join(prompt_parts)

    agy_exe = AGY_BIN if os.path.exists(AGY_BIN) else "agy"
    env = os.environ.copy()
    env["AGY_KO_TITLE_RUNNING"] = "1"

    temp_conv_id = ""
    try:
        proc = subprocess.run(
            [
                agy_exe,
                "--model", "gemini-helium-low",
                "--effort", "low",
                "--output-format", "json",
                "--disable-slash-commands",
                f"-p={prompt}",
            ],
            cwd="/tmp",
            env=env,
            capture_output=True,
            text=True,
            timeout=25,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return ""
        data = json.loads(proc.stdout)
        temp_conv_id = str(data.get("conversation_id", ""))
        raw_resp = str(data.get("response", ""))
        return clean_title(raw_resp)
    except Exception:
        return ""
    finally:
        if temp_conv_id and VALID_CONV_ID_RE.match(temp_conv_id):
            try:
                call_service(address, csrf, "DeleteConversation", {"conversationId": temp_conv_id})
            except Exception:
                pass


def write_marker(marker_path: str, title: str) -> None:
    os.makedirs(os.path.dirname(marker_path), exist_ok=True)
    with open(marker_path, "w", encoding="utf-8") as f:
        f.write(title + "\n")


def attempts_path(conv_id: str) -> str:
    return os.path.join(CACHE_DIR, f"{conv_id}.attempts")


def read_attempts(conv_id: str) -> int:
    try:
        with open(attempts_path(conv_id), "r", encoding="utf-8") as f:
            return int(f.read().strip())
    except (OSError, ValueError):
        return 0


def write_attempts(conv_id: str, count: int) -> None:
    with open(attempts_path(conv_id), "w", encoding="utf-8") as f:
        f.write(f"{count}\n")


def clear_attempts(conv_id: str) -> None:
    try:
        os.remove(attempts_path(conv_id))
    except OSError:
        pass


def run_worker(payload_path: str) -> None:
    try:
        with open(payload_path, "r", encoding="utf-8") as f:
            payload = json.load(f)
    except Exception:
        return
    finally:
        try:
            os.remove(payload_path)
        except OSError:
            pass

    conv_id = str(payload.get("conversationId", "")).strip()
    if not VALID_CONV_ID_RE.match(conv_id):
        return

    marker_path = os.path.join(CACHE_DIR, conv_id)
    lock_dir = os.path.join(CACHE_DIR, f"{conv_id}.lock")

    try:
        if os.path.exists(marker_path) or read_attempts(conv_id) >= MAX_ATTEMPTS:
            return

        # Let agy's built-in auto-titler finish writing on turn 1
        time.sleep(2.0)

        address, csrf = discover_server(conv_id)
        if not address or not csrf:
            return

        conv = call_service(address, csrf, "GetConversation", {"conversationId": conv_id})
        cur_title = str(conv.get("annotations", {}).get("title", "")).strip()
        summary = str(conv.get("state", {}).get("summary", "")).strip()

        # Retry once if auto-title hasn't arrived yet
        if not cur_title:
            time.sleep(3.0)
            conv = call_service(address, csrf, "GetConversation", {"conversationId": conv_id})
            cur_title = str(conv.get("annotations", {}).get("title", "")).strip()
            summary = str(conv.get("state", {}).get("summary", "")).strip()

        if cur_title and has_hangul(cur_title):
            write_marker(marker_path, cur_title)
            return

        last_input = str(payload.get("lastUserInput", "")).strip()
        source_text = summary or last_input

        # Skip trivial greetings when agy itself chose not to generate a title
        if not cur_title and len(source_text) < 8:
            return

        # Count before calling the model so timeouts and crashes are limited too
        write_attempts(conv_id, read_attempts(conv_id) + 1)
        new_title = generate_korean_title(address, csrf, cur_title, source_text)
        if not new_title or not has_hangul(new_title):
            return

        # Re-check in case user manually renamed while title was generating
        latest = call_service(address, csrf, "GetConversation", {"conversationId": conv_id})
        latest_title = str(latest.get("annotations", {}).get("title", "")).strip()
        if latest_title and has_hangul(latest_title):
            write_marker(marker_path, latest_title)
            return
        if cur_title and latest_title != cur_title:
            # User renamed it manually during generation; respect their edit
            write_marker(marker_path, latest_title)
            return

        call_service(
            address,
            csrf,
            "UpdateConversation",
            {"conversationId": conv_id, "annotations": {"title": new_title}},
        )
        write_marker(marker_path, new_title)
        clear_attempts(conv_id)
    except Exception:
        pass
    finally:
        try:
            os.rmdir(lock_dir)
        except OSError:
            pass


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--worker":
        run_worker(sys.argv[2])
        return

    if os.environ.get("AGY_KO_TITLE_RUNNING") == "1":
        print("{}")
        return

    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print("{}")
        return

    conv_id = str(payload.get("conversationId", "")).strip()
    if not VALID_CONV_ID_RE.match(conv_id):
        print("{}")
        return

    os.makedirs(CACHE_DIR, exist_ok=True)
    marker_path = os.path.join(CACHE_DIR, conv_id)
    if os.path.exists(marker_path) or read_attempts(conv_id) >= MAX_ATTEMPTS:
        print("{}")
        return

    lock_dir = os.path.join(CACHE_DIR, f"{conv_id}.lock")
    try:
        os.mkdir(lock_dir)
    except FileExistsError:
        # Stale lock cleanup (> 60s old)
        try:
            if time.time() - os.path.getmtime(lock_dir) > 60:
                os.rmdir(lock_dir)
                os.mkdir(lock_dir)
            else:
                print("{}")
                return
        except OSError:
            print("{}")
            return
    except OSError:
        print("{}")
        return

    try:
        fd, payload_path = tempfile.mkstemp(prefix=f"{conv_id}-", suffix=".json", dir=CACHE_DIR)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f)
        with open(os.devnull, "rb") as devnull_r, open(os.devnull, "wb") as devnull_w:
            subprocess.Popen(
                [sys.executable, os.path.abspath(__file__), "--worker", payload_path],
                stdin=devnull_r,
                stdout=devnull_w,
                stderr=devnull_w,
                start_new_session=True,
                close_fds=True,
            )
    except Exception:
        try:
            os.rmdir(lock_dir)
        except OSError:
            pass

    print("{}")


if __name__ == "__main__":
    main()
