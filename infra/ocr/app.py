"""HTTP API локального OCR-микросервиса Nodus (`nodus_ocr`, #1246).

Эндпоинты:
- `GET /health` — проверка готовности моделей (без токена, только в `nodus_internal`);
- `POST /v1/ocr/image` — OCR одного изображения или многостраничного TIFF/HEIC;
- `POST /v1/ocr/pdf-pages` — OCR только указанных страниц PDF (потоковый рендер pypdfium2).
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import time
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from PIL import Image
from pydantic import BaseModel

from config import OcrServiceConfig, load_config
from engine import OcrEngine, OcrPageResult
from tiling import open_image_pages, parse_pages_spec, render_pdf_pages

logger = logging.getLogger("nodus_ocr")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(name)s] %(message)s")

config: OcrServiceConfig = load_config()
engine = OcrEngine(config)


class PageOcrPayload(BaseModel):
    """Сериализованный результат OCR одной страницы."""

    page: int
    text: str
    confidence: float
    rotation: int
    error: str | None = None


class OcrResponse(BaseModel):
    """Единый формат ответа `/v1/ocr/image` и `/v1/ocr/pdf-pages`."""

    totalPages: int
    pages: list[PageOcrPayload]
    elapsedMs: int


def _verify_auth(authorization: str | None = Header(default=None)) -> None:
    """Проверяет заголовок `Authorization: Bearer <AUTH_TOKEN>` в constant-time."""
    expected = config.auth_token
    if not expected:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Требуется Bearer-токен")
    provided = authorization[7:].strip()
    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Неверный токен авторизации")


async def _read_bounded_upload(upload: UploadFile, max_bytes: int) -> bytes:
    """Читает multipart-файл чанками с жёстким ограничением размера."""
    chunks: list[bytes] = []
    total = 0
    chunk_size = 1024 * 1024
    try:
        while True:
            chunk = await upload.read(chunk_size)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(status_code=413, detail=f"Файл превышает лимит {max_bytes} байт")
            chunks.append(chunk)
    finally:
        await upload.close()
    if total == 0:
        raise HTTPException(status_code=400, detail="Передан пустой файл")
    return b"".join(chunks)


def _to_payload(item: OcrPageResult) -> PageOcrPayload:
    """Преобразует внутренний результат движка в JSON-модель ответа."""
    return PageOcrPayload(
        page=item.page,
        text=item.text,
        confidence=item.confidence,
        rotation=item.rotation,
        error=item.error,
    )


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Инициализирует ONNX-модели при старте контейнера до приёма трафика."""
    logger.info(
        "Запуск nodus_ocr: det=%s rec=%s device=%s dpi=%d limit_side=%d threads=%d",
        config.det_model,
        config.rec_lang,
        config.device,
        config.pdf_dpi,
        config.limit_side_len,
        config.omp_threads,
    )
    await asyncio.to_thread(engine.initialize)
    logger.info("Модели nodus_ocr готовы к работе")
    yield


app = FastAPI(title="Nodus Local OCR", version="1.0.0", lifespan=lifespan)


@app.get("/health")
async def health() -> dict[str, object]:
    """Проверка здоровья контейнера для Docker healthcheck."""
    return {
        "status": "ok" if engine.ready else "starting",
        "ready": engine.ready,
        "device": config.device,
        "detModel": config.det_model,
        "recLang": config.rec_lang,
    }


@app.post("/v1/ocr/image", response_model=OcrResponse, dependencies=[Depends(_verify_auth)])
async def ocr_image(file: UploadFile = File(...)) -> OcrResponse:
    """Распознаёт одно изображение или многостраничный TIFF/HEIC."""
    started = time.perf_counter()
    data = await _read_bounded_upload(file, config.max_upload_bytes)

    def _process() -> list[OcrPageResult]:
        prepared_pages = open_image_pages(
            data,
            max_pages=config.max_pages_per_request,
            max_side=config.max_render_side,
            max_pixels=config.max_image_pixels,
        )
        results: list[OcrPageResult] = []
        for prepared in prepared_pages:
            try:
                results.append(engine.recognize_page(prepared))
            except Exception as exc:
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

    try:
        results = await asyncio.to_thread(_process)
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=413, detail="Изображение превышает допустимое разрешение") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Не удалось прочитать изображение: {type(exc).__name__}") from exc

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    return OcrResponse(
        totalPages=len(results),
        pages=[_to_payload(item) for item in results],
        elapsedMs=elapsed_ms,
    )


@app.post("/v1/ocr/pdf-pages", response_model=OcrResponse, dependencies=[Depends(_verify_auth)])
async def ocr_pdf_pages(
    file: UploadFile = File(...),
    pages: str = Form(...),
    dpi: int | None = Form(default=None),
) -> OcrResponse:
    """Рендерит и распознаёт только указанные страницы PDF-документа."""
    started = time.perf_counter()
    try:
        page_numbers = parse_pages_spec(pages, config.max_pages_per_request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    effective_dpi = config.pdf_dpi if dpi is None else max(100, min(400, dpi))
    data = await _read_bounded_upload(file, config.max_upload_bytes)
    if not data.startswith(b"%PDF-"):
        raise HTTPException(status_code=422, detail="Файл не является корректным PDF")

    def _process() -> tuple[int, list[OcrPageResult]]:
        total_pages, rendered = render_pdf_pages(
            data,
            page_numbers=page_numbers,
            dpi=effective_dpi,
            max_render_side=config.max_render_side,
        )
        results: list[OcrPageResult] = []
        for page_num, prepared, render_err in rendered:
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
                results.append(engine.recognize_page(prepared))
            except Exception as exc:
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

    try:
        total_pages, results = await asyncio.to_thread(_process)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Не удалось обработать PDF: {type(exc).__name__}") from exc

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    return OcrResponse(
        totalPages=total_pages,
        pages=[_to_payload(item) for item in results],
        elapsedMs=elapsed_ms,
    )
