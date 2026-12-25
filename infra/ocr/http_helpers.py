"""HTTP/ASGI-помощники для `nodus_ocr` (#1246, #1269, #1706):
- fail-closed авторизация `Authorization: Bearer <AUTH_TOKEN>` в constant-time на ASGI-уровне;
- ранняя отсечка по `Content-Length` (400/413) + потоковый счётчик байт ASGI `receive` для chunked;
- потоковый парсинг multipart прямо в один временный файл без 2× буферизации `SpooledTemporaryFile`;
- watcher `http.disconnect` и серверный таймаут для кооперативной отмены `cancel_event`;
- безопасное выполнение синхронного OCR/рендера в потоке (`run_in_thread_safely`);
- классификация ошибок входного формата (422) и системных сбоев (500).
"""

from __future__ import annotations

import asyncio
import hmac
import os
import struct
import tempfile
import threading
import time
import zlib
from typing import Callable, TypeVar

from fastapi import HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from PIL import UnidentifiedImageError
from python_multipart.multipart import MultipartParser, parse_options_header
from starlette.requests import ClientDisconnect

import tiling

T = TypeVar("T")

# Запас сверх лимита файла на multipart-границы и служебные поля формы (1 МБ).
MULTIPART_OVERHEAD_BYTES = 1_048_576
# Потолок суммарного размера текстовых полей multipart-формы (64 КБ).
MAX_FORM_FIELDS_BYTES = 65_536
"""Максимальный суммарный размер заголовков одной multipart-части (защита RAM от аномального потока)."""
MAX_MULTIPART_HEADERS_BYTES = 16_384

# Префикс всех временных файлов сервиса OCR (используется при создании и очистке осиротевших, #1773).
TEMP_FILE_PREFIX = "nodus-ocr-"

# Реестр активных временных файлов текущего процесса для гарантированной очистки
# перед экстренным `os._exit(1)` при фатальном сбое CUDA (#1667).
_active_temp_files_lock = threading.Lock()
_active_temp_files: set[str] = set()


class ClientDisconnectedError(Exception):
    """Сигнализирует о разрыве HTTP-соединения клиентом (`http.disconnect`) → ответ 499."""


class _RequestBodyTooLargeError(HTTPException):
    """Исключение потокового счётчика байт ASGI `receive` (HTTP 413)."""

    def __init__(self, max_bytes: int) -> None:
        super().__init__(
            status_code=413,
            detail=f"Размер запроса превышает лимит {max_bytes} байт",
        )
        self.max_bytes = max_bytes


def verify_auth_header(
    authorization: str | None,
    expected_token: str,
    allow_unauthenticated: bool = False,
) -> None:
    """Fail-closed проверка `Authorization: Bearer <AUTH_TOKEN>` в constant-time."""
    if not expected_token:
        if allow_unauthenticated:
            return
        raise HTTPException(
            status_code=503,
            detail="Сервис OCR не сконфигурирован: не задан AUTH_TOKEN",
        )
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Требуется Bearer-токен")
    provided = authorization[7:].strip()
    if not hmac.compare_digest(provided.encode("utf-8"), expected_token.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Неверный токен авторизации")


def verify_content_length_header(content_length: str | None, max_upload_bytes: int) -> None:
    """Отсекает некорректный (400) или заведомо слишком крупный (413) заголовок Content-Length."""
    if content_length is None:
        return
    stripped = content_length.strip()
    if not stripped:
        raise HTTPException(status_code=400, detail="Некорректный заголовок Content-Length")
    try:
        declared = int(stripped)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Некорректный заголовок Content-Length") from exc
    if declared < 0:
        raise HTTPException(status_code=400, detail="Отрицательный заголовок Content-Length")
    if declared > max_upload_bytes + MULTIPART_OVERHEAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Размер запроса ({declared} байт) превышает лимит {max_upload_bytes} байт",
        )


class ContentLengthLimitMiddleware:
    """ASGI-middleware fail-closed авторизации и контроля лимита тела ДО FastAPI (W17-10).

    Выполняет до чтения тела и до роутера FastAPI:
    1) проверку `Authorization: Bearer` для всех путей кроме `/health` (если передан `get_auth_config`);
    2) строгую валидацию `Content-Length` (400 при мусоре/отрицательном числе, 413 при превышении);
    3) потоковый подсчёт реально принятых байт через обёртку `receive` (ловит `Transfer-Encoding: chunked`).
    """

    def __init__(
        self,
        app: Callable[..., object],
        get_max_upload_bytes: Callable[[], int],
        get_auth_config: Callable[[], tuple[str, bool]] | None = None,
    ) -> None:
        self._app = app
        self._get_max_upload_bytes = get_max_upload_bytes
        self._get_auth_config = get_auth_config

    async def __call__(
        self,
        scope: dict[str, object],
        receive: Callable[..., object],
        send: Callable[..., object],
    ) -> None:
        if scope.get("type") != "http":
            await self._app(scope, receive, send)  # type: ignore[misc]
            return

        headers = scope.get("headers") or ()
        raw_auth: str | None = None
        raw_length: str | None = None
        for name, value in headers:  # type: ignore[union-attr]
            lower = name.lower()
            if lower == b"authorization" and raw_auth is None:
                raw_auth = value.decode("latin-1", errors="ignore")
            elif lower == b"content-length" and raw_length is None:
                raw_length = value.decode("latin-1", errors="ignore")

        path = str(scope.get("path") or "")
        if self._get_auth_config is not None and path != "/health":
            expected_token, allow_unauth = self._get_auth_config()
            try:
                verify_auth_header(raw_auth, expected_token, allow_unauth)
            except HTTPException as exc:
                response = JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
                await response(scope, receive, send)  # type: ignore[arg-type]
                return

        method = str(scope.get("method") or "").upper()
        if method not in ("POST", "PUT", "PATCH"):
            await self._app(scope, receive, send)  # type: ignore[misc]
            return

        max_upload_bytes = self._get_max_upload_bytes()
        try:
            verify_content_length_header(raw_length, max_upload_bytes)
        except HTTPException as exc:
            response = JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
            await response(scope, receive, send)  # type: ignore[arg-type]
            return

        max_wire_bytes = max_upload_bytes + MULTIPART_OVERHEAD_BYTES
        received_bytes = 0
        response_started = False

        async def bounded_receive() -> dict[str, object]:
            nonlocal received_bytes
            message: dict[str, object] = await receive()  # type: ignore[misc]
            if message.get("type") == "http.request":
                body = message.get("body") or b""
                if isinstance(body, (bytes, bytearray, memoryview)):
                    received_bytes += len(body)
                if received_bytes > max_wire_bytes:
                    raise _RequestBodyTooLargeError(max_upload_bytes)
            return message

        async def tracked_send(message: dict[str, object]) -> None:
            nonlocal response_started
            if message.get("type") == "http.response.start":
                response_started = True
            await send(message)  # type: ignore[misc]

        try:
            await self._app(scope, bounded_receive, tracked_send)  # type: ignore[misc]
        except _RequestBodyTooLargeError as exc:
            if not response_started:
                response = JSONResponse(status_code=413, content={"detail": exc.detail})
                await response(scope, receive, send)  # type: ignore[arg-type]


def remove_temp_file(path: str | None) -> None:
    """Безопасно удаляет временный файл с диска и снимает его с учёта текущего процесса."""
    if not path:
        return
    with _active_temp_files_lock:
        _active_temp_files.discard(path)
    try:
        os.unlink(path)
    except OSError:
        pass


def cleanup_active_temp_files() -> int:
    """Удаляет все незакрытые временные файлы текущего процесса перед `os._exit(1)` (#1667)."""
    with _active_temp_files_lock:
        paths = list(_active_temp_files)
        _active_temp_files.clear()
    removed = 0
    for path in paths:
        try:
            os.unlink(path)
            removed += 1
        except OSError:
            pass
    return removed


def cleanup_stale_temp_files(
    max_age_sec: float = 0.0,
    temp_dir: str | None = None,
) -> int:
    """Удаляет осиротевшие `nodus-ocr-*` старше `max_age_sec` (защита от утечки /tmp после SIGKILL, #1773).

    Не трогает посторонние файлы без префикса `TEMP_FILE_PREFIX`, симлинки и файлы,
    активные в текущем процессе. При `max_age_sec <= 0` удаляет все неактивные файлы
    (безопасно при холодном старте мастера до спавна воркеров).
    """
    target_dir = temp_dir or tempfile.gettempdir()
    cutoff = time.time() - max(0.0, max_age_sec)
    with _active_temp_files_lock:
        active = set(_active_temp_files)
    removed = 0
    try:
        entries = list(os.scandir(target_dir))
    except OSError:
        return 0
    for entry in entries:
        if not entry.name.startswith(TEMP_FILE_PREFIX):
            continue
        if entry.path in active:
            continue
        try:
            if not entry.is_file(follow_symlinks=False):
                continue
            if max_age_sec > 0.0 and entry.stat(follow_symlinks=False).st_mtime > cutoff:
                continue
            os.unlink(entry.path)
            removed += 1
        except OSError:
            pass
    return removed


def has_pdf_header(head: bytes) -> bool:
    """Проверяет наличие сигнатуры `%PDF-` в первых 1024 байтах файла (ISO 32000-1)."""
    return head.find(b"%PDF-") >= 0


def is_input_format_error(exc: Exception) -> bool:
    """Отличает ошибки формата входного файла (HTTP 422) от системных сбоев (HTTP 500)."""
    if isinstance(
        exc,
        (ValueError, UnidentifiedImageError, SyntaxError, EOFError, struct.error, zlib.error),
    ):
        return True
    if isinstance(exc, OSError) and not isinstance(exc, TimeoutError) and exc.errno is None:
        return True
    pdfium_err = getattr(tiling.pdfium, "PdfiumError", None)
    if isinstance(pdfium_err, type) and issubclass(pdfium_err, BaseException):
        return isinstance(exc, pdfium_err)
    return False


async def run_in_thread_safely(
    fn: Callable[[], T],
    cancel_event: threading.Event | None = None,
) -> T:
    """Выполняет синхронную работу в потоке и при отмене ждёт её реального завершения."""
    task: asyncio.Task[T] = asyncio.create_task(asyncio.to_thread(fn))
    try:
        return await asyncio.shield(task)
    except BaseException:
        if cancel_event is not None:
            cancel_event.set()
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                continue
            except BaseException:
                break
        if task.done() and not task.cancelled():
            task.exception()
        raise


async def run_with_client_guard(
    request: Request | None,
    fn: Callable[[], T],
    cancel_event: threading.Event,
    timeout_sec: float,
    *,
    cancel_grace_sec: float | None = None,
    on_hang: Callable[[str], None] | None = None,
) -> T:
    """Запускает синхронный OCR с отслеживанием `http.disconnect`, таймаутом и watchdog зависания (#1706, #1899).

    Если клиент уже отключился — сразу бросает `ClientDisconnectedError` (без запуска потока).
    Во время выполнения слушает `request.receive()` на `http.disconnect` в фоновой задаче.
    При превышении `timeout_sec` выставляет `cancel_event` и ждёт завершения потока не дольше
    `cancel_grace_sec` (если задан); если поток завис в C++ — вызывает `on_hang` и сразу отдаёт 504.
    """
    if request is not None and await request.is_disconnected():
        raise ClientDisconnectedError()

    disconnected = False
    disconnect_ev = asyncio.Event()
    worker_task: asyncio.Task[T] = asyncio.create_task(run_in_thread_safely(fn, cancel_event))

    async def _await_cancelled_worker(reason: str) -> None:
        if cancel_grace_sec is None:
            try:
                await worker_task
            except BaseException:
                pass
            return
        try:
            await asyncio.wait_for(asyncio.shield(worker_task), timeout=cancel_grace_sec)
        except asyncio.TimeoutError:
            if on_hang is not None:
                on_hang(reason)
        except BaseException:
            pass

    async def _watch_disconnect() -> None:
        nonlocal disconnected
        assert request is not None
        try:
            while not worker_task.done():
                message = await request.receive()
                if message.get("type") == "http.disconnect":
                    disconnected = True
                    cancel_event.set()
                    worker_task.cancel()
                    disconnect_ev.set()
                    return
        except asyncio.CancelledError:
            return
        except Exception:
            # Ошибка канала чтения после завершения тела трактуется как отключение клиента.
            disconnected = True
            cancel_event.set()
            worker_task.cancel()
            disconnect_ev.set()

    watcher_task: asyncio.Task[None] | None = (
        asyncio.create_task(_watch_disconnect()) if request is not None else None
    )
    disconnect_wait: asyncio.Task[bool] | None = (
        asyncio.create_task(disconnect_ev.wait()) if request is not None else None
    )
    try:
        try:
            wait_targets: list[asyncio.Task[object]] = [worker_task]  # type: ignore[list-item]
            if disconnect_wait is not None:
                wait_targets.append(disconnect_wait)  # type: ignore[arg-type]
            done, _pending = await asyncio.wait(
                wait_targets,
                timeout=timeout_sec,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if worker_task in done:
                if disconnected and worker_task.cancelled():
                    raise ClientDisconnectedError()
                return worker_task.result()
            if disconnect_wait is not None and disconnect_wait in done:
                cancel_event.set()
                worker_task.cancel()
                await _await_cancelled_worker(
                    f"Поток OCR не завершился за {cancel_grace_sec:.1f} с после обрыва клиента"
                    if cancel_grace_sec is not None
                    else "Обрыв клиента OCR"
                )
                raise ClientDisconnectedError()
            cancel_event.set()
            worker_task.cancel()
            await _await_cancelled_worker(
                f"Поток OCR не завершился за {cancel_grace_sec:.1f} с после таймаута ({int(timeout_sec)} с)"
                if cancel_grace_sec is not None
                else "Таймаут OCR"
            )
            raise HTTPException(
                status_code=504,
                detail=f"Превышен серверный таймаут обработки OCR ({int(timeout_sec)} с)",
            )
        except asyncio.CancelledError:
            cancel_event.set()
            worker_task.cancel()
            await _await_cancelled_worker("Поток OCR не завершился после отмены клиентом")
            if disconnected:
                raise ClientDisconnectedError()
            raise
    finally:
        if disconnect_wait is not None:
            disconnect_wait.cancel()
            try:
                await disconnect_wait
            except BaseException:
                pass
        if watcher_task is not None:
            watcher_task.cancel()
            try:
                await watcher_task
            except BaseException:
                pass


async def stream_bounded_multipart(
    request: Request,
    max_bytes: int,
    suffix: str = ".bin",
    temp_dir: str | None = None,
) -> tuple[str, bytes, dict[str, str]]:
    """Потоково разбирает `multipart/form-data` и пишет поле `file` прямо в один temp-файл (W17-10).

    Исключает промежуточный `SpooledTemporaryFile` Starlette (нет 2× буферизации на диск).
    При передаче `temp_dir` (например `/var/tmp` для крупных PDF > 150 МБ) спулит туда (#1899).
    Возвращает `(tmp_path, head_1024_bytes, text_fields)`.
    """
    content_type = request.headers.get("content-type", "")
    media_type, params = parse_options_header(content_type.encode("latin-1", errors="ignore"))
    if media_type.lower() != b"multipart/form-data" or b"boundary" not in params:
        raise HTTPException(status_code=400, detail="Ожидается запрос multipart/form-data с boundary")
    boundary = params[b"boundary"]

    fd, tmp_path = tempfile.mkstemp(prefix=TEMP_FILE_PREFIX, suffix=suffix, dir=temp_dir)
    with _active_temp_files_lock:
        _active_temp_files.add(tmp_path)

    head_limit = 1024
    head = bytearray()
    total_file_bytes = 0
    total_field_bytes = 0
    saw_file_part = False
    fields: dict[str, str] = {}

    cur_header_name = bytearray()
    cur_header_value = bytearray()
    cur_headers: dict[bytes, bytes] = {}
    cur_headers_bytes = 0
    cur_part_name: str | None = None
    cur_is_file = False
    cur_field_buf = bytearray()
    pending_file_chunks: list[bytes] = []
    parse_error: HTTPException | None = None

    def _on_part_begin() -> None:
        nonlocal cur_headers, cur_headers_bytes, cur_part_name, cur_is_file
        cur_headers = {}
        cur_headers_bytes = 0
        cur_header_name.clear()
        cur_header_value.clear()
        cur_part_name = None
        cur_is_file = False
        cur_field_buf.clear()

    def _on_header_field(data: bytes, start: int, end: int) -> None:
        nonlocal cur_headers_bytes, parse_error
        if parse_error is not None:
            return
        cur_headers_bytes += end - start
        if cur_headers_bytes > MAX_MULTIPART_HEADERS_BYTES:
            parse_error = HTTPException(
                status_code=413,
                detail="Размер заголовков multipart-части превышает допустимый лимит",
            )
            return
        cur_header_name.extend(data[start:end])

    def _on_header_value(data: bytes, start: int, end: int) -> None:
        nonlocal cur_headers_bytes, parse_error
        if parse_error is not None:
            return
        cur_headers_bytes += end - start
        if cur_headers_bytes > MAX_MULTIPART_HEADERS_BYTES:
            parse_error = HTTPException(
                status_code=413,
                detail="Размер заголовков multipart-части превышает допустимый лимит",
            )
            return
        cur_header_value.extend(data[start:end])

    def _on_header_end() -> None:
        cur_headers[bytes(cur_header_name).lower()] = bytes(cur_header_value)
        cur_header_name.clear()
        cur_header_value.clear()

    def _on_headers_finished() -> None:
        nonlocal cur_part_name, cur_is_file, saw_file_part
        disp = cur_headers.get(b"content-disposition", b"")
        _, disp_params = parse_options_header(disp)
        raw_name = disp_params.get(b"name", b"")
        cur_part_name = raw_name.decode("utf-8", errors="replace")
        cur_is_file = cur_part_name == "file" and not saw_file_part
        if cur_is_file:
            saw_file_part = True

    def _on_part_data(data: bytes, start: int, end: int) -> None:
        nonlocal total_file_bytes, total_field_bytes, parse_error
        if parse_error is not None:
            return
        chunk = data[start:end]
        if not chunk:
            return
        if cur_is_file:
            total_file_bytes += len(chunk)
            if total_file_bytes > max_bytes:
                parse_error = HTTPException(
                    status_code=413,
                    detail=f"Файл превышает лимит {max_bytes} байт",
                )
                return
            if len(head) < head_limit:
                head.extend(chunk[: head_limit - len(head)])
            pending_file_chunks.append(chunk)
        elif cur_part_name:
            total_field_bytes += len(chunk)
            if total_field_bytes > MAX_FORM_FIELDS_BYTES:
                parse_error = HTTPException(
                    status_code=413,
                    detail="Размер текстовых полей формы превышает допустимый лимит",
                )
                return
            cur_field_buf.extend(chunk)

    def _on_part_end() -> None:
        if cur_part_name and not cur_is_file and parse_error is None:
            fields[cur_part_name] = cur_field_buf.decode("utf-8", errors="replace")
        cur_field_buf.clear()

    parser = MultipartParser(
        boundary,
        {
            "on_part_begin": _on_part_begin,
            "on_header_field": _on_header_field,
            "on_header_value": _on_header_value,
            "on_header_end": _on_header_end,
            "on_headers_finished": _on_headers_finished,
            "on_part_data": _on_part_data,
            "on_part_end": _on_part_end,
        },
    )

    fd_owned = True
    out = None
    try:
        out = os.fdopen(fd, "wb")
        fd_owned = False
        async for chunk in request.stream():
            if not chunk:
                continue
            try:
                parser.write(chunk)
            except Exception as exc:
                if parse_error is not None:
                    raise parse_error from exc
                msg_lower = str(exc).lower()
                if "header size" in msg_lower or "header count" in msg_lower:
                    raise HTTPException(
                        status_code=413,
                        detail="Размер заголовков multipart-части превышает допустимый лимит",
                    ) from exc
                raise HTTPException(
                    status_code=400, detail=f"Некорректное multipart-тело: {type(exc).__name__}"
                ) from exc
            if parse_error is not None:
                raise parse_error
            if pending_file_chunks:
                to_write = b"".join(pending_file_chunks)
                pending_file_chunks.clear()
                await run_in_thread_safely(lambda data=to_write: out.write(data))
        try:
            parser.finalize()
        except Exception as exc:
            if parse_error is not None:
                raise parse_error from exc
            msg_lower = str(exc).lower()
            if "header size" in msg_lower or "header count" in msg_lower:
                raise HTTPException(
                    status_code=413,
                    detail="Размер заголовков multipart-части превышает допустимый лимит",
                ) from exc
            raise HTTPException(
                status_code=400, detail=f"Незавершённое multipart-тело: {type(exc).__name__}"
            ) from exc
        if parse_error is not None:
            raise parse_error
        if pending_file_chunks:
            to_write = b"".join(pending_file_chunks)
            pending_file_chunks.clear()
            await run_in_thread_safely(lambda data=to_write: out.write(data))
        writer = out
        out = None
        writer.close()
    except ClientDisconnect as exc:
        if out is not None:
            try:
                out.close()
            except OSError:
                pass
        elif fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass
        remove_temp_file(tmp_path)
        raise ClientDisconnectedError() from exc
    except BaseException:
        if out is not None:
            try:
                out.close()
            except OSError:
                pass
        elif fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass
        remove_temp_file(tmp_path)
        raise

    if not saw_file_part:
        remove_temp_file(tmp_path)
        raise HTTPException(status_code=422, detail="В multipart-запросе отсутствует поле file")
    if total_file_bytes == 0:
        remove_temp_file(tmp_path)
        raise HTTPException(status_code=400, detail="Передан пустой файл")
    return tmp_path, bytes(head), fields


async def spool_bounded_upload(
    upload: UploadFile,
    max_bytes: int,
    suffix: str = ".bin",
) -> tuple[str, bytes]:
    """Спулит UploadFile чанками по 1 МБ во временный файл (используется тестами/утилитами)."""
    fd, tmp_path = tempfile.mkstemp(prefix=TEMP_FILE_PREFIX, suffix=suffix)
    with _active_temp_files_lock:
        _active_temp_files.add(tmp_path)
    chunk_size = 1024 * 1024
    head_limit = 1024
    total = 0
    head = bytearray()
    fd_owned = True
    out = None
    upload_close_attempted = False
    try:
        out = os.fdopen(fd, "wb")
        fd_owned = False
        while True:
            chunk = await upload.read(chunk_size)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=f"Файл превышает лимит {max_bytes} байт",
                )
            if len(head) < head_limit:
                head.extend(chunk[: head_limit - len(head)])
            await run_in_thread_safely(lambda data=chunk: out.write(data))
        writer = out
        out = None
        writer.close()
        upload_close_attempted = True
        await upload.close()
    except BaseException:
        if out is not None:
            try:
                out.close()
            except OSError:
                pass
        elif fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass
        remove_temp_file(tmp_path)
        if not upload_close_attempted:
            try:
                await upload.close()
            except BaseException:
                pass
        raise

    if total == 0:
        remove_temp_file(tmp_path)
        raise HTTPException(status_code=400, detail="Передан пустой файл")
    return tmp_path, bytes(head)
