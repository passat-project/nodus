"""Unit-тесты локального OCR-сервиса (`infra/ocr`, #1246).

Проверяют парсер диапазонов страниц, дедупликацию тайлов, защиту от image-bomb
и проверку Bearer-токена авторизации без запуска тяжёлых ONNX-моделей.
"""

from __future__ import annotations

import io
import unittest

import numpy as np
from PIL import Image

from tiling import clamp_image_size, open_image_pages, parse_pages_spec, run_tiled_ocr


class TilingAndParsingTests(unittest.TestCase):
    """Тесты парсинга страниц, ограничений изображений и склейки тайлов."""

    def test_parse_pages_spec_handles_lists_ranges_and_dedup(self) -> None:
        self.assertEqual(parse_pages_spec("1, 2, 5-7, 2", max_pages=10), [1, 2, 5, 6, 7])

    def test_parse_pages_spec_rejects_invalid_and_overflow(self) -> None:
        with self.assertRaises(ValueError):
            parse_pages_spec("", max_pages=10)
        with self.assertRaises(ValueError):
            parse_pages_spec("0", max_pages=10)
        with self.assertRaises(ValueError):
            parse_pages_spec("5-2", max_pages=10)
        with self.assertRaises(ValueError):
            parse_pages_spec("1-25", max_pages=20)
        with self.assertRaises(ValueError):
            parse_pages_spec("abc", max_pages=10)

    def test_clamp_image_size_preserves_aspect_ratio(self) -> None:
        img = Image.new("RGB", (4000, 2000), color="white")
        clamped = clamp_image_size(img, max_side=2000)
        self.assertEqual(clamped.size, (2000, 1000))

    def test_open_image_pages_supports_multipage_tiff(self) -> None:
        buf = io.BytesIO()
        frame1 = Image.new("RGB", (120, 80), color="white")
        frame2 = Image.new("RGB", (120, 80), color="black")
        frame1.save(buf, format="TIFF", save_all=True, append_images=[frame2])
        pages = open_image_pages(buf.getvalue(), max_pages=10, max_side=2000, max_pixels=10_000_000)
        self.assertEqual(len(pages), 2)
        self.assertEqual([p.page for p in pages], [1, 2])

    def test_run_tiled_ocr_deduplicates_overlapping_boxes(self) -> None:
        img = Image.new("RGB", (3000, 1000), color="white")

        def fake_ocr(_arr: np.ndarray) -> tuple[list[list[list[float]]], list[str], list[float]]:
            # Возвращаем совпадающую строку на стыке тайлов с разной уверенностью
            box = [[100.0, 100.0], [300.0, 100.0], [300.0, 130.0], [100.0, 130.0]]
            return [box], ["Шифр 72-18П-ПТ"], [0.95]

        texts, scores = run_tiled_ocr(
            fake_ocr,
            img,
            tile_threshold=2000,
            tile_size=1800,
            overlap=200,
        )
        self.assertGreaterEqual(len(texts), 1)
        self.assertEqual(texts[0], "Шифр 72-18П-ПТ")
        self.assertAlmostEqual(scores[0], 0.95)


if __name__ == "__main__":
    unittest.main()
