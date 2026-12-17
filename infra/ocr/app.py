"""HTTP API локального OCR-микросервиса Nodus (`nodus_ocr`, #1246).

Эндпоинты:
- `GET /health` — проверка готовности моделей (без токена, только в `nodus_internal`);
- `POST /v1/ocr/image` — потоковый OCR изображения / многостраничного TIFF/HEIC;
- `POST /v1/ocr/pdf-pages` — потоковый OCR только указанных страниц PDF;
- `POST /v1/ocr/pdf-info` (алиас `POST /ocr/pdf-info`) — быстрый подсчёт страниц PDF через pypdfium2.

Защита от DoS/OOM:
- fail-closed проверка `AUTH_TOKEN` (пустой токен отклоняет все POST с 503);
- входящие файлы спулятся чанками во временный файл на диск (без 2× пика `bytes(buf)` в RAM);
- `asyncio.Semaphore(1)` сериализует тяжёлый OCR-рендер и инференс; лёгкий `pdf-info`
  использует отдельный семафор и не блокируется за длинным OCR;
- страницы рендерятся и распознаются строго по одной с немедленным `close()`.
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
import threading
import time
from contextlib import asynccontextmanager, closing
from typing import AsyncIterator

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image
from pydantic import BaseModel

from config import OcrServiceConfig, load_config
from engine import OcrCancelledError, OcrEngine, OcrPageResult
from http_helpers import (
    MULTIPART_OVERHEAD_BYTES,
    ContentLengthLimitMiddleware as _ContentLengthLimitMiddleware,
    cleanup_active_temp_files as _cleanup_active_temp_files,
    has_pdf_header as _has_pdf_header,
    is_input_format_error as _is_input_format_error,
    remove_temp_file as _remove_temp_file,
    run_in_thread_safely as _run_in_thread_safely,
    spool_bounded_upload as _spool_bounded_upload,
    verify_auth_header,
    verify_content_length_header,
)
from tiling import (
    count_pdf_pages,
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
    """Однократно планирует завершение процесса при фатальном сбое CUDA (#1667).

    Вызывается в `finally:` после удаления temp-файла, когда HTTP 500 уже готов к отправке.
    Docker (`restart: unless-stopped` / `on-failure`) или мастер Uvicorn (`workers > 1`)
    немедленно поднимает свежий процесс с чистым CUDA-контекстом.
    """
    global _cuda_restart_scheduled
    if not engine.cuda_failed or not config.cuda_exit_on_failure:
        return False
    with _cuda_restart_lock:
        if _cuda_restart_scheduled:
            return False
        _cuda_restart_scheduled = True
    logger.critical(
        "Фатальный сбой CUDA в nodus_ocr (pid=%d): завершаю процесс через %.1fс для автоперезапуска",
        os.getpid(),
        CUDA_RESTART_DELAY_SEC,
    )
    timer = threading.Timer(CUDA_RESTART_DELAY_SEC, _exit_after_cuda_failure)
    timer.daemon = True
    timer.start()
    return True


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


def _verify_auth(authorization: str | None = Header(default=None)) -> None:
    """FastAPI-зависимость авторизации межсервисных запросов."""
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


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Инициализирует ONNX-модели при старте контейнера до приёма трафика."""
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
    await asyncio.to_thread(engine.initialize)
    logger.info("Модели nodus_ocr готовы к работе")
    yield


app = FastAPI(title="Nodus Local OCR", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    _ContentLengthLimitMiddleware,
    get_max_upload_bytes=lambda: config.max_upload_bytes,
)


@app.get("/health")
async def health() -> JSONResponse:
    """Проверка здоровья контейнера для Docker healthcheck: 503 пока модели не готовы или при сбое CUDA (#1264, #1663)."""
    status = "unhealthy" if engine.cuda_failed else ("ok" if engine.ready else "starting")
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
async def ocr_image(
    file: UploadFile = File(...),
    prefilter: bool = Form(default=False),
    text_presence_only: bool = Form(default=False),
) -> OcrResponse:
    """Потоково распознаёт одно изображение или многостраничный TIFF/HEIC.

    Флаги `prefilter` / `text_presence_only` (#1250) запускают быстрый det-only проход
    на 640px-копии и сразу возвращают `skipped=True`, если найдено < 2 текстовых боксов.
    """
    started = time.perf_counter()
    if engine.cuda_failed:
        _schedule_cuda_restart_if_needed()
        raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя CUDA")
    await ocr_semaphore.acquire()
    tmp_path: str | None = None
    try:
        if engine.cuda_failed:
            raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя CUDA")
        tmp_path, _head = await _spool_bounded_upload(file, config.max_upload_bytes, suffix=".img")
        cancel_event = threading.Event()

        def _process() -> list[OcrPageResult]:
            assert tmp_path is not None
            results: list[OcrPageResult] = []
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

        results = await _run_in_thread_safely(_process, cancel_event)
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
async def ocr_pdf_pages(
    file: UploadFile = File(...),
    pages: str = Form(...),
    dpi: int | None = Form(default=None),
) -> OcrResponse:
    """Потоково рендерит и распознаёт только указанные страницы PDF-документа."""
    started = time.perf_counter()
    try:
        page_numbers = parse_pages_spec(pages, config.max_pages_per_request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    effective_dpi = config.pdf_dpi if dpi is None else max(100, min(400, dpi))
    if engine.cuda_failed:
        _schedule_cuda_restart_if_needed()
        raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя CUDA")
    await ocr_semaphore.acquire()
    tmp_path: str | None = None
    try:
        if engine.cuda_failed:
            raise HTTPException(status_code=500, detail="Воркер OCR перезапускается после сбоя CUDA")
        tmp_path, head = await _spool_bounded_upload(file, config.max_upload_bytes, suffix=".pdf")
        if not _has_pdf_header(head):
            raise HTTPException(status_code=422, detail="Файл не является корректным PDF")
        cancel_event = threading.Event()

        def _process() -> tuple[int, list[OcrPageResult]]:
            assert tmp_path is not None
            if cancel_event.is_set():
                return 0, []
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

        total_pages, results = await _run_in_thread_safely(_process, cancel_event)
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
async def ocr_pdf_info(file: UploadFile = File(...)) -> PdfInfoResponse:
    """Быстро подсчитывает число страниц PDF через pypdfium2 без рендера и OCR-семафора."""
    if engine.cuda_failed:
        raise HTTPException(status_code=503, detail="Воркер OCR перезапускается после сбоя CUDA")
    await pdf_info_semaphore.acquire()
    tmp_path: str | None = None
    try:
        if engine.cuda_failed:
            raise HTTPException(status_code=503, detail="Воркер OCR перезапускается после сбоя CUDA")
        tmp_path, head = await _spool_bounded_upload(file, config.max_upload_bytes, suffix=".pdf")
        if not _has_pdf_header(head):
            raise HTTPException(status_code=422, detail="Файл не является корректным PDF")
        cancel_event = threading.Event()

        def _count() -> int:
            assert tmp_path is not None
            if cancel_event.is_set():
                return 0
            return count_pdf_pages(tmp_path)

        total_pages = await _run_in_thread_safely(_count, cancel_event)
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
    return PdfInfoResponse(totalPages=total_pages)
