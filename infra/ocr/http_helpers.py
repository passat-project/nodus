"""HTTP/ASGI-помощники для `nodus_ocr` (#1246, #1269):
- fail-closed авторизация `Authorization: Bearer <AUTH_TOKEN>` в constant-time;
- ранняя отсечка по `Content-Length` (ASGI-middleware до вычитки multipart);
- потоковый спулинг загрузок чанками по 1 МБ во временный файл с защитой от отмены;
- безопасное выполнение синхронного OCR/рендера в потоке (`_run_in_thread_safely`);
- классификация ошибок входного формата (422) и системных сбоев (500).
"""

from __future__ import annotations

import asyncio
import hmac
import os
import struct
import tempfile
import threading
import zlib
from typing import Callable, TypeVar

from fastapi import HTTPException, UploadFile
from fastapi.responses import JSONResponse
from PIL import UnidentifiedImageError

import tiling

T = TypeVar("T")

# Запас сверх лимита файла на multipart-границы и служебные поля формы (1 МБ).
MULTIPART_OVERHEAD_BYTES = 1_048_576
# Реестр активных временных файлов текущего процесса для гарантированной очистки
# перед экстренным `os._exit(1)` при фатальном сбое CUDA (#1667).
_active_temp_files_lock = threading.Lock()
_active_temp_files: set[str] = set()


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
    """Отсекает заведомо слишком крупные запросы по заголовку Content-Length до чтения тела."""
    if not content_length:
        return
    try:
        declared = int(content_length.strip())
    except ValueError:
        return
    if declared > max_upload_bytes + MULTIPART_OVERHEAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Размер запроса ({declared} байт) превышает лимит {max_upload_bytes} байт",
        )


class ContentLengthLimitMiddleware:
    """ASGI-middleware ранней отсечки POST-запросов по Content-Length до вычитки multipart-тела."""

    def __init__(
        self,
        app: Callable[..., object],
        get_max_upload_bytes: Callable[[], int],
    ) -> None:
        self._app = app
        self._get_max_upload_bytes = get_max_upload_bytes

    async def __call__(
        self,
        scope: dict[str, object],
        receive: object,
        send: object,
    ) -> None:
        if scope.get("type") == "http" and scope.get("method") == "POST":
            headers = scope.get("headers") or ()
            raw_length: str | None = None
            for name, value in headers:  # type: ignore[union-attr]
                if name.lower() == b"content-length":
                    raw_length = value.decode("latin-1", errors="ignore")
                    break
            try:
                verify_content_length_header(raw_length, self._get_max_upload_bytes())
            except HTTPException as exc:
                response = JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
                await response(scope, receive, send)  # type: ignore[arg-type]
                return
        await self._app(scope, receive, send)  # type: ignore[misc]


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
    """Удаляет все незакрытые временные файлы текущего процесса перед `os._exit(1)` (#1667).

    Затрагивает только пути, созданные текущим воркером; параллельные процессы
    (`OCR_WORKERS > 1`) имеют собственные реестры и не затрагиваются.
    """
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


def has_pdf_header(head: bytes) -> bool:
    """Проверяет наличие сигнатуры `%PDF-` в первых 1024 байтах файла (ISO 32000-1)."""
    return head.find(b"%PDF-") >= 0


def is_input_format_error(exc: Exception) -> bool:
    """Отличает ошибки формата входного файла (HTTP 422) от системных сбоев (HTTP 500).

    `UnidentifiedImageError` является подклассом `OSError`, а Pillow при битых/усечённых
    JPEG/PNG/TIFF/WEBP бросает `OSError("image file is truncated")` без системного `errno`
    (`exc.errno is None`). Системные ошибки ОС (`ENOSPC`, `EIO`, `EMFILE`) всегда имеют
    целочисленный `errno` и классифицируются как HTTP 500.
    """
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
    """Выполняет синхронную работу в потоке и при отмене ждёт её реального завершения.

    `asyncio.shield` на первичном ожидании не позволяет отмене внешней корутины
    преждевременно отменить обёртку `to_thread` при ещё работающем ОС-потоке;
    при `BaseException` выставляет `cancel_event` и дожидается выхода потока,
    чтобы семафор, дескриптор файла и temp-файл освобождались строго после него.
    """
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
            # Забираем возможное исключение фонового потока, чтобы не оставлять предупреждение
            # `Task exception was never retrieved` при одновременной отмене корутины.
            task.exception()
        raise


async def spool_bounded_upload(
    upload: UploadFile,
    max_bytes: int,
    suffix: str = ".bin",
) -> tuple[str, bytes]:
    """Спулит multipart-файл чанками по 1 МБ во временный файл без удвоения RAM.

    Возвращает кортеж `(путь_к_файлу, первые_1024_байта)` для проверки magic-заголовка
    (включая смещённый `%PDF-` по ISO 32000-1) без чтения всего файла в память.
    Запись на диск выполняется в потоке с дожиданием `write_task` при отмене
    (`CancelledError`), что исключает `RuntimeError: reentrant call inside BufferedWriter`
    и гарантирует безопасное закрытие дескриптора и удаление временного файла даже при
    отмене или ошибке внутри `upload.close()`.
    """
    fd, tmp_path = tempfile.mkstemp(prefix="nodus-ocr-", suffix=suffix)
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
