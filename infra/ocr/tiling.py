"""Подготовка растровых изображений, потоковый рендер PDF-страниц и тайлинг (#1246).

Отвечает за безопасную распаковку JPG/PNG/WEBP/BMP/TIFF (включая многостраничные) и HEIC/HEIF
с защитой от image-bomb ДО декодирования, потоковый рендер по одной странице PDF через pypdfium2
(исключает накопление гигабайт PIL.Image в RAM) и разбор параметра `pages`.
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass
from typing import Callable, Iterable, Iterator, Sequence

import numpy as np
from PIL import Image, ImageOps, ImageSequence

try:
    import pypdfium2 as pdfium
except ImportError:  # pragma: no cover - на хосте без pdfium PDF-ветка не вызывается в unit-тестах
    pdfium = None

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:
    # На хосте без pillow-heif сервис продолжает работать со стандартными форматами.
    pass

# Глобальный потолок пикселей Pillow синхронизирован с верхним порогом config.py (120M);
# фактический лимит `max_pixels` проверяется ДО декодирования каждого кадра (#1264).
DEFAULT_MAX_IMAGE_PIXELS = 120_000_000
Image.MAX_IMAGE_PIXELS = DEFAULT_MAX_IMAGE_PIXELS


@dataclass(frozen=True)
class PreparedPage:
    """Подготовленная к OCR страница растра с исходными метаданными размера."""

    page: int
    image: Image.Image
    width_pt: float | None = None
    height_pt: float | None = None


def parse_pages_spec(raw: str, max_pages: int) -> list[int]:
    """Разбирает строку номеров страниц (1-based), например `'1,2,5-7'`, без дубликатов."""
    if not raw or not raw.strip():
        raise ValueError("Параметр pages не может быть пустым")
    result: list[int] = []
    seen: set[int] = set()
    for token in raw.split(","):
        part = token.strip()
        if not part:
            continue
        if "-" in part:
            bounds = part.split("-", 1)
            if len(bounds) != 2 or not bounds[0].isdigit() or not bounds[1].isdigit():
                raise ValueError(f"Некорректный диапазон страниц: {part!r}")
            start, end = int(bounds[0]), int(bounds[1])
            if start < 1 or end < start or (end - start + 1) > max_pages:
                raise ValueError(f"Недопустимый диапазон страниц: {part!r}")
            items: Iterable[int] = range(start, end + 1)
        else:
            if not part.isdigit():
                raise ValueError(f"Некорректный номер страницы: {part!r}")
            num = int(part)
            if num < 1:
                raise ValueError(f"Номер страницы должен быть >= 1: {num}")
            items = (num,)
        for num in items:
            if num not in seen:
                seen.add(num)
                result.append(num)
                if len(result) > max_pages:
                    raise ValueError(f"Слишком много страниц за один запрос (максимум {max_pages})")
    if not result:
        raise ValueError("Не указано ни одной валидной страницы")
    return result


def clamp_image_size(img: Image.Image, max_side: int) -> Image.Image:
    """Пропорционально уменьшает слишком большое изображение до max_side по длинной стороне."""
    w, h = img.size
    longest = max(w, h)
    if longest <= max_side:
        return img
    ratio = max_side / float(longest)
    new_size = (max(1, int(round(w * ratio))), max(1, int(round(h * ratio))))
    return img.resize(new_size, Image.Resampling.LANCZOS)


def iter_image_pages(
    data: bytes,
    max_pages: int,
    max_side: int,
    max_pixels: int,
) -> Iterator[PreparedPage]:
    """Потоково выдаёт по одному кадру изображения (включая TIFF/HEIC) и освобождает память.

    Проверяет `frame.size[0] * frame.size[1] > max_pixels` ДО вызова `exif_transpose`/`convert`,
    что защищает от декомпрессионных бомб и для нативных декодеров (включая `libheif`).
    """
    yielded = 0
    with Image.open(io.BytesIO(data)) as img:
        # Многокадровую обработку допускаем только для многостраничных сканов TIFF/HEIC (#1264);
        # анимированные WebP/GIF/PNG отдают только первый кадр.
        fmt = (img.format or "").upper()
        frame_limit = max_pages if fmt in ("TIFF", "HEIF", "HEIC") else 1
        for idx, frame in enumerate(ImageSequence.Iterator(img), start=1):
            if idx > frame_limit:
                break
            w, h = frame.size
            if w <= 0 or h <= 0 or (w * h) > max_pixels:
                raise Image.DecompressionBombError(
                    f"Изображение {w}x{h} превышает лимит {max_pixels} пикселей"
                )
            transposed = ImageOps.exif_transpose(frame)
            rgb = None
            try:
                rgb = transposed.convert("RGB")
                if transposed is not frame and transposed is not rgb:
                    transposed.close()
                    transposed = None
                clamped = clamp_image_size(rgb, max_side)
                if clamped is not rgb:
                    rgb.close()
                    rgb = clamped
                yielded += 1
                yield PreparedPage(page=idx, image=rgb)
            finally:
                if rgb is not None:
                    rgb.close()
                if transposed is not None and transposed is not frame and transposed is not rgb:
                    transposed.close()
    if yielded == 0:
        raise ValueError("Файл изображения не содержит кадров")


def iter_pdf_pages(
    data: bytes,
    page_numbers: Sequence[int],
    dpi: int,
    max_render_side: int,
) -> tuple[int, Iterator[tuple[int, PreparedPage | None, str | None]]]:
    """Потоково рендерит запрошенные страницы PDF по одной штуке (защита от OOM).

    Возвращает `(total_pages, iterator)`. Каждый `PIL.Image` закрывается сразу после
    шага итерации; `doc.close()` гарантированно вызывается в `finally` генератора.
    """
    if pdfium is None:
        raise RuntimeError("Пакет pypdfium2 не установлен в текущем окружении")
    doc = pdfium.PdfDocument(data)
    try:
        total_pages = len(doc)
    except Exception:
        doc.close()
        raise

    def _gen() -> Iterator[tuple[int, PreparedPage | None, str | None]]:
        try:
            for page_num in page_numbers:
                if page_num < 1 or page_num > total_pages:
                    yield (page_num, None, f"Страница {page_num} вне диапазона 1..{total_pages}")
                    continue
                page_obj = None
                bitmap = None
                raw_pil = None
                pil_img = None
                try:
                    page_obj = doc[page_num - 1]
                    w_pt = float(page_obj.get_width())
                    h_pt = float(page_obj.get_height())
                    if not (math.isfinite(w_pt) and math.isfinite(h_pt) and w_pt > 0 and h_pt > 0):
                        yield (page_num, None, "Некорректные размеры страницы PDF")
                        continue
                    scale = dpi / 72.0
                    max_dim = max(w_pt, h_pt) * scale
                    if max_dim > max_render_side:
                        scale = max_render_side / max(w_pt, h_pt)
                    bitmap = page_obj.render(scale=scale)
                    raw_pil = bitmap.to_pil()
                    pil_img = raw_pil.convert("RGB")
                    if raw_pil is not pil_img:
                        raw_pil.close()
                    raw_pil = None
                    # Освобождаем нативный RGBA-буфер pypdfium2 (~70 МБ на A4) и page_obj ДО yield,
                    # чтобы они не держали RAM на время ONNX-инференса (#1264).
                    bitmap.close()
                    bitmap = None
                    page_obj.close()
                    page_obj = None
                    yield (
                        page_num,
                        PreparedPage(page=page_num, image=pil_img, width_pt=w_pt, height_pt=h_pt),
                        None,
                    )
                except Exception as exc:
                    yield (page_num, None, f"Ошибка рендера страницы: {type(exc).__name__}")
                finally:
                    if pil_img is not None:
                        pil_img.close()
                    if raw_pil is not None:
                        raw_pil.close()
                    if bitmap is not None:
                        bitmap.close()
                    if page_obj is not None:
                        page_obj.close()
        finally:
            doc.close()

    return total_pages, _gen()


def run_tiled_ocr(
    ocr_fn: Callable[[np.ndarray], tuple[list[list[list[float]]], list[str], list[float]]],
    img: Image.Image,
    tile_threshold: int,
    tile_size: int,
    overlap: int,
) -> tuple[list[str], list[float]]:
    """Выполняет OCR по сетке перекрывающихся тайлов для сверхбольших изображений."""
    w, h = img.size
    if max(w, h) <= tile_threshold:
        _, texts, scores = ocr_fn(np.array(img))
        return texts, scores

    cols = max(1, math.ceil((w - overlap) / max(1, tile_size - overlap)))
    rows = max(1, math.ceil((h - overlap) / max(1, tile_size - overlap)))
    step_x = (w - tile_size) / (cols - 1) if cols > 1 else 0.0
    step_y = (h - tile_size) / (rows - 1) if rows > 1 else 0.0

    items: list[tuple[float, float, str, float]] = []
    for r in range(rows):
        for c in range(cols):
            x0 = int(round(c * step_x))
            y0 = int(round(r * step_y))
            x1 = min(w, x0 + tile_size)
            y1 = min(h, y0 + tile_size)
            crop = img.crop((x0, y0, x1, y1))
            try:
                boxes, texts, scores = ocr_fn(np.array(crop))
            finally:
                crop.close()
            for box, txt, score in zip(boxes, texts, scores):
                clean = txt.strip()
                if not clean:
                    continue
                cx = sum(pt[0] for pt in box) / max(1, len(box)) + x0
                cy = sum(pt[1] for pt in box) / max(1, len(box)) + y0
                items.append((cx, cy, clean, float(score)))

    # Дедупликация перекрывающихся строк на стыках тайлов: приоритет у более уверенных.
    deduped: list[tuple[float, float, str, float]] = []
    for cx, cy, txt, score in sorted(items, key=lambda item: -item[3]):
        duplicate = False
        for dcx, dcy, dtxt, _ in deduped:
            if abs(cx - dcx) < 80 and abs(cy - dcy) < 40 and (txt == dtxt or txt in dtxt or dtxt in txt):
                duplicate = True
                break
        if not duplicate:
            deduped.append((cx, cy, txt, score))

    # Естественный порядок чтения: сверху вниз (с группировкой по строке), слева направо.
    deduped.sort(key=lambda item: (round(item[1] / 35.0), item[0]))
    return [item[2] for item in deduped], [item[3] for item in deduped]
