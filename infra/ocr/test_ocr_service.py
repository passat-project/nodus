"""Unit-тесты локального OCR-сервиса (`infra/ocr`, #1246).

Проверяют парсер диапазонов страниц, реальную дедупликацию тайлов на стыке,
защиту от image-bomb ДО декодирования и fail-closed авторизацию `AUTH_TOKEN`.
"""

from __future__ import annotations

import io
import unittest

import numpy as np
from fastapi import HTTPException
from PIL import Image

from app import verify_auth_header
from tiling import clamp_image_size, iter_image_pages, parse_pages_spec, run_tiled_ocr


class TilingAndSecurityTests(unittest.TestCase):
    """Тесты парсинга страниц, ограничений изображений, тайлинга и fail-closed auth."""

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

    def test_iter_image_pages_supports_multipage_tiff(self) -> None:
        buf = io.BytesIO()
        frame1 = Image.new("RGB", (120, 80), color="white")
        frame2 = Image.new("RGB", (120, 80), color="black")
        frame1.save(buf, format="TIFF", save_all=True, append_images=[frame2])
        pages = [
            p.page
            for p in iter_image_pages(buf.getvalue(), max_pages=10, max_side=2000, max_pixels=10_000_000)
        ]
        self.assertEqual(pages, [1, 2])

    def test_iter_image_pages_rejects_decompression_bomb_before_decode(self) -> None:
        buf = io.BytesIO()
        Image.new("RGB", (500, 500), color="white").save(buf, format="PNG")
        with self.assertRaises(Image.DecompressionBombError):
            list(iter_image_pages(buf.getvalue(), max_pages=10, max_side=2000, max_pixels=100_000))

    def test_run_tiled_ocr_deduplicates_real_overlap_box(self) -> None:
        # 2 тайла: x0=0..1800 и x0=1200..3000; перекрытие x=1200..1800.
        # Текст с глобальным центром cx=1400 попадает в оба тайла (локально 1300..1500 и 100..300)
        # и обязан схлопнуться в ровно одну строку с наивысшей уверенностью.
        img = Image.new("RGB", (3000, 1000), color="white")
        call_idx = 0

        def fake_ocr(_arr: np.ndarray) -> tuple[list[list[list[float]]], list[str], list[float]]:
            nonlocal call_idx
            call_idx += 1
            if call_idx == 1:
                box = [[1300.0, 100.0], [1500.0, 100.0], [1500.0, 130.0], [1300.0, 130.0]]
                return [box], ["Шифр 72-18П-ПТ"], [0.91]
            box = [[100.0, 100.0], [300.0, 100.0], [300.0, 130.0], [100.0, 130.0]]
            return [box], ["Шифр 72-18П-ПТ"], [0.97]

        texts, scores = run_tiled_ocr(
            fake_ocr,
            img,
            tile_threshold=2000,
            tile_size=1800,
            overlap=200,
        )
        self.assertEqual(call_idx, 2)
        self.assertEqual(texts, ["Шифр 72-18П-ПТ"])
        self.assertAlmostEqual(scores[0], 0.97)

    def test_verify_auth_header_is_fail_closed(self) -> None:
        # Пустой AUTH_TOKEN без явного dev-флага обязан отклоняться 503 (fail-closed).
        with self.assertRaises(HTTPException) as ctx:
            verify_auth_header(None, "", allow_unauthenticated=False)
        self.assertEqual(ctx.exception.status_code, 503)

        # Явный dev-флаг разрешает пустой токен.
        verify_auth_header(None, "", allow_unauthenticated=True)

        # Неверный или отсутствующий Bearer — 401.
        with self.assertRaises(HTTPException) as ctx_missing:
            verify_auth_header(None, "secret-token", allow_unauthenticated=False)
        self.assertEqual(ctx_missing.exception.status_code, 401)

        with self.assertRaises(HTTPException) as ctx_wrong:
            verify_auth_header("Bearer wrong", "secret-token", allow_unauthenticated=False)
        self.assertEqual(ctx_wrong.exception.status_code, 401)

        # Валидный токен проходит.
        verify_auth_header("Bearer secret-token", "secret-token", allow_unauthenticated=False)


if __name__ == "__main__":
    unittest.main()
