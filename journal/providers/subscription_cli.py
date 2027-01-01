"""Subscription LLM providers backed by locally logged-in official CLIs (Codex, Claude Code, Antigravity).

Security & isolation principles:
- Runs each call in a fresh empty temporary working directory with a minimal environment.
- Never forwards API keys (OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY) from this app's environment,
  so each CLI uses its own local login (note: this app does not inspect CLI credential stores).
- Passes prompts via stdin so private journal contents never appear in process argv/cmdline.
- Disables shell/file/web/MCP tools for Claude Code & Codex and runs Antigravity in `--sandbox` headless mode
  without auto-approval flags, because journal wall-bouncing is pure text generation.
- Starts each subprocess in its own process group and terminates/kills the whole group on timeout, cancellation, or error.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import shutil
import signal
import tempfile
from collections.abc import AsyncIterator
from pathlib import Path

from .base import ChatRequest, ModelInfo, ProviderError

CLI_TIMEOUT_SECONDS = 300
MODELS_TIMEOUT_SECONDS = 25
MAX_STDERR_BYTES = 65_536
MAX_MODELS_BYTES = 262_144
MAX_MODELS_COUNT = 200
STREAM_LINE_LIMIT = 4 * 1024 * 1024
SAFE_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$")

CODEX_DISABLED_FEATURES = (
    "shell_tool",
    "unified_exec",
    "plugins",
    "apps",
    "hooks",
    "browser_use",
    "computer_use",
    "view_image",
)

LIMIT_WORDS = (
    "usage limit",
    "rate limit",
    "rate_limit",
    "hit your limit",
    "limit reached",
    "quota",
    "too many requests",
    "resource_exhausted",
    "resource exhausted",
)

LOGIN_WORDS = (
    "not logged in",
    "not signed in",
    "please log in",
    "please sign in",
    "login required",
    "sign in required",
    "authentication required",
    "unauthenticated",
    "unauthorized",
    "invalid credentials",
    "run `claude auth login`",
    "run `codex login`",
    "run `agy login`",
)


async def _drain_stream(stream: asyncio.StreamReader, limit: int = MAX_STDERR_BYTES) -> str:
    """Drain a stream concurrently with a bounded buffer so child processes never deadlock on a full pipe."""
    buf = bytearray()
    while True:
        chunk = await stream.read(4096)
        if not chunk:
            break
        if len(buf) < limit:
            buf.extend(chunk[: limit - len(buf)])
    return buf.decode("utf-8", errors="replace")


async def _write_stdin(stdin: asyncio.StreamWriter, payload: bytes) -> None:
    """Write payload to subprocess stdin concurrently without failing if the child exits early."""
    try:
        stdin.write(payload)
        await stdin.drain()
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass
    finally:
        with contextlib.suppress(BrokenPipeError, ConnectionResetError, OSError):
            stdin.close()


def _abs_exe(path: str) -> str:
    return os.path.abspath(path)


def find_cli(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return _abs_exe(found)
    local = Path.home() / ".local" / "bin" / name
    return _abs_exe(str(local)) if local.is_file() and os.access(local, os.X_OK) else None


def minimal_cli_env(executable: str) -> dict[str, str]:
    """Minimal environment without API keys so the CLI uses its own local login."""
    home = os.environ.get("HOME", str(Path.home()))
    node = shutil.which("node")
    dirs = [
        str(Path(executable).parent),
        *([str(Path(_abs_exe(node)).parent)] if node else []),
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
    ]
    env = {
        "HOME": home,
        "PATH": ":".join(dict.fromkeys(dirs)),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    }
    for key in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "TMPDIR"):
        if os.environ.get(key):
            env[key] = os.environ[key]
    return env


def validate_model_id(model: str) -> str:
    cleaned = (model or "").strip()
    if not cleaned or cleaned == "default":
        return ""
    if not SAFE_MODEL_RE.fullmatch(cleaned):
        raise ProviderError("bad_request", "無効なモデル名です")
    return cleaned


def format_transcript(system: str | None, messages: list[dict[str, str]]) -> str:
    parts: list[str] = []
    if system and system.strip():
        parts.append(f"<instructions>\n{system.strip()}\n</instructions>")
    convo_lines: list[str] = []
    for msg in messages:
        role = "ユーザー" if msg.get("role") == "user" else "アシスタント"
        content = (msg.get("content") or "").strip()
        if content:
            convo_lines.append(f"## {role}\n{content}")
    if convo_lines:
        parts.append("\n\n".join(convo_lines))
    return "\n\n".join(parts) + "\n"


def classify_cli_error(text: str, login_hint: str) -> ProviderError:
    lowered = text.lower()
    if any(word in lowered for word in LIMIT_WORDS):
        return ProviderError("rate_limit", "サブスクリプションの利用上限に達しました。時間をおいて再試行してください。")
    if any(word in lowered for word in LOGIN_WORDS):
        return ProviderError("auth", f"CLI にログインしていません。サーバーの端末で `{login_hint}` を実行してください。")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    snippet = lines[-1][:240] if lines else "CLI の実行に失敗しました"
    return ProviderError("cli_error", snippet)


def _signal_process_group(proc: asyncio.subprocess.Process, sig: int) -> None:
    """Signal the entire process group created via start_new_session=True, falling back to the direct process."""
    if os.name == "posix":
        with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
            os.killpg(proc.pid, sig)
            return
    with contextlib.suppress(ProcessLookupError, OSError):
        if sig == signal.SIGKILL:
            proc.kill()
        else:
            proc.terminate()


async def _terminate_process(proc: asyncio.subprocess.Process) -> None:
    """Terminate and reap the subprocess and any surviving descendants in its process group."""
    if proc.returncode is None:
        _signal_process_group(proc, signal.SIGTERM)
        try:
            await asyncio.wait_for(proc.wait(), timeout=3.0)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            _signal_process_group(proc, signal.SIGKILL)
            with contextlib.suppress(Exception, asyncio.CancelledError):
                await asyncio.wait_for(proc.wait(), timeout=3.0)
    # Ensure no surviving descendants remain in the dedicated process group.
    _signal_process_group(proc, signal.SIGKILL)


async def _cancel_task(task: asyncio.Task[object] | None) -> None:
    if task is None or task.done():
        return
    task.cancel()
    with contextlib.suppress(BaseException):
        await task


async def _read_line_with_deadline(
    stdout: asyncio.StreamReader,
    deadline: float,
    timeout_msg: str,
    oversize_msg: str,
) -> bytes:
    remaining = deadline - asyncio.get_running_loop().time()
    if remaining <= 0:
        raise ProviderError("timeout", timeout_msg)
    try:
        return await asyncio.wait_for(stdout.readline(), timeout=remaining)
    except ValueError as exc:
        raise ProviderError("cli_error", oversize_msg) from exc


class ClaudeCliProvider:
    id = "claude_cli"
    label = "Claude Code（サブスク）"
    kind = "subscription"

    def __init__(self, executable: str | None = None) -> None:
        self._explicit = _abs_exe(executable) if executable else None

    def _exe(self) -> str:
        exe = self._explicit or find_cli("claude")
        if not exe:
            raise ProviderError("cli_not_found", "`claude` CLI が見つかりません。")
        return exe

    async def list_models(self) -> list[ModelInfo]:
        self._exe()
        return [
            ModelInfo(id="default", name="Claude Code 既定"),
            ModelInfo(id="sonnet", name="Claude Sonnet"),
            ModelInfo(id="opus", name="Claude Opus"),
            ModelInfo(id="haiku", name="Claude Haiku"),
        ]

    async def stream(self, request: ChatRequest) -> AsyncIterator[str]:
        exe = self._exe()
        model = validate_model_id(request.model)
        prompt = format_transcript(request.system, request.messages)
        argv = [
            exe,
            "-p",
            "--restricted",
            "--tools",
            "",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
        ]
        if model:
            argv += ["--model", model]

        with tempfile.TemporaryDirectory(prefix="journal-claude-") as tmp:
            try:
                proc = await asyncio.create_subprocess_exec(
                    *argv,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    cwd=tmp,
                    env=minimal_cli_env(exe),
                    limit=STREAM_LINE_LIMIT,
                    start_new_session=True,
                )
            except FileNotFoundError as exc:
                raise ProviderError("cli_not_found", "`claude` CLI が見つかりません。") from exc

            stdin_task: asyncio.Task[None] | None = None
            stderr_task: asyncio.Task[str] | None = None
            try:
                assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
                deadline = asyncio.get_running_loop().time() + CLI_TIMEOUT_SECONDS
                stdin_task = asyncio.create_task(_write_stdin(proc.stdin, prompt.encode("utf-8")))
                stderr_task = asyncio.create_task(_drain_stream(proc.stderr))

                emitted = False
                saw_result = False
                has_error = False
                final_result_text = ""
                error_text = ""

                while True:
                    raw_line = await _read_line_with_deadline(
                        proc.stdout,
                        deadline,
                        "Claude Code の応答がタイムアウトしました。",
                        "Claude Code の出力行が上限を超えました。",
                    )
                    if not raw_line:
                        break
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(event, dict):
                        continue

                    etype = event.get("type")
                    if etype == "stream_event":
                        inner = event.get("event")
                        if isinstance(inner, dict) and inner.get("type") == "content_block_delta":
                            delta = inner.get("delta")
                            if isinstance(delta, dict) and delta.get("type") == "text_delta":
                                text = delta.get("text")
                                if isinstance(text, str) and text:
                                    emitted = True
                                    yield text
                    elif etype == "assistant" and not emitted:
                        msg = event.get("message")
                        if isinstance(msg, dict) and isinstance(msg.get("content"), list):
                            chunks = [
                                c.get("text", "")
                                for c in msg["content"]
                                if isinstance(c, dict) and c.get("type") == "text" and isinstance(c.get("text"), str)
                            ]
                            joined = "".join(chunks)
                            if joined:
                                emitted = True
                                yield joined
                    elif etype == "result":
                        saw_result = True
                        if event.get("is_error"):
                            has_error = True
                            error_text = str(event.get("result") or event.get("error") or "")
                        elif isinstance(event.get("result"), str):
                            final_result_text = event["result"]

                remaining = max(0.1, deadline - asyncio.get_running_loop().time())
                await asyncio.wait_for(stdin_task, timeout=min(5.0, remaining))
                await asyncio.wait_for(proc.wait(), timeout=min(5.0, remaining))
                stderr_text = await asyncio.wait_for(stderr_task, timeout=min(5.0, remaining))

                if has_error:
                    raise classify_cli_error((error_text + "\n" + stderr_text).strip(), "claude auth login")
                if proc.returncode != 0:
                    raise classify_cli_error(stderr_text, "claude auth login")
                if not saw_result:
                    raise ProviderError("cli_error", "Claude Code の応答が完了せずに終了しました。")
                if not emitted and final_result_text:
                    emitted = True
                    yield final_result_text
                if not emitted:
                    raise ProviderError("cli_error", "Claude Code から応答が得られませんでした。")
            except asyncio.TimeoutError as exc:
                raise ProviderError("timeout", "Claude Code の応答がタイムアウトしました。") from exc
            finally:
                await _terminate_process(proc)
                await _cancel_task(stdin_task)
                await _cancel_task(stderr_task)


class CodexCliProvider:
    id = "codex_cli"
    label = "Codex（ChatGPT サブスク）"
    kind = "subscription"

    def __init__(self, executable: str | None = None) -> None:
        self._explicit = _abs_exe(executable) if executable else None

    def _exe(self) -> str:
        exe = self._explicit or find_cli("codex")
        if not exe:
            raise ProviderError("cli_not_found", "`codex` CLI が見つかりません。")
        return exe

    async def list_models(self) -> list[ModelInfo]:
        self._exe()
        return [
            ModelInfo(id="default", name="Codex 既定"),
            ModelInfo(id="gpt-5.4", name="GPT-5.4"),
            ModelInfo(id="gpt-5.3-codex", name="GPT-5.3 Codex"),
        ]

    async def stream(self, request: ChatRequest) -> AsyncIterator[str]:
        exe = self._exe()
        model = validate_model_id(request.model)
        prompt = format_transcript(request.system, request.messages)

        with tempfile.TemporaryDirectory(prefix="journal-codex-") as tmp:
            output_path = Path(tmp) / "last.txt"
            argv = [
                exe,
                "exec",
                "--skip-git-repo-check",
                "--ephemeral",
                "--ignore-user-config",
                "--ignore-rules",
                "--sandbox",
                "read-only",
                "-c",
                'web_search="disabled"',
                "--color",
                "never",
                "--json",
                "-o",
                str(output_path),
            ]
            for feat in CODEX_DISABLED_FEATURES:
                argv += ["--disable", feat]
            if model:
                argv += ["-m", model]
            argv.append("-")

            try:
                proc = await asyncio.create_subprocess_exec(
                    *argv,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    cwd=tmp,
                    env=minimal_cli_env(exe),
                    limit=STREAM_LINE_LIMIT,
                    start_new_session=True,
                )
            except FileNotFoundError as exc:
                raise ProviderError("cli_not_found", "`codex` CLI が見つかりません。") from exc

            stdin_task: asyncio.Task[None] | None = None
            stderr_task: asyncio.Task[str] | None = None
            try:
                assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
                deadline = asyncio.get_running_loop().time() + CLI_TIMEOUT_SECONDS
                stdin_task = asyncio.create_task(_write_stdin(proc.stdin, prompt.encode("utf-8")))
                stderr_task = asyncio.create_task(_drain_stream(proc.stderr))

                emitted = False
                saw_completed = False
                has_error = False
                failure_text = ""

                while True:
                    raw_line = await _read_line_with_deadline(
                        proc.stdout,
                        deadline,
                        "Codex の応答がタイムアウトしました。",
                        "Codex の出力行が上限を超えました。",
                    )
                    if not raw_line:
                        break
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(event, dict):
                        continue
                    etype = event.get("type")
                    if etype in ("turn.failed", "error"):
                        has_error = True
                        failure_text = json.dumps(event, ensure_ascii=False)
                    elif etype == "turn.completed":
                        saw_completed = True
                    elif etype == "item.completed":
                        item = event.get("item")
                        if isinstance(item, dict) and item.get("type") == "agent_message":
                            text = item.get("text")
                            if isinstance(text, str) and text:
                                yield ("\n\n" if emitted else "") + text
                                emitted = True

                remaining = max(0.1, deadline - asyncio.get_running_loop().time())
                await asyncio.wait_for(stdin_task, timeout=min(5.0, remaining))
                await asyncio.wait_for(proc.wait(), timeout=min(5.0, remaining))
                stderr_text = await asyncio.wait_for(stderr_task, timeout=min(5.0, remaining))

                if has_error or proc.returncode != 0:
                    raise classify_cli_error((failure_text + "\n" + stderr_text).strip(), "codex login")
                if not saw_completed:
                    raise ProviderError("cli_error", "Codex の応答が完了せずに終了しました。")

                if not emitted and output_path.is_file():
                    file_text = output_path.read_text(encoding="utf-8", errors="replace").strip()
                    if file_text:
                        emitted = True
                        yield file_text
                if not emitted:
                    raise ProviderError("cli_error", "Codex から応答が得られませんでした。")
            except asyncio.TimeoutError as exc:
                raise ProviderError("timeout", "Codex の応答がタイムアウトしました。") from exc
            finally:
                await _terminate_process(proc)
                await _cancel_task(stdin_task)
                await _cancel_task(stderr_task)


class AgyCliProvider:
    id = "agy_cli"
    label = "Antigravity（agy サブスク）"
    kind = "subscription"

    def __init__(self, executable: str | None = None) -> None:
        self._explicit = _abs_exe(executable) if executable else None

    def _exe(self) -> str:
        exe = self._explicit or find_cli("agy")
        if not exe:
            raise ProviderError("cli_not_found", "`agy` CLI が見つかりません。")
        return exe

    async def list_models(self) -> list[ModelInfo]:
        exe = self._exe()
        with tempfile.TemporaryDirectory(prefix="journal-agy-models-") as tmp:
            try:
                proc = await asyncio.create_subprocess_exec(
                    exe,
                    "models",
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    cwd=tmp,
                    env=minimal_cli_env(exe),
                    start_new_session=True,
                )
            except FileNotFoundError as exc:
                raise ProviderError("cli_not_found", "`agy` CLI が見つかりません。") from exc

            out_task: asyncio.Task[str] | None = None
            err_task: asyncio.Task[str] | None = None
            try:
                assert proc.stdout is not None and proc.stderr is not None
                out_task = asyncio.create_task(_drain_stream(proc.stdout, limit=MAX_MODELS_BYTES))
                err_task = asyncio.create_task(_drain_stream(proc.stderr, limit=MAX_STDERR_BYTES))
                out_text, err_text, _ = await asyncio.wait_for(
                    asyncio.gather(out_task, err_task, proc.wait()),
                    timeout=MODELS_TIMEOUT_SECONDS,
                )
            except asyncio.TimeoutError:
                return [ModelInfo(id="default", name="Antigravity 既定")]
            finally:
                await _terminate_process(proc)
                await _cancel_task(out_task)
                await _cancel_task(err_task)

            if proc.returncode != 0:
                raise classify_cli_error(err_text or out_text, "agy login")
            models: list[ModelInfo] = [ModelInfo(id="default", name="Antigravity 既定")]
            seen = {"default"}
            for raw in out_text.splitlines():
                if len(models) >= MAX_MODELS_COUNT:
                    break
                if "\t" not in raw:
                    continue
                mid, mname = (p.strip() for p in raw.split("\t", 1))
                if not mid or mid in seen or not SAFE_MODEL_RE.fullmatch(mid):
                    continue
                seen.add(mid)
                models.append(ModelInfo(id=mid, name=(mname or mid)[:120]))
            return models

    async def stream(self, request: ChatRequest) -> AsyncIterator[str]:
        exe = self._exe()
        model = validate_model_id(request.model)
        prompt = format_transcript(request.system, request.messages)
        argv = [
            exe,
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
            "--sandbox",
            "--print-timeout",
            f"{CLI_TIMEOUT_SECONDS}s",
        ]
        if model:
            argv += ["--model", model]

        input_line = json.dumps({"event": "user", "message": {"content": prompt}}, ensure_ascii=False) + "\n"

        with tempfile.TemporaryDirectory(prefix="journal-agy-") as tmp:
            try:
                proc = await asyncio.create_subprocess_exec(
                    *argv,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    cwd=tmp,
                    env=minimal_cli_env(exe),
                    limit=STREAM_LINE_LIMIT,
                    start_new_session=True,
                )
            except FileNotFoundError as exc:
                raise ProviderError("cli_not_found", "`agy` CLI が見つかりません。") from exc

            stdin_task: asyncio.Task[None] | None = None
            stderr_task: asyncio.Task[str] | None = None
            try:
                assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
                deadline = asyncio.get_running_loop().time() + CLI_TIMEOUT_SECONDS
                stdin_task = asyncio.create_task(_write_stdin(proc.stdin, input_line.encode("utf-8")))
                stderr_task = asyncio.create_task(_drain_stream(proc.stderr))

                emitted = False
                saw_result = False
                has_error = False
                final_response = ""
                error_text = ""

                while True:
                    raw_line = await _read_line_with_deadline(
                        proc.stdout,
                        deadline,
                        "Antigravity の応答がタイムアウトしました。",
                        "Antigravity の出力行が上限を超えました。",
                    )
                    if not raw_line:
                        break
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(event, dict):
                        continue

                    etype = event.get("event")
                    if etype == "step_update":
                        update = event.get("step_update")
                        if isinstance(update, dict) and update.get("step_type") == "agent_response":
                            delta = update.get("text_delta")
                            if isinstance(delta, str) and delta:
                                emitted = True
                                yield delta
                    elif etype == "result":
                        saw_result = True
                        result = event.get("result")
                        if isinstance(result, dict):
                            status = str(result.get("status") or "").upper()
                            if status != "SUCCESS":
                                has_error = True
                                error_text = str(result.get("error") or status or "")
                            elif isinstance(result.get("response"), str):
                                final_response = result["response"]
                        else:
                            has_error = True

                remaining = max(0.1, deadline - asyncio.get_running_loop().time())
                await asyncio.wait_for(stdin_task, timeout=min(5.0, remaining))
                await asyncio.wait_for(proc.wait(), timeout=min(5.0, remaining))
                stderr_text = await asyncio.wait_for(stderr_task, timeout=min(5.0, remaining))

                if has_error:
                    raise classify_cli_error((error_text + "\n" + stderr_text).strip(), "agy login")
                if proc.returncode != 0:
                    raise classify_cli_error(stderr_text, "agy login")
                if not saw_result:
                    raise ProviderError("cli_error", "Antigravity の応答が完了せずに終了しました。")
                if not emitted and final_response:
                    emitted = True
                    yield final_response
                if not emitted:
                    raise ProviderError("cli_error", "Antigravity から応答が得られませんでした。")
            except asyncio.TimeoutError as exc:
                raise ProviderError("timeout", "Antigravity の応答がタイムアウトしました。") from exc
            finally:
                await _terminate_process(proc)
                await _cancel_task(stdin_task)
                await _cancel_task(stderr_task)
