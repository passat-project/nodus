"""Подготовка растровых изображений, потоковый рендер PDF-страниц и тайлинг (#1246).

Отвечает за безопасную распаковку JPG/PNG/WEBP/BMP/TIFF (включая многостраничные) и HEIC/HEIF
с защитой от image-bomb ДО декодирования, потоковый рендер по одной странице PDF через pypdfium2
(исключает накопление гигабайт PIL.Image в RAM) и разбор параметра `pages`.
"""

from __future__ import annotations

import io
import math
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Generator, Iterable, Iterator, Sequence

BinarySource = bytes | bytearray | memoryview | str | Path

import numpy as np
from PIL import Image, ImageOps, ImageSequence

try:
    import pypdfium2 as pdfium
except ImportError:  # pragma: no cover - на хосте без pdfium PDF-ветка не вызывается в unit-тестах
    pdfium = None

_HEIF_REGISTERED = False
try:
    import pillow_heif

    pillow_heif.register_heif_opener()
    _HEIF_REGISTERED = True
except Exception:
    # На хосте без pillow-heif сервис продолжает работать со стандартными форматами.
    pass

# Глобальный потолок пикселей Pillow синхронизирован с верхним порогом config.py (120M);
# фактический лимит `max_pixels` проверяется ДО декодирования каждого кадра (#1264).
DEFAULT_MAX_IMAGE_PIXELS = 120_000_000
Image.MAX_IMAGE_PIXELS = DEFAULT_MAX_IMAGE_PIXELS

# Белый список форматов декодеров Pillow (#1706, W17-01): ограничивает автодетект
# по magic-байтам только поддерживаемыми форматами сканов и исключает экзотические декодеры.
# HEIF добавляется только при реально зарегистрированном плагине (иначе Pillow кидает KeyError).
_BASE_IMAGE_FORMATS: tuple[str, ...] = ("JPEG", "PNG", "WEBP", "BMP", "TIFF")
ALLOWED_IMAGE_FORMATS: tuple[str, ...] = (
    (*_BASE_IMAGE_FORMATS, "HEIF") if _HEIF_REGISTERED else _BASE_IMAGE_FORMATS
)


@dataclass(frozen=True)
class PreparedPage:
    """Подготовленная к OCR страница растра с исходными метаданными размера."""

    page: int
    image: Image.Image
    width_pt: float | None = None
    height_pt: float | None = None


def is_system_error(exc: BaseException) -> bool:
    """Определяет системные сбои (OOM, TimeoutError, OSError с системным errno вроде ENOSPC/EIO),
    которые нельзя сворачивать в локальную ошибку страницы HTTP 200 — они должны уходить в HTTP 500."""
    if isinstance(exc, (MemoryError, TimeoutError)):
        return True
    return isinstance(exc, OSError) and exc.errno is not None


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
    data: BinarySource,
    max_pages: int,
    max_side: int,
    max_pixels: int,
    cancel_event: threading.Event | None = None,
) -> Iterator[PreparedPage]:
    """Потоково выдаёт по одному кадру изображения (включая TIFF/HEIC) и освобождает память.

    Принимает как путь ко временному файлу (`str`/`Path`, без удержания файла в RAM),
    так и байтовый буфер (`bytes`/`bytearray`/`memoryview`). Проверяет
    `frame.size[0] * frame.size[1] > max_pixels` ДО вызова `exif_transpose`/`convert`,
    что защищает от декомпрессионных бомб и для нативных декодеров (включая `libheif`).
    При срабатывании `cancel_event` прерывает итерацию кооперативно без исключения.
    """
    yielded = 0
    # Путь на диске открываем напрямую без копирования в BytesIO; буферы оборачиваем потоком.
    image_input = data if isinstance(data, (str, Path)) else io.BytesIO(data)
    with Image.open(image_input, formats=ALLOWED_IMAGE_FORMATS) as img:
        # Многокадровую обработку допускаем только для многостраничных сканов TIFF/HEIC (#1264);
        # анимированные WebP/GIF/PNG отдают только первый кадр.
        fmt = (img.format or "").upper()
        frame_limit = max_pages if fmt in ("TIFF", "HEIF", "HEIC") else 1
        for idx, frame in enumerate(ImageSequence.Iterator(img), start=1):
            if cancel_event is not None and cancel_event.is_set():
                return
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
    if yielded == 0 and not (cancel_event is not None and cancel_event.is_set()):
        raise ValueError("Файл изображения не содержит кадров")


# Глобальный mutex вокруг C-библиотеки PDFium: официальная документация pypdfium2
# запрещает одновременные вызовы любых функций PDFium из разных потоков (даже для разных
# документов — иначе SIGSEGV или повреждение памяти под нагрузкой, #1899).
_pdfium_lock = threading.Lock()


def count_pdf_pages(data: BinarySource) -> int:
    """Возвращает число страниц PDF через pypdfium2 без рендера и копирования буфера в RAM."""
    if pdfium is None:
        raise RuntimeError("Пакет pypdfium2 не установлен в текущем окружении")
    with _pdfium_lock:
        doc = pdfium.PdfDocument(data)
        try:
            return len(doc)
        finally:
            doc.close()


def extract_pdf_native_text(
    data: BinarySource,
    *,
    max_pages: int = 200,
    max_page_chars: int = 120_000,
    max_total_chars: int = 2_000_000,
    cancel_event: threading.Event | None = None,
) -> tuple[int, list[tuple[int, str]]]:
    """Постранично извлекает нативный текстовый слой PDF через pypdfium2 прямо с диска (#1899).

    Не рендерит страницы в растр и не держит PDF в RAM Node.js — безопасно работает с файлами 200–500 МБ.
    Все обращения к C-библиотеке PDFium сериализованы через `_pdfium_lock`, с отпусканием между
    страницами, чтобы не блокировать параллельные запросы `/v1/ocr/pdf-info` и `/v1/ocr/pdf-pages`.
    Возвращает `(total_pages, [(page_num_1_based, text), ...])`.
    """
    if pdfium is None:
        raise RuntimeError("Пакет pypdfium2 не установлен в текущем окружении")
    with _pdfium_lock:
        doc = pdfium.PdfDocument(data)
        try:
            total_pages = len(doc)
        except BaseException:
            doc.close()
            raise
    pages: list[tuple[int, str]] = []
    remaining_chars = max(1, int(max_total_chars))
    try:
        limit = min(total_pages, max(1, int(max_pages)))
        for idx in range(limit):
            if cancel_event is not None and cancel_event.is_set():
                break
            with _pdfium_lock:
                page = doc[idx]
                textpage = None
                try:
                    textpage = page.get_textpage()
                    raw = textpage.get_text_range() or ""
                finally:
                    if textpage is not None:
                        try:
                            textpage.close()
                        except Exception:
                            pass
                    try:
                        page.close()
                    except Exception:
                        pass
            cleaned = raw.strip()
            if len(cleaned) > max_page_chars:
                cleaned = cleaned[:max_page_chars]
            if len(cleaned) > remaining_chars:
                cleaned = cleaned[:remaining_chars]
            remaining_chars = max(0, remaining_chars - len(cleaned))
            pages.append((idx + 1, cleaned))
            if remaining_chars == 0:
                break
        return total_pages, pages
    finally:
        with _pdfium_lock:
            doc.close()


class _PdfPageIterator:
    """Итератор страниц PDF, гарантированно закрывающий `PdfDocument` при любом завершении.

    Решает ловушку Python-генераторов: `gen.close()` до первого `next()` не выполняет
    блок `finally` внутри тела генератора. Обёртка хранит ссылку на `doc` и закрывает
    его идемпотентно под `_pdfium_lock` при `close()`, `StopIteration` или любом исключении.
    """

    def __init__(
        self,
        doc: object,
        gen: Generator[tuple[int, PreparedPage | None, str | None], None, None],
    ) -> None:
        self._doc = doc
        self._gen = gen
        self._closed = False

    def __iter__(self) -> _PdfPageIterator:
        return self

    def __next__(self) -> tuple[int, PreparedPage | None, str | None]:
        if self._closed:
            raise StopIteration
        try:
            return next(self._gen)
        except BaseException:
            self.close()
            raise

    def close(self) -> None:
        """Закрывает внутренний генератор и нативный `PdfDocument` ровно один раз под `_pdfium_lock`."""
        if self._closed:
            return
        self._closed = True
        try:
            self._gen.close()
        finally:
            with _pdfium_lock:
                self._doc.close()  # type: ignore[attr-defined]


def iter_pdf_pages(
    data: BinarySource,
    page_numbers: Sequence[int],
    dpi: int,
    max_render_side: int,
    cancel_event: threading.Event | None = None,
) -> tuple[int, Iterator[tuple[int, PreparedPage | None, str | None]]]:
    """Потоково рендерит запрошенные страницы PDF по одной штуке (защита от OOM).

    Возвращает `(total_pages, iterator)`. Все вызовы PDFium защищены `_pdfium_lock`,
    который освобождается перед `yield` (на время ONNX-инференса).
    """
    if pdfium is None:
        raise RuntimeError("Пакет pypdfium2 не установлен в текущем окружении")
    with _pdfium_lock:
        doc = pdfium.PdfDocument(data)
        try:
            total_pages = len(doc)
        except BaseException:
            doc.close()
            raise

    def _gen() -> Generator[tuple[int, PreparedPage | None, str | None], None, None]:
        for page_num in page_numbers:
            if cancel_event is not None and cancel_event.is_set():
                break
            if page_num < 1 or page_num > total_pages:
                yield (page_num, None, f"Страница {page_num} вне диапазона 1..{total_pages}")
                continue
            pil_img = None
            w_pt = 0.0
            h_pt = 0.0
            render_error: str | None = None
            cancelled = False
            try:
                with _pdfium_lock:
                    page_obj = None
                    bitmap = None
                    raw_pil = None
                    try:
                        page_obj = doc[page_num - 1]
                        w_pt = float(page_obj.get_width())
                        h_pt = float(page_obj.get_height())
                        if not (math.isfinite(w_pt) and math.isfinite(h_pt) and w_pt > 0 and h_pt > 0):
                            render_error = "Некорректные размеры страницы PDF"
                        elif cancel_event is not None and cancel_event.is_set():
                            cancelled = True
                        else:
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
                    finally:
                        if raw_pil is not None:
                            raw_pil.close()
                        if bitmap is not None:
                            bitmap.close()
                        if page_obj is not None:
                            page_obj.close()
                if cancelled:
                    break
                if render_error is not None:
                    yield (page_num, None, render_error)
                    continue
                assert pil_img is not None
                yield (
                    page_num,
                    PreparedPage(page=page_num, image=pil_img, width_pt=w_pt, height_pt=h_pt),
                    None,
                )
            except Exception as exc:
                if is_system_error(exc):
                    raise
                yield (page_num, None, f"Ошибка рендера страницы: {type(exc).__name__}")
            finally:
                if pil_img is not None:
                    pil_img.close()
                    page_obj.close()

    return total_pages, _PdfPageIterator(doc, _gen())


def run_tiled_ocr(
    ocr_fn: Callable[[np.ndarray], tuple[list[list[list[float]]], list[str], list[float]]],
    img: Image.Image,
    tile_threshold: int,
    tile_size: int,
    overlap: int,
    cancel_event: threading.Event | None = None,
) -> tuple[list[str], list[float]]:
    """Выполняет OCR по сетке перекрывающихся тайлов для сверхбольших изображений.

    При установленном `cancel_event` кооперативно прерывает обработку до запуска
    следующего тайла, чтобы поток быстро освободил семафор и временный файл.
    """
    if cancel_event is not None and cancel_event.is_set():
        return [], []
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
            if cancel_event is not None and cancel_event.is_set():
                return [], []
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
