"""Unit-тесты локального OCR-сервиса (`infra/ocr`, #1246).

Проверяют парсер диапазонов страниц, реальную дедупликацию тайлов на стыке,
защиту от image-bomb ДО декодирования и fail-closed авторизацию `AUTH_TOKEN`.
"""

from __future__ import annotations

import asyncio
import io
from types import SimpleNamespace
import unittest

import numpy as np
from fastapi import HTTPException
from PIL import Image

import app as ocr_app
from app import verify_auth_header
from config import load_config
from engine import OcrEngine
from tiling import PreparedPage, clamp_image_size, iter_image_pages, parse_pages_spec, run_tiled_ocr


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

    def test_iter_image_pages_limits_animated_webp_to_single_frame(self) -> None:
        """Анимированный WebP (не TIFF/HEIC) должен отдавать только первый кадр (#1264)."""
        buf = io.BytesIO()
        frame1 = Image.new("RGB", (120, 80), color="white")
        frame2 = Image.new("RGB", (120, 80), color="red")
        frame3 = Image.new("RGB", (120, 80), color="blue")
        frame1.save(buf, format="WEBP", save_all=True, append_images=[frame2, frame3])
        pages = [
            p.page
            for p in iter_image_pages(buf.getvalue(), max_pages=10, max_side=2000, max_pixels=10_000_000)
        ]
        self.assertEqual(pages, [1])

    def test_health_returns_503_before_ready_and_200_after(self) -> None:
        """Эндпоинт /health обязан возвращать 503 до загрузки ONNX-моделей и 200 после (#1264)."""
        prev_ready = ocr_app.engine._ready
        try:
            ocr_app.engine._ready = False
            resp_starting = asyncio.run(ocr_app.health())
            self.assertEqual(resp_starting.status_code, 503)

            ocr_app.engine._ready = True
            resp_ok = asyncio.run(ocr_app.health())
            self.assertEqual(resp_ok.status_code, 200)
        finally:
            ocr_app.engine._ready = prev_ready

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


class _StatefulFakeRapidOcr:
    """Stateful-имитация `RapidOCR.__call__` (rapidocr==3.10.0 `update_params`).

    Запоминает переданные не-None флаги `use_det`/`use_cls`/`use_rec` прямо на
    экземпляре — как реальный синглтон RapidOCR. Если последующий полный OCR не
    передаст `use_rec=True` явно, распознавание (`txts`) останется отключённым.
    """

    def __init__(
        self,
        boxes_by_call: list[list[list[list[float]]]],
        txts: list[str] | None = None,
        scores: list[float] | None = None,
    ) -> None:
        self.use_det = True
        self.use_cls = False
        self.use_rec = True
        self.calls: list[tuple[tuple[int, ...], dict[str, object]]] = []
        self._boxes_by_call = boxes_by_call
        self._txts = txts or ["Договор подряда № 12-45"]
        self._scores = scores or [0.94]

    def __call__(
        self,
        arr: np.ndarray,
        *,
        use_det: bool | None = None,
        use_cls: bool | None = None,
        use_rec: bool | None = None,
    ) -> SimpleNamespace:
        kwargs: dict[str, object] = {}
        if use_det is not None:
            self.use_det = use_det
            kwargs["use_det"] = use_det
        if use_cls is not None:
            self.use_cls = use_cls
            kwargs["use_cls"] = use_cls
        if use_rec is not None:
            self.use_rec = use_rec
            kwargs["use_rec"] = use_rec
        idx = len(self.calls)
        self.calls.append((arr.shape, kwargs))
        boxes = self._boxes_by_call[min(idx, len(self._boxes_by_call) - 1)]
        if not self.use_rec:
            return SimpleNamespace(boxes=boxes, txts=None, scores=None)
        return SimpleNamespace(boxes=boxes, txts=self._txts, scores=self._scores)


class PrefilterDetOnlyTests(unittest.TestCase):
    """Тесты быстрого det-only префильтра картинок из чатов (#1250)."""

    def _build_engine(self, fake_ocr: object) -> OcrEngine:
        """Создаёт готовый OcrEngine с подменённым детектором без загрузки ONNX."""
        cfg = load_config()
        eng = OcrEngine(cfg)
        eng._ocr = fake_ocr  # type: ignore[assignment]
        eng._ori = None
        eng._ready = True
        return eng

    def test_prefilter_skips_image_with_less_than_two_text_boxes(self) -> None:
        """Фото стройки / мем с < 2 боксами отсекаются на det-only без запуска rec."""
        one_box = [[[10.0, 10.0], [50.0, 10.0], [50.0, 30.0], [10.0, 30.0]]]
        fake = _StatefulFakeRapidOcr([one_box])
        eng = self._build_engine(fake)
        img = Image.new("RGB", (1920, 1080), color="gray")
        result = eng.recognize_page(PreparedPage(page=1, image=img), prefilter=True)

        self.assertTrue(result.skipped)
        self.assertEqual(result.text, "")
        self.assertEqual(result.confidence, 0.0)
        self.assertIsNone(result.error)
        # Ровно один вызов: det-only на уменьшенной копии <= 640px, rec не вызывался.
        self.assertEqual(len(fake.calls), 1)
        shape, kwargs = fake.calls[0]
        self.assertLessEqual(max(shape[0], shape[1]), 640)
        self.assertEqual(kwargs, {"use_det": True, "use_cls": False, "use_rec": False})

    def test_prefilter_runs_full_ocr_when_two_or_more_boxes_found(self) -> None:
        """Скриншот документа с >= 2 текстовыми боксами проходит на полный OCR (use_rec восстановлен)."""
        two_boxes = [
            [[10.0, 10.0], [100.0, 10.0], [100.0, 30.0], [10.0, 30.0]],
            [[10.0, 40.0], [120.0, 40.0], [120.0, 60.0], [10.0, 60.0]],
        ]
        fake = _StatefulFakeRapidOcr([two_boxes, two_boxes])
        eng = self._build_engine(fake)
        img = Image.new("RGB", (1200, 800), color="white")
        result = eng.recognize_page(PreparedPage(page=1, image=img), prefilter=True)

        self.assertFalse(result.skipped)
        self.assertEqual(result.text, "Договор подряда № 12-45")
        self.assertAlmostEqual(result.confidence, 0.94)
        self.assertEqual(len(fake.calls), 2)
        self.assertEqual(fake.calls[0][1], {"use_det": True, "use_cls": False, "use_rec": False})
        self.assertEqual(
            fake.calls[1][1],
            {"use_det": True, "use_cls": eng.config.use_line_cls, "use_rec": True},
        )
        self.assertTrue(fake.use_rec)

    def test_subsequent_normal_ocr_recovers_after_skipped_prefilter(self) -> None:
        """После отсечённой картинки (use_rec=False) обычный OCR писем/БЗ продолжает работать."""
        one_box = [[[10.0, 10.0], [50.0, 10.0], [50.0, 30.0], [10.0, 30.0]]]
        fake = _StatefulFakeRapidOcr(
            [one_box, one_box],
            txts=["Входящее письмо № 412"],
            scores=[0.96],
        )
        eng = self._build_engine(fake)
        img = Image.new("RGB", (1000, 800), color="white")

        skipped_res = eng.recognize_page(PreparedPage(page=1, image=img), prefilter=True)
        self.assertTrue(skipped_res.skipped)
        self.assertFalse(fake.use_rec)

        letter_res = eng.recognize_page(PreparedPage(page=1, image=img), prefilter=False)
        self.assertFalse(letter_res.skipped)
        self.assertEqual(letter_res.text, "Входящее письмо № 412")
        self.assertAlmostEqual(letter_res.confidence, 0.96)
        self.assertTrue(fake.use_rec)

    def test_text_presence_only_never_runs_rec(self) -> None:
        """Флаг text_presence_only проверяет только наличие боксов и не запускает rec."""
        two_boxes = [
            [[0.0, 0.0], [50.0, 0.0], [50.0, 20.0], [0.0, 20.0]],
            [[0.0, 30.0], [50.0, 30.0], [50.0, 50.0], [0.0, 50.0]],
        ]
        fake = _StatefulFakeRapidOcr([two_boxes])
        eng = self._build_engine(fake)
        img = Image.new("RGB", (800, 600), color="white")
        result = eng.recognize_page(PreparedPage(page=1, image=img), text_presence_only=True)

        self.assertFalse(result.skipped)
        self.assertEqual(result.text, "")
        self.assertEqual(len(fake.calls), 1)
        self.assertEqual(fake.calls[0][1], {"use_det": True, "use_cls": False, "use_rec": False})


if __name__ == "__main__":
    unittest.main()
