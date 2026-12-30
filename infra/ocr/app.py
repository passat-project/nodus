"""HTTP API локального OCR-микросервиса Nodus (`nodus_ocr`, #1246, #1706).

Эндпоинты:
- `GET /health` — проверка готовности моделей (без токена, только в `nodus_internal`);
- `POST /v1/ocr/image` — потоковый OCR изображения / многостраничного TIFF/HEIC;
- `POST /v1/ocr/pdf-pages` — потоковый OCR только указанных страниц PDF;
- `POST /v1/ocr/pdf-info` (алиас `POST /ocr/pdf-info`) — быстрый подсчёт страниц PDF через pypdfium2.

Защита от DoS/OOM:
- fail-closed проверка `AUTH_TOKEN` и потоковый лимит тела выполняются на ASGI-уровне ДО FastAPI;
- multipart-загрузки пишутся потоково напрямую в один временный файл без 2× буферизации на диск;
- `asyncio.Semaphore(1)` сериализует тяжёлый OCR; `http.disconnect` и серверный таймаут
  выставляют `cancel_event` и прерывают работу без worker starvation;
- страницы рендерятся и распознаются строго по одной с немедленным `close()`.
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
import tempfile
import threading
import time
from contextlib import asynccontextmanager, closing
from typing import AsyncIterator

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from PIL import Image
from pydantic import BaseModel

from config import OcrServiceConfig, load_config
from engine import OcrCancelledError, OcrEngine, OcrPageResult, trim_process_memory
from http_helpers import (
    MULTIPART_OVERHEAD_BYTES,
    ClientDisconnectedError,
    ContentLengthLimitMiddleware as _ContentLengthLimitMiddleware,
    cleanup_active_temp_files as _cleanup_active_temp_files,
    cleanup_stale_temp_files as _cleanup_stale_temp_files,
    has_pdf_header as _has_pdf_header,
    is_input_format_error as _is_input_format_error,
    remove_temp_file as _remove_temp_file,
    run_in_thread_safely as _run_in_thread_safely,
    run_with_client_guard as _run_with_client_guard,
    spool_bounded_upload as _spool_bounded_upload,
    stream_bounded_multipart as _stream_bounded_multipart,
    verify_auth_header,
    verify_content_length_header,
)
from tiling import (
    count_pdf_pages,
    extract_pdf_native_text,
    is_system_error,
    iter_image_pages,
    iter_pdf_pages,
    parse_pages_spec,
)

__all__ = [
    "MULTIPART_OVERHEAD_BYTES",
    "app",
    "verify_auth_header",
    "verify_content_length_header",
]

logger = logging.getLogger("nodus_ocr")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(name)s] %(message)s")

config: OcrServiceConfig = load_config()
engine = OcrEngine(config)
# Семафор на вход тяжёлого OCR (`/v1/ocr/image`, `/v1/ocr/pdf-pages`):
# ограничивает параллельный рендер и ONNX-инференс одним документом (security #1246).
ocr_semaphore = asyncio.Semaphore(1)
# Отдельный лёгкий семафор для `/v1/ocr/pdf-info`: не ждёт долгий OCR и
# ограничивает число одновременных чтений заголовков PDF.
pdf_info_semaphore = asyncio.Semaphore(4)
# Задержка перед выходом воркера после фатального сбоя CUDA (#1667): даёт Uvicorn
# успеть отправить клиенту чистый ответ HTTP 500 и очистить временные файлы.
CUDA_RESTART_DELAY_SEC = 0.5
_cuda_restart_lock = threading.Lock()
_cuda_restart_scheduled = False


def _exit_after_cuda_failure() -> None:
    """Удаляет активные temp-файлы процесса, сбрасывает логи и завершает процесс с кодом 1 (#1667)."""
    try:
        _cleanup_active_temp_files()
        logging.shutdown()
        sys.stdout.flush()
        sys.stderr.flush()
    finally:
        os._exit(1)


def _schedule_cuda_restart_if_needed() -> bool:
    """Однократно планирует завершение процесса при фатальном сбое CUDA или зависании инференса (#1667, #1899)."""
    global _cuda_restart_scheduled
    should_restart = (engine.cuda_failed and getattr(config, "cuda_exit_on_failure", True)) or (
        getattr(engine, "hung", False) and getattr(config, "exit_on_hang", True)
    )
    if not should_restart:
        return False
    with _cuda_restart_lock:
        if _cuda_restart_scheduled:
            return False
        _cuda_restart_scheduled = True
    reason = "сбой CUDA" if engine.cuda_failed else "зависание инференса"
    logger.critical(
        "Фатальное состояние (%s) в nodus_ocr (pid=%d): завершаю процесс через %.1fс для автоперезапуска",
        reason,
        os.getpid(),
        CUDA_RESTART_DELAY_SEC,
    )
    timer = threading.Timer(CUDA_RESTART_DELAY_SEC, _exit_after_cuda_failure)
    timer.daemon = True
    timer.start()
    return True


def _pick_spool_dir(request: Request) -> str | None:
    """Выбирает дисковый `/var/tmp` для крупных загрузок (> 150 МБ), чтобы не переполнять `tmpfs` (#1899)."""
    threshold = int(getattr(config, "large_upload_spool_bytes", 150 * 1024 * 1024))
    large_dir = str(getattr(config, "large_tmp_dir", "") or "").strip()
    if not large_dir or not os.path.isdir(large_dir) or not os.access(large_dir, os.W_OK):
        return None
    raw_len = request.headers.get("content-length")
    if not raw_len:
        return None
    try:
        declared = int(raw_len.strip())
    except ValueError:
        return None
    return large_dir if declared >= threshold else None


def _parse_bool_field(raw: str | None, default: bool = False) -> bool:
    """Разбирает булево поле multipart-формы (совместимо со стандартными формами FastAPI)."""
    if raw is None:
        return default
    cleaned = raw.strip().lower()
    if cleaned in ("1", "true", "yes", "on", "t", "y"):
        return True
    if cleaned in ("0", "false", "no", "off", "f", "n", ""):
        return False
    raise HTTPException(status_code=422, detail=f"Некорректное булево значение поля: {raw!r}")


def _parse_optional_int_field(raw: str | None, name: str) -> int | None:
    """Разбирает опциональное целочисленное поле multipart-формы."""
    if raw is None or not raw.strip():
        return None
    try:
        return int(raw.strip())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Некорректное целое значение {name}: {raw!r}") from exc


def _remaining_timeout(deadline: float) -> float:
    """Возвращает оставшееся время до серверного дедлайна запроса или кидает HTTP 504."""
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise HTTPException(
            status_code=504,
            detail=f"Превышен серверный таймаут обработки OCR ({int(config.request_timeout_sec)} с)",
        )
    return remaining


async def _acquire_semaphore_bounded(semaphore: asyncio.Semaphore, deadline: float) -> None:
    """Захватывает семафор в пределах серверного дедлайна запроса (иначе HTTP 504)."""
    timeout = _remaining_timeout(deadline)
    try:
        await asyncio.wait_for(semaphore.acquire(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=504,
            detail="Превышено время ожидания очереди OCR",
        ) from exc


async def _stream_multipart_bounded(
    request: Request,
    deadline: float,
    *,
    suffix: str,
) -> tuple[str, bytes, dict[str, str]]:
    """Потоково читает multipart-тело в пределах серверного дедлайна (иначе HTTP 504).

    Исключает вечное удержание `ocr_semaphore` при полуоткрытом TCP-соединении клиента.
    Для крупных загрузок (> large_upload_spool_bytes) спулит на диск (`large_tmp_dir`, #1899).
    """
    timeout = _remaining_timeout(deadline)
    temp_dir = _pick_spool_dir(request)
    try:
        return await asyncio.wait_for(
            _stream_bounded_multipart(request, config.max_upload_bytes, suffix=suffix, temp_dir=temp_dir),
            timeout=timeout,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=504,
            detail="Превышено время ожидания загрузки файла",
        ) from exc


class PageOcrPayload(BaseModel):
    """Сериализованный результат OCR одной страницы."""

    page: int
    text: str
    confidence: float
    rotation: int
    error: str | None = None
    skipped: bool = False


class OcrResponse(BaseModel):
    """Единый формат ответа `/v1/ocr/image` и `/v1/ocr/pdf-pages`."""

    totalPages: int
    pages: list[PageOcrPayload]
    elapsedMs: int
    skipped: bool = False


class PdfInfoResponse(BaseModel):
    """Ответ лёгкого эндпоинта `/v1/ocr/pdf-info` (число страниц PDF)."""

    totalPages: int


class PdfNativeTextPagePayload(BaseModel):
    """Нативный текст одной страницы PDF, извлечённый через `pypdfium2` без рендера (#1899)."""

    page: int
    text: str


class PdfTextResponse(BaseModel):
    """Ответ эндпоинта `/v1/ocr/pdf-text` (быстрый нативный разбор крупных PDF с диска, #1899)."""

    totalPages: int
    pages: list[PdfNativeTextPagePayload]
    elapsedMs: int


def _verify_auth(authorization: str | None = Header(default=None)) -> None:
    """FastAPI-зависимость авторизации межсервисных запросов (второй рубеж после ASGI middleware)."""
    verify_auth_header(authorization, config.auth_token, config.allow_unauthenticated)


def _to_payload(item: OcrPageResult) -> PageOcrPayload:
    """Преобразует внутренний результат движка в JSON-модель ответа."""
    return PageOcrPayload(
        page=item.page,
        text=item.text,
        confidence=item.confidence,
        rotation=item.rotation,
        error=item.error,
        skipped=item.skipped,
    )


# Интервал фоновой зачистки осиротевших `nodus-ocr-*` после внезапного SIGKILL соседнего воркера (#1773).
STALE_TEMP_SWEEP_INTERVAL_SEC = 600.0


def _stale_temp_max_age_sec() -> float:
    """Минимальный возраст брошенного temp-файла, гарантированно превышающий любой живой запрос."""
    return max(config.request_timeout_sec * 2.0, STALE_TEMP_SWEEP_INTERVAL_SEC)


async def _periodic_stale_temp_cleanup() -> None:
    """Фоновая корутина воркера: периодически удаляет осиротевшие `nodus-ocr-*` в /tmp и large_tmp_dir (#1773, #1899)."""
    while True:
        await asyncio.sleep(STALE_TEMP_SWEEP_INTERVAL_SEC)
        max_age = _stale_temp_max_age_sec()
        removed = _cleanup_stale_temp_files(max_age_sec=max_age)
        large_dir = str(getattr(config, "large_tmp_dir", "") or "").strip()
        if large_dir and os.path.isdir(large_dir):
            removed += _cleanup_stale_temp_files(max_age_sec=max_age, temp_dir=large_dir)
        if removed > 0:
            logger.warning("Фоновая очистка удалила осиротевшие temp-файлы OCR: %d", removed)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Инициализирует ONNX-модели и запускает фоновую зачистку осиротевших temp-файлов."""
    logger.info(
        "Запуск nodus_ocr: pid=%d workers=%d det=%s rec=%s device=%s dpi=%d limit_side=%d threads=%d auth=%s",
        os.getpid(),
        config.workers,
        config.det_model,
        config.rec_lang,
        config.device,
        config.pdf_dpi,
        config.limit_side_len,
        config.omp_threads,
        bool(config.auth_token),
    )
    max_age_start = _stale_temp_max_age_sec()
    removed_on_start = _cleanup_stale_temp_files(max_age_sec=max_age_start)
    large_dir = str(getattr(config, "large_tmp_dir", "") or "").strip()
    if (
        large_dir
        and os.path.isdir(large_dir)
        and os.path.abspath(large_dir) != os.path.abspath(tempfile.gettempdir())
    ):
        removed_on_start += _cleanup_stale_temp_files(
            max_age_sec=max_age_start, temp_dir=large_dir
        )
    if removed_on_start > 0:
        logger.warning(
            "При старте воркера удалены осиротевшие temp-файлы OCR: %d", removed_on_start
        )
    await asyncio.to_thread(engine.initialize)
    logger.info("Модели nodus_ocr готовы к работе")
    sweep_task = asyncio.create_task(_periodic_stale_temp_cleanup())
    try:
        yield
    finally:
        sweep_task.cancel()
        try:
            await sweep_task
        except asyncio.CancelledError:
            pass
        _cleanup_active_temp_files()


app = FastAPI(title="Nodus Local OCR", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    _ContentLengthLimitMiddleware,
    get_max_upload_bytes=lambda: config.max_upload_bytes,
    get_auth_config=lambda: (config.auth_token, config.allow_unauthenticated),
)


@app.get("/health")
async def health() -> JSONResponse:
    """Проверка здоровья контейнера для Docker healthcheck: 503 пока модели не готовы, при сбое CUDA или зависании (#1264, #1663, #1899)."""
    is_unhealthy = engine.cuda_failed or getattr(engine, "hung", False)
    status = "unhealthy" if is_unhealthy else ("ok" if engine.ready else "starting")
    payload = {
        "status": status,
        "ready": engine.ready,
        "device": config.device,
        "detModel": config.det_model,
        "recLang": config.rec_lang,
        "workers": config.workers,
    }
    return JSONResponse(status_code=200 if engine.ready else 503, content=payload)


@app.post("/v1/ocr/image", response_model=OcrResponse, dependencies=[Depends(_verify_auth)])
async def ocr_image(request: Request) -> OcrResponse | Response:
    """Потоково распознаёт одно изображение или многостраничный TIFF/HEIC.

    Флаги `prefilter` / `text_presence_only` (#1250) запускают быстрый det-only проход
    на 640px-копии и сразу возвращают `skipped=True`, если найдено < 2 текстовых боксов.
    """
    started = time.perf_counter()
    deadline = time.monotonic() + config.request_timeout_sec
    if engine.cuda_failed or getattr(engine, "hung", False):
        _schedule_cuda_restart_if_needed()
        raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя")
    await _acquire_semaphore_bounded(ocr_semaphore, deadline)
    tmp_path: str | None = None
    try:
        if engine.cuda_failed or getattr(engine, "hung", False):
            raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя")
        tmp_path, _head, fields = await _stream_multipart_bounded(
            request, deadline, suffix=".img"
        )
        prefilter = _parse_bool_field(fields.get("prefilter"), default=False)
        text_presence_only = _parse_bool_field(fields.get("text_presence_only"), default=False)
        cancel_event = threading.Event()

        def _process() -> list[OcrPageResult]:
            assert tmp_path is not None
            results: list[OcrPageResult] = []
            try:
                with closing(
                    iter_image_pages(
                        tmp_path,
                        max_pages=config.max_pages_per_request,
                        max_side=config.max_render_side,
                        max_pixels=config.max_image_pixels,
                        cancel_event=cancel_event,
                    )
                ) as image_iter:
                    for prepared in image_iter:
                        if cancel_event.is_set():
                            break
                        try:
                            results.append(
                                engine.recognize_page(
                                    prepared,
                                    prefilter=prefilter,
                                    text_presence_only=text_presence_only,
                                    cancel_event=cancel_event,
                                )
                            )
                        except OcrCancelledError:
                            break
                        except Exception as exc:
                            if is_system_error(exc):
                                raise
                            results.append(
                                OcrPageResult(
                                    page=prepared.page,
                                    text="",
                                    confidence=0.0,
                                    rotation=0,
                                    error=f"Ошибка OCR: {type(exc).__name__}",
                                )
                            )
                return results
            finally:
                trim_process_memory()

        results = await _run_with_client_guard(
            request,
            _process,
            cancel_event,
            _remaining_timeout(deadline),
            cancel_grace_sec=float(getattr(config, "cancel_grace_sec", 15.0)),
            on_hang=engine.mark_hung,
        )
    except ClientDisconnectedError:
        return Response(status_code=499)
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=413, detail="Изображение превышает допустимое разрешение") from exc
    except HTTPException:
        raise
    except Exception as exc:
        if _is_input_format_error(exc):
            detail = str(exc) if isinstance(exc, ValueError) else f"Не удалось прочитать изображение: {type(exc).__name__}"
            raise HTTPException(status_code=422, detail=detail) from exc
        raise HTTPException(
            status_code=500, detail=f"Внутренняя ошибка OCR изображения: {type(exc).__name__}"
        ) from exc
    finally:
        _remove_temp_file(tmp_path)
        ocr_semaphore.release()
        _schedule_cuda_restart_if_needed()

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    all_skipped = bool(results) and all(item.skipped for item in results)
    return OcrResponse(
        totalPages=len(results),
        pages=[_to_payload(item) for item in results],
        elapsedMs=elapsed_ms,
        skipped=all_skipped,
    )


@app.post("/v1/ocr/pdf-pages", response_model=OcrResponse, dependencies=[Depends(_verify_auth)])
async def ocr_pdf_pages(request: Request) -> OcrResponse | Response:
    """Потоково рендерит и распознаёт только указанные страницы PDF-документа."""
    started = time.perf_counter()
    deadline = time.monotonic() + config.request_timeout_sec
    if engine.cuda_failed or getattr(engine, "hung", False):
        _schedule_cuda_restart_if_needed()
        raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя")
    await _acquire_semaphore_bounded(ocr_semaphore, deadline)
    tmp_path: str | None = None
    try:
        if engine.cuda_failed or getattr(engine, "hung", False):
            raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя")
        tmp_path, head, fields = await _stream_multipart_bounded(
            request, deadline, suffix=".pdf"
        )
        raw_pages = fields.get("pages")
        if raw_pages is None:
            raise HTTPException(status_code=422, detail="Отсутствует обязательное поле pages")
        try:
            page_numbers = parse_pages_spec(raw_pages, config.max_pages_per_request)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        dpi = _parse_optional_int_field(fields.get("dpi"), "dpi")
        effective_dpi = config.pdf_dpi if dpi is None else max(100, min(400, dpi))
        if not _has_pdf_header(head):
            raise HTTPException(status_code=422, detail="Файл не является корректным PDF")
        cancel_event = threading.Event()

        def _process() -> tuple[int, list[OcrPageResult]]:
            assert tmp_path is not None
            if cancel_event.is_set():
                return 0, []
            try:
                total_pages, page_iter = iter_pdf_pages(
                    tmp_path,
                    page_numbers=page_numbers,
                    dpi=effective_dpi,
                    max_render_side=config.max_render_side,
                    cancel_event=cancel_event,
                )
                results: list[OcrPageResult] = []
                with closing(page_iter):
                    for page_num, prepared, render_err in page_iter:
                        if cancel_event.is_set():
                            break
                        if render_err or prepared is None:
                            results.append(
                                OcrPageResult(
                                    page=page_num,
                                    text="",
                                    confidence=0.0,
                                    rotation=0,
                                    error=render_err or "Пустая страница",
                                )
                            )
                            continue
                        try:
                            results.append(engine.recognize_page(prepared, cancel_event=cancel_event))
                        except OcrCancelledError:
                            break
                        except Exception as exc:
                            if is_system_error(exc):
                                raise
                            results.append(
                                OcrPageResult(
                                    page=page_num,
                                    text="",
                                    confidence=0.0,
                                    rotation=0,
                                    error=f"Ошибка OCR: {type(exc).__name__}",
                                )
                            )
                return total_pages, results
            finally:
                trim_process_memory()

        total_pages, results = await _run_with_client_guard(
            request,
            _process,
            cancel_event,
            _remaining_timeout(deadline),
            cancel_grace_sec=float(getattr(config, "cancel_grace_sec", 15.0)),
            on_hang=engine.mark_hung,
        )
    except ClientDisconnectedError:
        return Response(status_code=499)
    except HTTPException:
        raise
    except Exception as exc:
        if _is_input_format_error(exc):
            raise HTTPException(
                status_code=422, detail=f"Не удалось обработать PDF: {type(exc).__name__}"
            ) from exc
        raise HTTPException(
            status_code=500, detail=f"Внутренняя ошибка OCR PDF: {type(exc).__name__}"
        ) from exc
    finally:
        _remove_temp_file(tmp_path)
        ocr_semaphore.release()
        _schedule_cuda_restart_if_needed()

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    return OcrResponse(
        totalPages=total_pages,
        pages=[_to_payload(item) for item in results],
        elapsedMs=elapsed_ms,
    )


@app.post("/v1/ocr/pdf-info", response_model=PdfInfoResponse, dependencies=[Depends(_verify_auth)])
@app.post(
    "/ocr/pdf-info",
    response_model=PdfInfoResponse,
    dependencies=[Depends(_verify_auth)],
    include_in_schema=False,
)
async def ocr_pdf_info(request: Request) -> PdfInfoResponse | Response:
    """Быстро подсчитывает число страниц PDF через pypdfium2 без рендера и OCR-семафора."""
    deadline = time.monotonic() + config.request_timeout_sec
    if engine.cuda_failed or getattr(engine, "hung", False):
        _schedule_cuda_restart_if_needed()
        raise HTTPException(status_code=503, detail="Воркер OCR перезапускается после сбоя")
    await _acquire_semaphore_bounded(pdf_info_semaphore, deadline)
    tmp_path: str | None = None
    try:
        if engine.cuda_failed or getattr(engine, "hung", False):
            raise HTTPException(status_code=503, detail="Воркер OCR перезапускается после сбоя")
        tmp_path, head, _fields = await _stream_multipart_bounded(
            request, deadline, suffix=".pdf"
        )
        if not _has_pdf_header(head):
            raise HTTPException(status_code=422, detail="Файл не является корректным PDF")
        cancel_event = threading.Event()

        def _count() -> int:
            assert tmp_path is not None
            if cancel_event.is_set():
                return 0
            return count_pdf_pages(tmp_path)

        total_pages = await _run_with_client_guard(
            request,
            _count,
            cancel_event,
            _remaining_timeout(deadline),
            cancel_grace_sec=float(getattr(config, "cancel_grace_sec", 15.0)),
            on_hang=engine.mark_hung,
        )
    except ClientDisconnectedError:
        return Response(status_code=499)
    except HTTPException:
        raise
    except Exception as exc:
        if _is_input_format_error(exc):
            raise HTTPException(
                status_code=422, detail=f"Не удалось прочитать структуру PDF: {type(exc).__name__}"
            ) from exc
        raise HTTPException(
            status_code=500, detail=f"Внутренняя ошибка чтения PDF: {type(exc).__name__}"
        ) from exc
    finally:
        _remove_temp_file(tmp_path)
        pdf_info_semaphore.release()
        _schedule_cuda_restart_if_needed()
    return PdfInfoResponse(totalPages=total_pages)


@app.post("/v1/ocr/pdf-text", response_model=PdfTextResponse, dependencies=[Depends(_verify_auth)])
@app.post(
    "/ocr/pdf-text",
    response_model=PdfTextResponse,
    dependencies=[Depends(_verify_auth)],
    include_in_schema=False,
)
async def ocr_pdf_text(request: Request) -> PdfTextResponse | Response:
    """Постранично извлекает нативный текстовый слой PDF через `pypdfium2` с диска без рендера (#1899)."""
    started = time.perf_counter()
    deadline = time.monotonic() + config.request_timeout_sec
    if engine.cuda_failed or getattr(engine, "hung", False):
        raise HTTPException(status_code=503, detail="Воркер OCR перезапускается после сбоя")
    await _acquire_semaphore_bounded(pdf_info_semaphore, deadline)
    tmp_path: str | None = None
    try:
        if engine.cuda_failed or getattr(engine, "hung", False):
            raise HTTPException(status_code=503, detail="Воркер OCR перезапускается после сбоя")
        tmp_path, head, fields = await _stream_multipart_bounded(
            request, deadline, suffix=".pdf"
        )
        if not _has_pdf_header(head):
            raise HTTPException(status_code=422, detail="Файл не является корректным PDF")
        raw_max_pages = _parse_optional_int_field(fields.get("max_pages"), "max_pages")
        max_pages = 200 if raw_max_pages is None else max(1, min(500, raw_max_pages))
        cancel_event = threading.Event()

        def _extract() -> tuple[int, list[tuple[int, str]]]:
            assert tmp_path is not None
            if cancel_event.is_set():
                return 0, []
            return extract_pdf_native_text(
                tmp_path, max_pages=max_pages, cancel_event=cancel_event
            )

        total_pages, extracted_pages = await _run_with_client_guard(
            request,
            _extract,
            cancel_event,
            _remaining_timeout(deadline),
            cancel_grace_sec=float(getattr(config, "cancel_grace_sec", 15.0)),
            on_hang=engine.mark_hung,
        )
    except ClientDisconnectedError:
        return Response(status_code=499)
    except HTTPException:
        raise
    except Exception as exc:
        if _is_input_format_error(exc):
            raise HTTPException(
                status_code=422, detail=f"Не удалось извлечь текст PDF: {type(exc).__name__}"
            ) from exc
        raise HTTPException(
            status_code=500, detail=f"Внутренняя ошибка извлечения текста PDF: {type(exc).__name__}"
        ) from exc
    finally:
        _remove_temp_file(tmp_path)
        pdf_info_semaphore.release()
        _schedule_cuda_restart_if_needed()

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    return PdfTextResponse(
        totalPages=total_pages,
        pages=[PdfNativeTextPagePayload(page=p, text=t) for p, t in extracted_pages],
        elapsedMs=elapsed_ms,
    )
