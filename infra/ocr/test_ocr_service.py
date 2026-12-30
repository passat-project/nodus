"""Unit-тесты локального OCR-сервиса (`infra/ocr`, #1246).

Проверяют парсер диапазонов страниц, реальную дедупликацию тайлов на стыке,
защиту от image-bomb ДО декодирования и fail-closed авторизацию `AUTH_TOKEN`.
"""

from __future__ import annotations

import asyncio
import errno
import io
import json
import os
import struct
import tempfile
import threading
import zlib
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

import numpy as np
from fastapi import HTTPException, Request, UploadFile
from PIL import Image, UnidentifiedImageError

import app as ocr_app
from app import verify_auth_header
from config import load_config
from engine import OcrCancelledError, OcrEngine
import run as ocr_run
from tiling import (
    PreparedPage,
    clamp_image_size,
    count_pdf_pages,
    iter_image_pages,
    iter_pdf_pages,
    parse_pages_spec,
    run_tiled_ocr,
)


def _make_multipart_request(
    file_bytes: bytes,
    fields: dict[str, str] | None = None,
    *,
    filename: str = "file.bin",
    path: str = "/v1/ocr/image",
    disconnect_event: asyncio.Event | None = None,
    extra_headers: list[tuple[bytes, bytes]] | None = None,
) -> Request:
    """Собирает реальный Starlette Request с multipart/form-data для тестов без двойной буферизации."""
    boundary = "----nodus-test-boundary-7f3a"
    parts: list[bytes] = []
    for name, value in (fields or {}).items():
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
            f"{value}\r\n".encode("utf-8")
        )
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n".encode("utf-8")
        + file_bytes
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)

    sent_body = False

    async def _receive() -> dict[str, object]:
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": body, "more_body": False}
        if disconnect_event is not None:
            await disconnect_event.wait()
            return {"type": "http.disconnect"}
        # Имитируем живое открытое соединение после чтения тела.
        await asyncio.sleep(3600)
        return {"type": "http.disconnect"}

    headers = [
        (b"content-type", f"multipart/form-data; boundary={boundary}".encode("ascii")),
        (b"content-length", str(len(body)).encode("ascii")),
    ]
    if extra_headers:
        headers.extend(extra_headers)
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": headers,
    }
    return Request(scope, _receive)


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
        """Эндпоинт /health обязан возвращать 503 до загрузки ONNX-моделей и 200 после (#1264, #1499)."""
        prev_ready = ocr_app.engine._ready
        try:
            ocr_app.engine._ready = False
            resp_starting = asyncio.run(ocr_app.health())
            self.assertEqual(resp_starting.status_code, 503)

            ocr_app.engine._ready = True
            resp_ok = asyncio.run(ocr_app.health())
            self.assertEqual(resp_ok.status_code, 200)
            body = json.loads(resp_ok.body.decode("utf-8"))
            self.assertEqual(body["workers"], ocr_app.config.workers)
        finally:
            ocr_app.engine._ready = prev_ready

    def test_load_config_workers_default_clamping_and_validation(self) -> None:
        """OCR_WORKERS по умолчанию 1, ограничивается диапазоном 1..4 и отклоняет нечисловые строки (#1499)."""
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(load_config().workers, 1)
        with patch.dict(os.environ, {"OCR_WORKERS": "3"}, clear=True):
            self.assertEqual(load_config().workers, 3)
        with patch.dict(os.environ, {"OCR_WORKERS": "0"}, clear=True):
            self.assertEqual(load_config().workers, 1)
        with patch.dict(os.environ, {"OCR_WORKERS": "16"}, clear=True):
            self.assertEqual(load_config().workers, 4)
        with patch.dict(os.environ, {"OCR_WORKERS": "two"}, clear=True):
            with self.assertRaises(ValueError):
                load_config()

    def test_run_entrypoint_builds_uvicorn_kwargs_and_validates_before_spawn(self) -> None:
        """Entrypoint run.py передаёт строковый app:app, workers и валидирует env до старта Uvicorn (#1499)."""
        calls: list[dict[str, object]] = []
        fake_uvicorn = SimpleNamespace(run=lambda **kwargs: calls.append(kwargs))

        with patch.dict(os.environ, {"HOST": "127.0.0.1", "PORT": "9010", "OCR_WORKERS": "3"}, clear=True):
            cfg = load_config()
            kwargs = ocr_run.build_uvicorn_kwargs(cfg)
            self.assertEqual(kwargs["app"], "app:app")
            self.assertEqual(kwargs["host"], "127.0.0.1")
            self.assertEqual(kwargs["port"], 9010)
            self.assertEqual(kwargs["workers"], 3)
            self.assertEqual(kwargs["timeout_graceful_shutdown"], ocr_run.DEFAULT_GRACEFUL_SHUTDOWN_SEC)

            with patch.object(ocr_run, "uvicorn", fake_uvicorn):
                ocr_run.main()

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["workers"], 3)

        # Невалидное значение OCR_WORKERS должно падать до вызова uvicorn.run.
        with patch.dict(os.environ, {"OCR_WORKERS": "bad"}, clear=True):
            with patch.object(ocr_run, "uvicorn", fake_uvicorn):
                with self.assertRaises(ValueError):
                    ocr_run.main()
        self.assertEqual(len(calls), 1)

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

    def test_iter_image_pages_accepts_temp_file_path(self) -> None:
        """iter_image_pages открывает изображение напрямую по пути файла на диске без BytesIO-копии."""
        fd, tmp_path = tempfile.mkstemp(prefix="nodus-test-", suffix=".png")
        os.close(fd)
        try:
            Image.new("RGB", (100, 60), color="white").save(tmp_path, format="PNG")
            pages = [
                p.page
                for p in iter_image_pages(tmp_path, max_pages=5, max_side=2000, max_pixels=10_000_000)
            ]
            self.assertEqual(pages, [1])
        finally:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)

    def test_spool_bounded_upload_streams_to_disk_and_enforces_limits(self) -> None:
        """_spool_bounded_upload спулит загрузку на диск без bytes(buf) и удаляет файл при ошибке."""
        payload = b"%PDF-1.7\n" + (b"x" * 1024)
        upload = UploadFile(file=io.BytesIO(payload), filename="big.pdf")
        tmp_path, head = asyncio.run(ocr_app._spool_bounded_upload(upload, max_bytes=4096, suffix=".pdf"))
        try:
            self.assertTrue(os.path.exists(tmp_path))
            self.assertEqual(head, payload[:1024])
            with open(tmp_path, "rb") as fh:
                self.assertEqual(fh.read(), payload)
        finally:
            ocr_app._remove_temp_file(tmp_path)
            self.assertFalse(os.path.exists(tmp_path))

        # Превышение лимита размера → 413.
        too_big = UploadFile(file=io.BytesIO(b"a" * 2048), filename="huge.pdf")
        with self.assertRaises(HTTPException) as ctx_413:
            asyncio.run(ocr_app._spool_bounded_upload(too_big, max_bytes=1024, suffix=".pdf"))
        self.assertEqual(ctx_413.exception.status_code, 413)

        # Пустой файл → 400.
        empty = UploadFile(file=io.BytesIO(b""), filename="empty.pdf")
        with self.assertRaises(HTTPException) as ctx_400:
            asyncio.run(ocr_app._spool_bounded_upload(empty, max_bytes=1024, suffix=".pdf"))
        self.assertEqual(ctx_400.exception.status_code, 400)

    def test_count_pdf_pages_opens_source_and_closes_document(self) -> None:
        """count_pdf_pages читает len(doc) из pypdfium2 и гарантированно вызывает doc.close()."""
        closed = False

        class FakeDoc:
            def __init__(self, source: object) -> None:
                self.source = source

            def __len__(self) -> int:
                return 42

            def close(self) -> None:
                nonlocal closed
                closed = True

        fake_pdfium = SimpleNamespace(PdfDocument=FakeDoc)
        with patch("tiling.pdfium", fake_pdfium):
            self.assertEqual(count_pdf_pages("/tmp/sample.pdf"), 42)
        self.assertTrue(closed)

    def test_pdf_info_endpoint_returns_pages_cleans_tempfile_and_bypasses_ocr_semaphore(self) -> None:
        """/v1/ocr/pdf-info возвращает totalPages, удаляет temp-файл и не ждёт тяжёлый ocr_semaphore."""
        seen_paths: list[str] = []

        def fake_count(path: str) -> int:
            seen_paths.append(path)
            self.assertTrue(os.path.exists(path))
            return 17

        async def _run() -> ocr_app.PdfInfoResponse:
            # Удерживаем тяжёлый ocr_semaphore — лёгкий pdf-info не должен заблокироваться.
            async with ocr_app.ocr_semaphore:
                req = _make_multipart_request(b"%PDF-1.7\nbody", filename="scan.pdf", path="/v1/ocr/pdf-info")
                with patch.object(ocr_app, "count_pdf_pages", side_effect=fake_count):
                    resp = await asyncio.wait_for(ocr_app.ocr_pdf_info(req), timeout=2.0)
                    assert isinstance(resp, ocr_app.PdfInfoResponse)
                    return resp

        resp = asyncio.run(_run())
        self.assertEqual(resp.totalPages, 17)
        self.assertEqual(len(seen_paths), 1)
        self.assertFalse(os.path.exists(seen_paths[0]))

        # Не-PDF отклоняется с 422.
        bad_req = _make_multipart_request(b"not-a-pdf", filename="fake.pdf", path="/v1/ocr/pdf-info")
        with self.assertRaises(HTTPException) as ctx_422:
            asyncio.run(ocr_app.ocr_pdf_info(bad_req))
        self.assertEqual(ctx_422.exception.status_code, 422)

        # Зарегистрированы оба пути: канонический /v1/ocr/pdf-info и алиас /ocr/pdf-info.
        routes = {getattr(route, "path", "") for route in ocr_app.app.routes}
        self.assertIn("/v1/ocr/pdf-info", routes)
        self.assertIn("/ocr/pdf-info", routes)

    def test_spool_bounded_upload_cleans_tempfile_on_cancelled_error(self) -> None:
        """Отмена корутины (asyncio.CancelledError) во время чтения не оставляет temp-файл на диске."""
        created_paths: list[str] = []
        orig_mkstemp = tempfile.mkstemp

        def track_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
            fd, path = orig_mkstemp(*args, **kwargs)  # type: ignore[arg-type]
            created_paths.append(path)
            return fd, path

        class CancellingUpload:
            """Фейковый UploadFile, генерирующий CancelledError после первого чанка."""

            def __init__(self) -> None:
                self.calls = 0
                self.closed = False

            async def read(self, _size: int = -1) -> bytes:
                self.calls += 1
                if self.calls == 1:
                    return b"%PDF-1.7\nchunk"
                raise asyncio.CancelledError()

            async def close(self) -> None:
                self.closed = True

        upload = CancellingUpload()
        with patch("http_helpers.tempfile.mkstemp", side_effect=track_mkstemp):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(ocr_app._spool_bounded_upload(upload, max_bytes=4096, suffix=".pdf"))  # type: ignore[arg-type]
        self.assertEqual(len(created_paths), 1)
        self.assertFalse(os.path.exists(created_paths[0]))
        self.assertTrue(upload.closed)

    def test_spool_bounded_upload_closes_fd_if_fdopen_fails(self) -> None:
        """Сбой os.fdopen закрывает сырой fd и удаляет созданный temp-файл."""
        created_paths: list[str] = []
        closed_fds: list[int] = []
        orig_mkstemp = tempfile.mkstemp
        orig_close = os.close

        def track_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
            fd, path = orig_mkstemp(*args, **kwargs)  # type: ignore[arg-type]
            created_paths.append(path)
            return fd, path

        def track_close(fd: int) -> None:
            closed_fds.append(fd)
            orig_close(fd)

        upload = UploadFile(file=io.BytesIO(b"%PDF-1.7\n"), filename="fail.pdf")
        with (
            patch("http_helpers.tempfile.mkstemp", side_effect=track_mkstemp),
            patch("http_helpers.os.fdopen", side_effect=OSError("fdopen failed")),
            patch("http_helpers.os.close", side_effect=track_close),
        ):
            with self.assertRaises(OSError):
                asyncio.run(ocr_app._spool_bounded_upload(upload, max_bytes=4096, suffix=".pdf"))
        self.assertEqual(len(closed_fds), 1)
        self.assertEqual(len(created_paths), 1)
        self.assertFalse(os.path.exists(created_paths[0]))

    def test_pdf_header_accepted_within_first_1024_bytes_and_rejected_after(self) -> None:
        """Сигнатура %PDF- в первых 1024 байтах (ISO 32000-1) принимается, за пределами — 422."""
        prefixed = (b"\x00" * 512) + b"%PDF-1.7\nbody"
        req_ok = _make_multipart_request(prefixed, filename="prefixed.pdf", path="/v1/ocr/pdf-info")
        with patch.object(ocr_app, "count_pdf_pages", return_value=3):
            resp = asyncio.run(ocr_app.ocr_pdf_info(req_ok))
        assert isinstance(resp, ocr_app.PdfInfoResponse)
        self.assertEqual(resp.totalPages, 3)

        too_late = (b" " * 1024) + b"%PDF-1.7\nbody"
        req_late = _make_multipart_request(too_late, filename="late.pdf", path="/v1/ocr/pdf-info")
        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(ocr_app.ocr_pdf_info(req_late))
        self.assertEqual(ctx.exception.status_code, 422)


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


class CancellationAndErrorClassificationTests(unittest.TestCase):
    """Тесты безопасной отмены потоков (без утечки семафора/гонки BufferedWriter) и 422 vs 500."""

    def test_cancelled_ocr_waits_for_worker_before_releasing_semaphore_and_tempfile(self) -> None:
        """При CancelledError семафор и temp-файл удерживаются до реального выхода рабочего потока."""
        started = threading.Event()
        allow_exit = threading.Event()
        seen_cancel_events: list[threading.Event] = []
        seen_paths: list[str] = []

        def fake_iter_pdf_pages(
            path: str,
            *,
            page_numbers: list[int],
            dpi: int,
            max_render_side: int,
            cancel_event: threading.Event | None = None,
        ) -> tuple[int, object]:
            del page_numbers, dpi, max_render_side
            seen_paths.append(path)
            assert cancel_event is not None
            seen_cancel_events.append(cancel_event)

            def _gen() -> object:
                started.set()
                # Ждём отпускания из теста; в этот момент файл обязан оставаться на диске.
                allow_exit.wait(timeout=5.0)
                self.assertTrue(os.path.exists(path))
                if cancel_event.is_set():
                    return
                yield (1, None, None)

            return 1, _gen()

        async def _run() -> None:
            req = _make_multipart_request(
                b"%PDF-1.7\ncontent", fields={"pages": "1"}, filename="scan.pdf", path="/v1/ocr/pdf-pages"
            )
            with patch.object(ocr_app, "iter_pdf_pages", side_effect=fake_iter_pdf_pages):
                task = asyncio.create_task(ocr_app.ocr_pdf_pages(req))
                # Ждём входа рабочего потока в iter_pdf_pages.
                await asyncio.to_thread(started.wait, 5.0)
                self.assertTrue(ocr_app.ocr_semaphore.locked())
                task.cancel()
                # Даём event loop обработать отмену — поток ещё заблокирован, семафор и файл держатся.
                await asyncio.sleep(0.05)
                self.assertTrue(seen_cancel_events[0].is_set())
                self.assertTrue(ocr_app.ocr_semaphore.locked())
                self.assertTrue(os.path.exists(seen_paths[0]))
                # Разрешаем потоку завершиться и проверяем проброс CancelledError + освобождение ресурсов.
                allow_exit.set()
                with self.assertRaises(asyncio.CancelledError):
                    await task

        asyncio.run(_run())
        self.assertFalse(ocr_app.ocr_semaphore.locked())
        self.assertEqual(len(seen_paths), 1)
        self.assertFalse(os.path.exists(seen_paths[0]))

    def test_spool_bounded_upload_waits_for_write_thread_on_cancel_without_reentrant_close(self) -> None:
        """Отмена во время out.write ждёт завершения записи до out.close() (без RuntimeError BufferedWriter)."""
        write_started = threading.Event()
        allow_write_finish = threading.Event()
        created_paths: list[str] = []
        orig_mkstemp = tempfile.mkstemp
        orig_fdopen = os.fdopen

        def track_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
            fd, path = orig_mkstemp(*args, **kwargs)  # type: ignore[arg-type]
            created_paths.append(path)
            return fd, path

        class GuardedWriter:
            """Обёртка над файлом: имитирует RuntimeError BufferedWriter при конкурирующем close()."""

            def __init__(self, real_file: io.BufferedWriter) -> None:
                self._real = real_file
                self.in_write = False
                self.closed_concurrently = False

            def write(self, data: bytes) -> int:
                self.in_write = True
                try:
                    write_started.set()
                    allow_write_finish.wait(timeout=5.0)
                    return self._real.write(data)
                finally:
                    self.in_write = False

            def close(self) -> None:
                if self.in_write:
                    self.closed_concurrently = True
                    raise RuntimeError("reentrant call inside <_io.BufferedWriter>")
                self._real.close()

        guarded_holder: list[GuardedWriter] = []

        def wrapped_fdopen(fd: int, mode: str = "r") -> GuardedWriter:
            real_file = orig_fdopen(fd, mode)
            writer = GuardedWriter(real_file)  # type: ignore[arg-type]
            guarded_holder.append(writer)
            return writer

        async def _run() -> None:
            upload = UploadFile(file=io.BytesIO(b"%PDF-1.7\npayload"), filename="big.pdf")
            with (
                patch("http_helpers.tempfile.mkstemp", side_effect=track_mkstemp),
                patch("http_helpers.os.fdopen", side_effect=wrapped_fdopen),
            ):
                task = asyncio.create_task(
                    ocr_app._spool_bounded_upload(upload, max_bytes=4096, suffix=".pdf")
                )
                await asyncio.to_thread(write_started.wait, 5.0)
                task.cancel()
                await asyncio.sleep(0.05)
                # Пока out.write не завершился, файл не должен быть удалён или закрыт конкурентно.
                self.assertTrue(os.path.exists(created_paths[0]))
                allow_write_finish.set()
                with self.assertRaises(asyncio.CancelledError):
                    await task

        asyncio.run(_run())
        self.assertEqual(len(guarded_holder), 1)
        self.assertFalse(guarded_holder[0].closed_concurrently)
        self.assertEqual(len(created_paths), 1)
        self.assertFalse(os.path.exists(created_paths[0]))

    def test_ocr_error_classification_422_for_format_and_500_for_system_errors(self) -> None:
        """Ошибки формата (вкл. Pillow OSError без errno) дают 422, а системные сбои (OSError с errno/OOM) — 500."""

        class FakePdfiumError(Exception):
            """Имитация ошибки разбора PDF из pypdfium2."""

        fake_pdfium = SimpleNamespace(PdfiumError=FakePdfiumError)

        # 1. ocr_image: UnidentifiedImageError, усечённый Pillow OSError без errno, EOF/struct/zlib → 422;
        # системные OSError с errno (ENOSPC/EIO), MemoryError и RuntimeError → 500.
        for exc, expected_status in [
            (UnidentifiedImageError("broken image"), 422),
            (ValueError("bad frames"), 422),
            (SyntaxError("corrupt png header"), 422),
            (EOFError("unexpected EOF in image"), 422),
            (struct.error("unpack requires a buffer"), 422),
            (zlib.error("Error -3 while decompressing data"), 422),
            (OSError("image file is truncated"), 422),
            (OSError(errno.ENOSPC, "no space left on device"), 500),
            (MemoryError("out of memory"), 500),
            (RuntimeError("onnx session crashed"), 500),
        ]:
            req = _make_multipart_request(b"\x89PNG\r\n\x1a\nbody", filename="a.png", path="/v1/ocr/image")
            with patch.object(ocr_app, "iter_image_pages", side_effect=exc):
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(ocr_app.ocr_image(req))
            self.assertEqual(ctx.exception.status_code, expected_status, msg=repr(exc))

        # 2. ocr_pdf_pages и ocr_pdf_info: PdfiumError → 422; системные OSError(errno)/RuntimeError/MemoryError → 500.
        with patch("tiling.pdfium", fake_pdfium):
            for exc, expected_status in [
                (FakePdfiumError("encrypted pdf"), 422),
                (ValueError("bad structure"), 422),
                (OSError(errno.EIO, "I/O failure"), 500),
                (MemoryError("oom"), 500),
                (RuntimeError("pdfium missing"), 500),
            ]:
                req_pages = _make_multipart_request(
                    b"%PDF-1.7\nbody", fields={"pages": "1"}, filename="a.pdf", path="/v1/ocr/pdf-pages"
                )
                with patch.object(ocr_app, "iter_pdf_pages", side_effect=exc):
                    with self.assertRaises(HTTPException) as ctx_pages:
                        asyncio.run(ocr_app.ocr_pdf_pages(req_pages))
                self.assertEqual(ctx_pages.exception.status_code, expected_status, msg=repr(exc))

                req_info = _make_multipart_request(b"%PDF-1.7\nbody", filename="a.pdf", path="/v1/ocr/pdf-info")
                with patch.object(ocr_app, "count_pdf_pages", side_effect=exc):
                    with self.assertRaises(HTTPException) as ctx_info:
                        asyncio.run(ocr_app.ocr_pdf_info(req_info))
                self.assertEqual(ctx_info.exception.status_code, expected_status, msg=repr(exc))

        # Семафоры после всех ошибок обязаны быть свободны.
        self.assertFalse(ocr_app.ocr_semaphore.locked())
        self.assertFalse(ocr_app.pdf_info_semaphore.locked())

    def test_spool_bounded_upload_cleans_tempfile_when_upload_close_fails_or_cancelled(self) -> None:
        """Ошибка или CancelledError внутри upload.close() не оставляют temp-файл на диске."""
        orig_mkstemp = tempfile.mkstemp

        for close_exc in (asyncio.CancelledError(), RuntimeError("close failed")):
            created_paths: list[str] = []

            def track_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
                fd, path = orig_mkstemp(*args, **kwargs)  # type: ignore[arg-type]
                created_paths.append(path)
                return fd, path

            class FailingCloseUpload:
                """Фейковый UploadFile, успешно отдающий байты, но падающий на close()."""

                def __init__(self, exc: BaseException) -> None:
                    self._exc = exc
                    self._sent = False

                async def read(self, _size: int = -1) -> bytes:
                    if self._sent:
                        return b""
                    self._sent = True
                    return b"%PDF-1.7\nbody"

                async def close(self) -> None:
                    raise self._exc

            upload = FailingCloseUpload(close_exc)
            with patch("http_helpers.tempfile.mkstemp", side_effect=track_mkstemp):
                with self.assertRaises(type(close_exc)):
                    asyncio.run(
                        ocr_app._spool_bounded_upload(upload, max_bytes=4096, suffix=".pdf")  # type: ignore[arg-type]
                    )
            self.assertEqual(len(created_paths), 1)
            self.assertFalse(os.path.exists(created_paths[0]), msg=repr(close_exc))

    def test_iter_pdf_pages_closes_document_even_without_next(self) -> None:
        """Закрытие итератора iter_pdf_pages без единого next() гарантированно закрывает PdfDocument."""
        close_calls = 0

        class FakeDoc:
            def __init__(self, _source: object) -> None:
                pass

            def __len__(self) -> int:
                return 3

            def close(self) -> None:
                nonlocal close_calls
                close_calls += 1

        fake_pdfium = SimpleNamespace(PdfDocument=FakeDoc)
        with patch("tiling.pdfium", fake_pdfium):
            total_pages, page_iter = iter_pdf_pages(
                "/tmp/sample.pdf",
                page_numbers=[1, 2],
                dpi=200,
                max_render_side=2048,
            )
            self.assertEqual(total_pages, 3)
            self.assertEqual(close_calls, 0)
            page_iter.close()  # type: ignore[attr-defined]
            page_iter.close()  # type: ignore[attr-defined]
        self.assertEqual(close_calls, 1)

    def test_recognize_page_raises_cancelled_error_after_doc_ori_before_rotate(self) -> None:
        """Отмена во время классификатора ориентации прерывает recognize_page до img.rotate() и OCR."""
        cfg = load_config()
        eng = OcrEngine(cfg)
        fake_ocr = _StatefulFakeRapidOcr([[]])
        cancel_event = threading.Event()

        def fake_ori(_arr: np.ndarray) -> tuple[str, float]:
            cancel_event.set()
            return "90", 0.99

        eng._ocr = fake_ocr  # type: ignore[assignment]
        eng._ori = fake_ori  # type: ignore[assignment]
        eng._ready = True

        img = Image.new("RGB", (400, 300), color="white")
        with patch.object(img, "rotate", side_effect=AssertionError("rotate не должен вызываться")):
            with self.assertRaises(OcrCancelledError):
                eng.recognize_page(PreparedPage(page=1, image=img), cancel_event=cancel_event)
        self.assertEqual(len(fake_ocr.calls), 0)

    def test_run_tiled_ocr_stops_early_on_cancel_event(self) -> None:
        """Кооперативная отмена прерывает тайлинг после текущего тайла, не обрабатывая остальные."""
        img = Image.new("RGB", (3000, 3000), color="white")
        cancel_event = threading.Event()
        calls = 0

        def fake_ocr(_arr: np.ndarray) -> tuple[list[list[list[float]]], list[str], list[float]]:
            nonlocal calls
            calls += 1
            cancel_event.set()
            return [], ["текст"], [0.9]

        texts, scores = run_tiled_ocr(
            fake_ocr,
            img,
            tile_threshold=2000,
            tile_size=1800,
            overlap=200,
            cancel_event=cancel_event,
        )
        self.assertEqual(calls, 1)
        self.assertEqual(texts, [])
        self.assertEqual(scores, [])

    def test_page_loop_rethrows_system_errors_as_http_500_instead_of_page_error(self) -> None:
        """MemoryError и OSError(errno) в циклах по страницам уходят в HTTP 500, а не в HTTP 200 page.error."""
        img = Image.new("RGB", (64, 64), color="white")
        for sys_exc in (MemoryError("oom"), OSError(errno.ENOSPC, "no space left")):
            # 1. Цикл ocr_image -> HTTP 500
            req_img = _make_multipart_request(b"\x89PNG\r\n\x1a\nbody", filename="a.png", path="/v1/ocr/image")
            with (
                patch.object(
                    ocr_app,
                    "iter_image_pages",
                    return_value=iter([PreparedPage(page=1, image=img)]),
                ),
                patch.object(ocr_app.engine, "recognize_page", side_effect=sys_exc),
            ):
                with self.assertRaises(HTTPException) as ctx_img:
                    asyncio.run(ocr_app.ocr_image(req_img))
            self.assertEqual(ctx_img.exception.status_code, 500, msg=repr(sys_exc))

            # 2. Цикл ocr_pdf_pages -> HTTP 500
            req_pdf = _make_multipart_request(
                b"%PDF-1.7\nbody", fields={"pages": "1"}, filename="a.pdf", path="/v1/ocr/pdf-pages"
            )
            with (
                patch.object(
                    ocr_app,
                    "iter_pdf_pages",
                    return_value=(1, iter([(1, PreparedPage(page=1, image=img), None)])),
                ),
                patch.object(ocr_app.engine, "recognize_page", side_effect=sys_exc),
            ):
                with self.assertRaises(HTTPException) as ctx_pdf:
                    asyncio.run(ocr_app.ocr_pdf_pages(req_pdf))
            self.assertEqual(ctx_pdf.exception.status_code, 500, msg=repr(sys_exc))

            # 3. Цикл рендера iter_pdf_pages пробрасывает системный сбой и закрывает PdfDocument.
            closed = False

            class FailingPage:
                def get_width(self) -> float:
                    return 595.0

                def get_height(self) -> float:
                    return 842.0

                def render(self, scale: float) -> object:
                    del scale
                    raise sys_exc

                def close(self) -> None:
                    pass

            class FakeDoc:
                def __init__(self, _source: object) -> None:
                    pass

                def __len__(self) -> int:
                    return 1

                def __getitem__(self, _idx: int) -> FailingPage:
                    return FailingPage()

                def close(self) -> None:
                    nonlocal closed
                    closed = True

            with patch("tiling.pdfium", SimpleNamespace(PdfDocument=FakeDoc)):
                _total, page_iter = iter_pdf_pages(
                    "/tmp/sample.pdf", page_numbers=[1], dpi=200, max_render_side=2048
                )
                with self.assertRaises(type(sys_exc)):
                    next(page_iter)
            self.assertTrue(closed)

    def test_content_length_middleware_rejects_oversized_post_before_reading_body(self) -> None:
        """Ранняя проверка Content-Length возвращает 413 до вычитки тела, учитывая 1 МБ multipart overhead."""
        limit = ocr_app.config.max_upload_bytes
        # На границе (max_upload_bytes + 1 МБ) ещё пропускается.
        ocr_app.verify_content_length_header(str(limit + ocr_app.MULTIPART_OVERHEAD_BYTES), limit)
        ocr_app.verify_content_length_header(None, limit)
        # Нечисловой и отрицательный Content-Length теперь отклоняются 400 (W17-10).
        for bad_cl in ("not-a-number", "-5", ""):
            with self.assertRaises(HTTPException) as ctx_bad:
                ocr_app.verify_content_length_header(bad_cl, limit)
            self.assertEqual(ctx_bad.exception.status_code, 400)

        # На 1 байт сверх границы -> 413.
        with self.assertRaises(HTTPException) as ctx:
            ocr_app.verify_content_length_header(
                str(limit + ocr_app.MULTIPART_OVERHEAD_BYTES + 1), limit
            )
        self.assertEqual(ctx.exception.status_code, 413)

        # Через ASGI-стек FastAPI: middleware отсекает POST с 413 и НИ РАЗУ не вызывает receive().
        receive_called = False
        sent_messages: list[dict[str, object]] = []

        async def fake_receive() -> dict[str, object]:
            nonlocal receive_called
            receive_called = True
            return {"type": "http.request", "body": b"", "more_body": False}

        async def fake_send(message: dict[str, object]) -> None:
            sent_messages.append(message)

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/v1/ocr/image",
            "raw_path": b"/v1/ocr/image",
            "query_string": b"",
            "headers": [
                (b"authorization", b"Bearer secret-token"),
                (b"content-length", str(limit + ocr_app.MULTIPART_OVERHEAD_BYTES + 1).encode("ascii")),
            ],
        }
        with patch.object(
            ocr_app,
            "config",
            SimpleNamespace(max_upload_bytes=limit, auth_token="secret-token", allow_unauthenticated=False),
        ):
            asyncio.run(ocr_app.app(scope, fake_receive, fake_send))
        self.assertFalse(receive_called)
        start = next(msg for msg in sent_messages if msg.get("type") == "http.response.start")
        self.assertEqual(start["status"], 413)


class CudaSafetyAndWorkersTests(unittest.TestCase):
    """Тесты защиты от тихого CUDA OOM и отключения keep-alive при OCR_WORKERS > 1 (#1663)."""

    def test_uvicorn_kwargs_disables_keep_alive_only_for_multiple_workers(self) -> None:
        """При OCR_WORKERS > 1 выставляются Connection: close и timeout_keep_alive=0; при 1 — нет."""
        with patch.dict(os.environ, {"OCR_WORKERS": "1"}, clear=True):
            kwargs_single = ocr_run.build_uvicorn_kwargs(load_config())
        self.assertNotIn("timeout_keep_alive", kwargs_single)
        self.assertNotIn("headers", kwargs_single)

        with patch.dict(os.environ, {"OCR_WORKERS": "4"}, clear=True):
            kwargs_multi = ocr_run.build_uvicorn_kwargs(load_config())
        self.assertEqual(kwargs_multi["timeout_keep_alive"], 0)
        self.assertEqual(kwargs_multi["headers"], [("connection", "close")])

    def test_cuda_config_sets_safe_arena_heuristic_and_optional_mem_limit(self) -> None:
        """В режиме OCR_DEVICE=cuda передаются kSameAsRequested, HEURISTIC и опциональный gpu_mem_limit."""
        captured_params: list[dict[str, object]] = []

        def fake_rapid_ocr(*, params: dict[str, object]) -> object:
            captured_params.append(params)
            return SimpleNamespace()

        fake_enum = SimpleNamespace(ONNXRUNTIME="ort", PPOCRV5="v5", CH="ch", SERVER="srv", MOBILE="mob", CYRILLIC="cyr", ESLAV="esl")
        with (
            patch("engine.RapidOCR", side_effect=fake_rapid_ocr),
            patch("engine.RapidOrientation", None),
            patch("engine.EngineType", fake_enum),
            patch("engine.OCRVersion", fake_enum),
            patch("engine.LangDet", fake_enum),
            patch("engine.LangRec", fake_enum),
            patch("engine.ModelType", fake_enum),
            patch("engine._load_cuda_runtime", return_value=None),
        ):
            with patch.dict(
                os.environ,
                {"OCR_DEVICE": "cuda", "OCR_CUDA_MEM_LIMIT_MB": "8192"},
                clear=True,
            ):
                eng_limited = OcrEngine(load_config())
                eng_limited.initialize()

            with patch.dict(os.environ, {"OCR_DEVICE": "cuda"}, clear=True):
                eng_unlimited = OcrEngine(load_config())
                eng_unlimited.initialize()

            with patch.dict(os.environ, {"OCR_DEVICE": "cpu"}, clear=True):
                eng_cpu = OcrEngine(load_config())
                eng_cpu.initialize()

        self.assertEqual(
            captured_params[0]["EngineConfig.onnxruntime.cuda_ep_cfg.arena_extend_strategy"],
            "kSameAsRequested",
        )
        self.assertEqual(
            captured_params[0]["EngineConfig.onnxruntime.cuda_ep_cfg.cudnn_conv_algo_search"],
            "HEURISTIC",
        )
        self.assertEqual(
            captured_params[0]["EngineConfig.onnxruntime.cuda_ep_cfg.gpu_mem_limit"],
            8192 * 1024 * 1024,
        )
        self.assertNotIn("EngineConfig.onnxruntime.cuda_ep_cfg.gpu_mem_limit", captured_params[1])
        self.assertNotIn(
            "EngineConfig.onnxruntime.cuda_ep_cfg.arena_extend_strategy", captured_params[2]
        )

    def test_silent_cuda_oom_raises_memory_error_and_turns_health_into_503(self) -> None:
        """Если ONNX/CUDA тихо вернул пустой результат при cudaPeekAtLastError()==2, бросаем MemoryError -> 500."""

        class FakeCudart:
            def __init__(self) -> None:
                self.code = 0
                self.cleared = 0

            def cudaPeekAtLastError(self) -> int:
                return self.code

            def cudaGetLastError(self) -> int:
                prev = self.code
                self.code = 0
                self.cleared += 1
                return prev

        cudart = FakeCudart()
        ocr_calls = 0

        def silent_oom_ocr(*_args: object, **_kwargs: object) -> SimpleNamespace:
            nonlocal ocr_calls
            ocr_calls += 1
            # Имитация тихого C++ CUDA failure 2: out of memory без Python-исключения.
            cudart.code = 2
            return SimpleNamespace(boxes=None, txts=None, scores=None)

        with patch.dict(os.environ, {"OCR_DEVICE": "cuda"}, clear=True):
            eng = OcrEngine(load_config())
        eng._ocr = silent_oom_ocr  # type: ignore[assignment]
        eng._ori = None
        eng._ready = True
        eng._cudart = cudart

        img = Image.new("RGB", (200, 120), color="white")
        with self.assertRaises(MemoryError):
            eng.recognize_page(PreparedPage(page=1, image=img))

        self.assertTrue(eng.cuda_failed)
        self.assertFalse(eng.ready)
        self.assertEqual(cudart.cleared, 1)
        self.assertEqual(ocr_calls, 1)

        # Повторный вызов на повреждённом контексте сразу падает без обращения к self._ocr.
        with self.assertRaises(MemoryError):
            eng.recognize_page(PreparedPage(page=2, image=img))
        self.assertEqual(ocr_calls, 1)

        # Эндпоинт /health возвращает 503 unhealthy, а /v1/ocr/image возвращает 500 (не 200 OK с "").
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        req = _make_multipart_request(buf.getvalue(), filename="scan.png", path="/v1/ocr/image")
        with (
            patch.object(ocr_app, "engine", eng),
            patch.object(ocr_app, "_schedule_cuda_restart_if_needed", return_value=True) as sched_mock,
        ):
            health_resp = asyncio.run(ocr_app.health())
            self.assertEqual(health_resp.status_code, 503)
            self.assertEqual(json.loads(health_resp.body.decode("utf-8"))["status"], "unhealthy")

            with self.assertRaises(HTTPException) as ctx_500:
                asyncio.run(ocr_app.ocr_image(req))
            self.assertEqual(ctx_500.exception.status_code, 500)
            self.assertEqual(sched_mock.call_count, 1)

    def test_cuda_runtime_exception_is_escalated_to_memory_error(self) -> None:
        """Исключение ONNX Runtime с текстом CUDA failure переводится в MemoryError и помечает движок нездоровым."""

        def failing_ocr(*_args: object, **_kwargs: object) -> SimpleNamespace:
            raise RuntimeError("CUDA failure 2: out of memory in BFCArena")

        with patch.dict(os.environ, {"OCR_DEVICE": "cuda"}, clear=True):
            eng = OcrEngine(load_config())
        eng._ocr = failing_ocr  # type: ignore[assignment]
        eng._ori = None
        eng._ready = True
        eng._cudart = None

        img = Image.new("RGB", (200, 120), color="white")
        with self.assertRaises(MemoryError):
            eng.recognize_page(PreparedPage(page=1, image=img))
        self.assertTrue(eng.cuda_failed)
        self.assertFalse(eng.ready)

    def test_cuda_auto_restart_schedules_exit_once_and_respects_env_flag(self) -> None:
        """При cuda_failed=True и OCR_CUDA_EXIT_ON_FAILURE=true таймер выхода планируется ровно один раз (#1667)."""
        with patch.dict(os.environ, {}, clear=True):
            self.assertTrue(load_config().cuda_exit_on_failure)
        with patch.dict(os.environ, {"OCR_CUDA_EXIT_ON_FAILURE": "false"}, clear=True):
            self.assertFalse(load_config().cuda_exit_on_failure)

        timers_created: list[tuple[float, object]] = []

        class FakeTimer:
            def __init__(self, interval: float, fn: object) -> None:
                self.interval = interval
                self.fn = fn
                self.daemon = False
                self.started = False

            def start(self) -> None:
                self.started = True
                timers_created.append((self.interval, self.fn))

        fake_eng_ok = SimpleNamespace(cuda_failed=False)
        fake_eng_bad = SimpleNamespace(cuda_failed=True)
        cfg_on = SimpleNamespace(cuda_exit_on_failure=True)
        cfg_off = SimpleNamespace(cuda_exit_on_failure=False)

        prev_scheduled = ocr_app._cuda_restart_scheduled
        try:
            ocr_app._cuda_restart_scheduled = False
            with (
                patch.object(ocr_app, "engine", fake_eng_ok),
                patch.object(ocr_app, "config", cfg_on),
                patch("app.threading.Timer", FakeTimer),
            ):
                self.assertFalse(ocr_app._schedule_cuda_restart_if_needed())
            self.assertEqual(len(timers_created), 0)

            with (
                patch.object(ocr_app, "engine", fake_eng_bad),
                patch.object(ocr_app, "config", cfg_off),
                patch("app.threading.Timer", FakeTimer),
            ):
                self.assertFalse(ocr_app._schedule_cuda_restart_if_needed())
            self.assertEqual(len(timers_created), 0)

            with (
                patch.object(ocr_app, "engine", fake_eng_bad),
                patch.object(ocr_app, "config", cfg_on),
                patch("app.threading.Timer", FakeTimer),
            ):
                self.assertTrue(ocr_app._schedule_cuda_restart_if_needed())
                # Повторный вызов идемпотентен — второй таймер не создаётся.
                self.assertFalse(ocr_app._schedule_cuda_restart_if_needed())
            self.assertEqual(len(timers_created), 1)
            self.assertEqual(timers_created[0][0], ocr_app.CUDA_RESTART_DELAY_SEC)
            self.assertIs(timers_created[0][1], ocr_app._exit_after_cuda_failure)
        finally:
            ocr_app._cuda_restart_scheduled = prev_scheduled

    def test_pdf_pages_cleans_tempfile_before_scheduling_cuda_restart(self) -> None:
        """В /v1/ocr/pdf-pages при сбое CUDA сначала удаляется temp-файл, затем планируется рестарт (#1667)."""
        events: list[str] = []
        orig_remove = ocr_app._remove_temp_file

        def track_remove(path: str | None) -> None:
            events.append("remove_temp")
            orig_remove(path)

        def track_schedule() -> bool:
            events.append("schedule_restart")
            return True

        # Имитируем живой переход из cuda_failed=False в True внутри recognize_page:
        # сначала удаляется temp-файл, затем планируется перезапуск воркера.
        class _TrippingEngine:
            def __init__(self) -> None:
                self.cuda_failed = False

            def recognize_page(self, *_a: object, **_kw: object) -> object:
                self.cuda_failed = True
                raise MemoryError("CUDA 999")

        fake_eng = _TrippingEngine()
        req = _make_multipart_request(
            b"%PDF-1.7\nbody", fields={"pages": "1"}, filename="scan.pdf", path="/v1/ocr/pdf-pages"
        )
        fake_prep = PreparedPage(page=1, image=Image.new("RGB", (64, 64), color="white"))

        class _SinglePageIter:
            def __init__(self) -> None:
                self._done = False

            def __iter__(self) -> _SinglePageIter:
                return self

            def __next__(self) -> tuple[int, PreparedPage, None]:
                if self._done:
                    raise StopIteration
                self._done = True
                return (1, fake_prep, None)

            def close(self) -> None:
                pass

        with (
            patch.object(ocr_app, "engine", fake_eng),
            patch.object(ocr_app, "iter_pdf_pages", return_value=(1, _SinglePageIter())),
            patch.object(ocr_app, "_remove_temp_file", side_effect=track_remove),
            patch.object(ocr_app, "_schedule_cuda_restart_if_needed", side_effect=track_schedule),
        ):
            with self.assertRaises(HTTPException) as ctx_500:
                asyncio.run(ocr_app.ocr_pdf_pages(req))
        self.assertEqual(ctx_500.exception.status_code, 500)
        self.assertEqual(events, ["remove_temp", "schedule_restart"])

    def test_endpoints_reject_before_spooling_temp_file_when_cuda_failed(self) -> None:
        """При уже сломанной CUDA все POST-эндпоинты отклоняют запрос ДО записи temp-файла (#1667)."""
        fake_eng = SimpleNamespace(cuda_failed=True)
        req_img = _make_multipart_request(b"fake", filename="a.png", path="/v1/ocr/image")
        req_pdf = _make_multipart_request(
            b"%PDF-1.7\n", fields={"pages": "1"}, filename="a.pdf", path="/v1/ocr/pdf-pages"
        )
        req_info = _make_multipart_request(b"%PDF-1.7\n", filename="b.pdf", path="/v1/ocr/pdf-info")

        with (
            patch.object(ocr_app, "engine", fake_eng),
            patch.object(ocr_app, "_stream_bounded_multipart") as stream_mock,
            patch.object(ocr_app, "_schedule_cuda_restart_if_needed", return_value=False),
        ):
            with self.assertRaises(HTTPException) as ctx_img:
                asyncio.run(ocr_app.ocr_image(req_img))
            self.assertEqual(ctx_img.exception.status_code, 500)

            with self.assertRaises(HTTPException) as ctx_pdf:
                asyncio.run(ocr_app.ocr_pdf_pages(req_pdf))
            self.assertEqual(ctx_pdf.exception.status_code, 500)

            with self.assertRaises(HTTPException) as ctx_info:
                asyncio.run(ocr_app.ocr_pdf_info(req_info))
            self.assertEqual(ctx_info.exception.status_code, 503)

            self.assertEqual(stream_mock.call_count, 0)

    def test_exit_after_cuda_failure_unlinks_active_temp_files_before_os_exit(self) -> None:
        """Перед os._exit(1) гарантированно удаляются все активные temp-файлы текущего процесса (#1667)."""
        upload = UploadFile(file=io.BytesIO(b"%PDF-1.7\nsecret-doc"), filename="doc.pdf")
        tmp_path, _head = asyncio.run(ocr_app._spool_bounded_upload(upload, max_bytes=4096, suffix=".pdf"))
        self.assertTrue(os.path.exists(tmp_path))

        exit_codes: list[int] = []
        file_existed_at_exit: list[bool] = []

        def fake_os_exit(code: int) -> None:
            file_existed_at_exit.append(os.path.exists(tmp_path))
            exit_codes.append(code)

        with (
            patch("app.logging.shutdown"),
            patch("app.os._exit", side_effect=fake_os_exit),
        ):
            ocr_app._exit_after_cuda_failure()

        self.assertEqual(exit_codes, [1])
        self.assertEqual(file_existed_at_exit, [False])
        self.assertFalse(os.path.exists(tmp_path))


class AuditW17SecurityAndCancellationTests(unittest.TestCase):
    """Регрессионные тесты находок W17-01, W17-09 и W17-10 (#1706)."""

    def test_iter_image_pages_rejects_disallowed_format_by_whitelist(self) -> None:
        """W17-01: форматы вне белого списка (например GIF/PPM) отклоняются Pillow до декодирования."""
        gif_buf = io.BytesIO()
        Image.new("RGB", (32, 32), color="white").save(gif_buf, format="GIF")
        with self.assertRaises(UnidentifiedImageError):
            list(iter_image_pages(gif_buf.getvalue(), max_pages=5, max_side=2000, max_pixels=1_000_000))

    def test_middleware_checks_auth_before_reading_body_and_blocks_chunked_overflow(self) -> None:
        """W17-10: ASGI middleware проверяет Bearer ДО чтения тела и режет chunked сверх лимита с 413."""
        # 1. Без токена -> 401 и receive() не вызывается ни разу.
        receive_called = False
        sent_401: list[dict[str, object]] = []

        async def recv_fail() -> dict[str, object]:
            nonlocal receive_called
            receive_called = True
            return {"type": "http.request", "body": b"ignored", "more_body": False}

        async def send_401(msg: dict[str, object]) -> None:
            sent_401.append(msg)

        scope_unauth = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/v1/ocr/image",
            "raw_path": b"/v1/ocr/image",
            "query_string": b"",
            "headers": [(b"transfer-encoding", b"chunked")],
        }
        with patch.object(
            ocr_app,
            "config",
            SimpleNamespace(max_upload_bytes=128, auth_token="top-secret", allow_unauthenticated=False),
        ):
            asyncio.run(ocr_app.app(scope_unauth, recv_fail, send_401))
        self.assertFalse(receive_called)
        start_401 = next(m for m in sent_401 if m.get("type") == "http.response.start")
        self.assertEqual(start_401["status"], 401)

        # 2. Chunked-запрос с валидным токеном, но превышающий max_upload_bytes + MULTIPART_OVERHEAD_BYTES -> 413.
        sent_413: list[dict[str, object]] = []
        chunk_idx = 0
        big_chunk = b"x" * (ocr_app.MULTIPART_OVERHEAD_BYTES + 256)

        async def recv_chunked() -> dict[str, object]:
            nonlocal chunk_idx
            chunk_idx += 1
            if chunk_idx == 1:
                return {"type": "http.request", "body": big_chunk, "more_body": True}
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send_413(msg: dict[str, object]) -> None:
            sent_413.append(msg)

        scope_chunked = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/v1/ocr/image",
            "raw_path": b"/v1/ocr/image",
            "query_string": b"",
            "headers": [
                (b"authorization", b"Bearer top-secret"),
                (b"transfer-encoding", b"chunked"),
                (b"content-type", b"multipart/form-data; boundary=----b"),
            ],
        }
        with patch.object(
            ocr_app,
            "config",
            SimpleNamespace(
                max_upload_bytes=128,
                auth_token="top-secret",
                allow_unauthenticated=False,
                request_timeout_sec=30.0,
            ),
        ):
            asyncio.run(ocr_app.app(scope_chunked, recv_chunked, send_413))
        start_413 = next(m for m in sent_413 if m.get("type") == "http.response.start")
        self.assertEqual(start_413["status"], 413)

    def test_http_disconnect_sets_cancel_event_and_returns_499(self) -> None:
        """W17-09: разрыв соединения (http.disconnect) ставит cancel_event, ждёт поток и отдаёт 499."""
        started = threading.Event()
        seen_cancelled = threading.Event()

        def fake_iter_image_pages(
            _path: str, *, max_pages: int, max_side: int, max_pixels: int, cancel_event: threading.Event | None = None
        ) -> object:
            del max_pages, max_side, max_pixels
            assert cancel_event is not None

            def _gen() -> object:
                started.set()
                if cancel_event.wait(timeout=3.0):
                    seen_cancelled.set()
                    return
                yield PreparedPage(page=1, image=Image.new("RGB", (32, 32), color="white"))

            return _gen()

        async def _run() -> int:
            disconnect_ev = asyncio.Event()
            req = _make_multipart_request(
                b"\x89PNG\r\n\x1a\nbody", filename="scan.png", path="/v1/ocr/image", disconnect_event=disconnect_ev
            )
            with patch.object(ocr_app, "iter_image_pages", side_effect=fake_iter_image_pages):
                task = asyncio.create_task(ocr_app.ocr_image(req))
                await asyncio.to_thread(started.wait, 3.0)
                disconnect_ev.set()
                resp = await asyncio.wait_for(task, timeout=3.0)
                return getattr(resp, "status_code", 200)

        status = asyncio.run(_run())
        self.assertEqual(status, 499)
        self.assertTrue(seen_cancelled.is_set())
        self.assertFalse(ocr_app.ocr_semaphore.locked())

    def test_server_timeout_sets_cancel_event_and_returns_504(self) -> None:
        """W17-09: превышение OCR_REQUEST_TIMEOUT_SEC ставит cancel_event и возвращает 504."""
        seen_cancelled = threading.Event()

        def slow_iter(
            _path: str, *, max_pages: int, max_side: int, max_pixels: int, cancel_event: threading.Event | None = None
        ) -> object:
            del max_pages, max_side, max_pixels
            assert cancel_event is not None

            def _gen() -> object:
                if cancel_event.wait(timeout=3.0):
                    seen_cancelled.set()
                    return
                yield PreparedPage(page=1, image=Image.new("RGB", (32, 32), color="white"))

            return _gen()

        async def _run() -> int:
            req = _make_multipart_request(b"\x89PNG\r\n\x1a\nbody", filename="scan.png", path="/v1/ocr/image")
            fast_cfg = SimpleNamespace(**{**ocr_app.config.__dict__, "request_timeout_sec": 0.1})
            with (
                patch.object(ocr_app, "config", fast_cfg),
                patch.object(ocr_app, "iter_image_pages", side_effect=slow_iter),
            ):
                try:
                    await ocr_app.ocr_image(req)
                except HTTPException as exc:
                    return exc.status_code
                return 200

        status = asyncio.run(_run())
        self.assertEqual(status, 504)
        self.assertTrue(seen_cancelled.is_set())
        self.assertFalse(ocr_app.ocr_semaphore.locked())

    def test_stalled_multipart_stream_times_out_with_504_and_releases_semaphore(self) -> None:
        """Зависший multipart-стрим обрывается по дедлайну с HTTP 504 и освобождает ocr_semaphore."""

        async def _run() -> int:
            boundary = "stalled123"
            sent_first = False

            async def stalled_receive() -> dict[str, object]:
                nonlocal sent_first
                if not sent_first:
                    sent_first = True
                    return {
                        "type": "http.request",
                        "body": f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.png\"\r\n\r\n".encode(),
                        "more_body": True,
                    }
                # Имитация полуоткрытого соединения: клиент перестал слать чанки.
                await asyncio.sleep(5.0)
                return {"type": "http.request", "body": b"", "more_body": False}

            req = Request(
                {
                    "type": "http",
                    "method": "POST",
                    "path": "/v1/ocr/image",
                    "headers": [(b"content-type", f"multipart/form-data; boundary={boundary}".encode())],
                },
                receive=stalled_receive,
            )
            fast_cfg = SimpleNamespace(**{**ocr_app.config.__dict__, "request_timeout_sec": 0.08})
            with patch.object(ocr_app, "config", fast_cfg):
                try:
                    await ocr_app.ocr_image(req)
                except HTTPException as exc:
                    return exc.status_code
                return 200

        status = asyncio.run(_run())
        self.assertEqual(status, 504)
        self.assertFalse(ocr_app.ocr_semaphore.locked())

    def test_oversized_multipart_part_headers_rejected_with_413(self) -> None:
        """Аномально длинные заголовки multipart-части (> 16 КБ) отклоняются с HTTP 413."""
        boundary = "hdrlimit123"
        huge_header = b"X-Pad: " + (b"a" * 20_000) + b"\r\n"
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="a.png"\r\n'
        ).encode() + huge_header + f"\r\ndata\r\n--{boundary}--\r\n".encode()
        sent = False

        async def recv() -> dict[str, object]:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return {"type": "http.request", "body": b"", "more_body": False}

        req = Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/v1/ocr/image",
                "headers": [(b"content-type", f"multipart/form-data; boundary={boundary}".encode())],
            },
            receive=recv,
        )
        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(ocr_app._stream_bounded_multipart(req, max_bytes=1024 * 1024, suffix=".img"))
        self.assertEqual(ctx.exception.status_code, 413)

    def test_cleanup_stale_temp_files_removes_only_old_inactive_ocr_files(self) -> None:
        """Очистка удаляет только старые неактивные `nodus-ocr-*`, не трогая свежие, активные и чужие (#1773)."""
        import http_helpers
        import time

        with tempfile.TemporaryDirectory() as tmpdir:
            old_orphan = os.path.join(tmpdir, "nodus-ocr-old.pdf")
            fresh_other_worker = os.path.join(tmpdir, "nodus-ocr-fresh.pdf")
            active_mine = os.path.join(tmpdir, "nodus-ocr-active.pdf")
            unrelated = os.path.join(tmpdir, "other-app.pdf")

            for p in (old_orphan, fresh_other_worker, active_mine, unrelated):
                with open(p, "wb") as fh:
                    fh.write(b"%PDF-1.4")

            old_mtime = time.time() - 3600.0
            os.utime(old_orphan, (old_mtime, old_mtime))
            os.utime(active_mine, (old_mtime, old_mtime))
            os.utime(unrelated, (old_mtime, old_mtime))

            with http_helpers._active_temp_files_lock:
                http_helpers._active_temp_files.add(active_mine)
            try:
                removed = http_helpers.cleanup_stale_temp_files(max_age_sec=600.0, temp_dir=tmpdir)
            finally:
                with http_helpers._active_temp_files_lock:
                    http_helpers._active_temp_files.discard(active_mine)

            self.assertEqual(removed, 1)
            self.assertFalse(os.path.exists(old_orphan))
            self.assertTrue(os.path.exists(fresh_other_worker))
            self.assertTrue(os.path.exists(active_mine))
            self.assertTrue(os.path.exists(unrelated))

            # При холодном старте (`max_age_sec=0`) удаляются все неактивные `nodus-ocr-*`, но не чужие.
            removed_all = http_helpers.cleanup_stale_temp_files(max_age_sec=0.0, temp_dir=tmpdir)
            self.assertEqual(removed_all, 2)
            self.assertFalse(os.path.exists(fresh_other_worker))
            self.assertFalse(os.path.exists(active_mine))
            self.assertTrue(os.path.exists(unrelated))

    def test_run_main_cleans_stale_temp_files_before_starting_uvicorn(self) -> None:
        """Мастер `run.main()` зачищает брошенные `nodus-ocr-*` в обоих temp-каталогах до старта Uvicorn (#1773, #1899)."""
        calls: list[tuple[str, object]] = []

        def fake_cleanup(*, max_age_sec: float = 0.0, temp_dir: str | None = None) -> int:
            self.assertEqual(max_age_sec, 0.0)
            calls.append(("cleanup", temp_dir))
            return 3

        def fake_uvicorn_run(**_kwargs: object) -> None:
            calls.append(("uvicorn", None))

        fake_uvicorn = SimpleNamespace(run=fake_uvicorn_run)
        with (
            patch.object(ocr_run, "uvicorn", fake_uvicorn),
            patch.object(ocr_run, "cleanup_stale_temp_files", side_effect=fake_cleanup),
        ):
            ocr_run.main()

        self.assertEqual(calls[0], ("cleanup", None))
        self.assertEqual(calls[-1], ("uvicorn", None))
        self.assertGreaterEqual(len(calls), 2)

    def test_stale_temp_max_age_sec_respects_floor_and_double_timeout(self) -> None:
        """Возраст осиротевших файлов в воркере = max(2 × request_timeout_sec, 600 с) (#1773)."""
        short_cfg = SimpleNamespace(**{**ocr_app.config.__dict__, "request_timeout_sec": 240.0})
        with patch.object(ocr_app, "config", short_cfg):
            self.assertEqual(ocr_app._stale_temp_max_age_sec(), 600.0)

        long_cfg = SimpleNamespace(**{**ocr_app.config.__dict__, "request_timeout_sec": 450.0})
        with patch.object(ocr_app, "config", long_cfg):
            self.assertEqual(ocr_app._stale_temp_max_age_sec(), 900.0)

    def test_lifespan_runs_safe_stale_cleanup_cancels_sweep_and_cleans_active(self) -> None:
        """`lifespan` чистит только старые temp-файлы (>= 2×timeout), отменяет sweep-задачу и чистит активные (#1773)."""
        stale_args: list[float] = []
        active_cleanup_calls = 0
        sweep_started = False
        sweep_cancelled = False

        async def fake_sweep() -> None:
            nonlocal sweep_started, sweep_cancelled
            sweep_started = True
            try:
                await asyncio.sleep(3600)
            except asyncio.CancelledError:
                sweep_cancelled = True
                raise

        def fake_stale_cleanup(*, max_age_sec: float = 0.0, temp_dir: str | None = None) -> int:
            if temp_dir is None:
                stale_args.append(max_age_sec)
            return 0

        def fake_active_cleanup() -> int:
            nonlocal active_cleanup_calls
            active_cleanup_calls += 1
            return 0

        cfg = SimpleNamespace(**{**ocr_app.config.__dict__, "request_timeout_sec": 400.0})

        async def _run() -> None:
            with (
                patch.object(ocr_app, "config", cfg),
                patch.object(ocr_app.engine, "initialize"),
                patch.object(ocr_app, "_cleanup_stale_temp_files", side_effect=fake_stale_cleanup),
                patch.object(ocr_app, "_cleanup_active_temp_files", side_effect=fake_active_cleanup),
                patch.object(ocr_app, "_periodic_stale_temp_cleanup", side_effect=fake_sweep),
            ):
                async with ocr_app.lifespan(ocr_app.app):
                    await asyncio.sleep(0)
                    self.assertTrue(sweep_started)
                    self.assertFalse(sweep_cancelled)

        asyncio.run(_run())
        self.assertEqual(stale_args, [800.0])
        self.assertTrue(sweep_cancelled)
        self.assertEqual(active_cleanup_calls, 1)


class AutonomyResilienceTests(unittest.TestCase):
    """Тесты автономности nodus_ocr: 500 МБ PDF, pdf-text, watchdog зависаний и allow_spinning (#1899)."""

    def test_load_config_autonomy_defaults(self) -> None:
        """Проверяет новые дефолты автономности: 500 МБ upload, 150 с таймаут, allow_spinning=False, exit_on_hang=True."""
        with patch.dict(os.environ, {}, clear=True):
            cfg = load_config()
            self.assertEqual(cfg.max_upload_bytes, 500 * 1024 * 1024)
            self.assertEqual(cfg.request_timeout_sec, 150.0)
            self.assertFalse(cfg.allow_spinning)
            self.assertTrue(cfg.exit_on_hang)
            self.assertEqual(cfg.cancel_grace_sec, 15.0)

    def test_extract_pdf_native_text_reads_pages_and_respects_max_pages(self) -> None:
        """extract_pdf_native_text извлекает нативный слой через pypdfium2 и закрывает страницы/документ."""
        from tiling import extract_pdf_native_text

        closed_pages: list[int] = []
        doc_closed = False

        class FakeTextPage:
            def __init__(self, idx: int) -> None:
                self._idx = idx

            def get_text_range(self) -> str:
                return f"Страница {self._idx + 1}"

            def close(self) -> None:
                pass

        class FakePage:
            def __init__(self, idx: int) -> None:
                self._idx = idx

            def get_textpage(self) -> FakeTextPage:
                return FakeTextPage(self._idx)

            def close(self) -> None:
                closed_pages.append(self._idx)

        class FakeDoc:
            def __init__(self, _src: object) -> None:
                pass

            def __len__(self) -> int:
                return 5

            def __getitem__(self, idx: int) -> FakePage:
                return FakePage(idx)

            def close(self) -> None:
                nonlocal doc_closed
                doc_closed = True

        with patch("tiling.pdfium", SimpleNamespace(PdfDocument=FakeDoc)):
            total, pages = extract_pdf_native_text("/tmp/sample.pdf", max_pages=2)
        self.assertEqual(total, 5)
        self.assertEqual(pages, [(1, "Страница 1"), (2, "Страница 2")])
        self.assertEqual(closed_pages, [0, 1])
        self.assertTrue(doc_closed)

    def test_pdf_text_endpoint_returns_pages_and_cleans_tempfile(self) -> None:
        """/v1/ocr/pdf-text и алиас /ocr/pdf-text возвращают нативный текст и удаляют temp-файл."""
        seen_paths: list[str] = []

        def fake_extract(path: str, *, max_pages: int = 200, cancel_event: object = None) -> tuple[int, list[tuple[int, str]]]:
            del cancel_event
            seen_paths.append(path)
            self.assertEqual(max_pages, 25)
            self.assertTrue(os.path.exists(path))
            return 4, [(1, "Титул"), (2, "")]

        req = _make_multipart_request(
            b"%PDF-1.7\nbody", fields={"max_pages": "25"}, filename="big.pdf", path="/v1/ocr/pdf-text"
        )
        with patch.object(ocr_app, "extract_pdf_native_text", side_effect=fake_extract):
            resp = asyncio.run(ocr_app.ocr_pdf_text(req))
        assert isinstance(resp, ocr_app.PdfTextResponse)
        self.assertEqual(resp.totalPages, 4)
        self.assertEqual([(p.page, p.text) for p in resp.pages], [(1, "Титул"), (2, "")])
        self.assertEqual(len(seen_paths), 1)
        self.assertFalse(os.path.exists(seen_paths[0]))

        routes = {getattr(route, "path", "") for route in ocr_app.app.routes}
        self.assertIn("/v1/ocr/pdf-text", routes)
        self.assertIn("/ocr/pdf-text", routes)

    def test_health_returns_503_when_engine_hung(self) -> None:
        """Помеченный как зависший (hung) движок заставляет /health вернуть 503 (#1899)."""
        prev_ready = ocr_app.engine._ready
        prev_hung = ocr_app.engine._hung
        prev_reason = ocr_app.engine._hung_reason
        try:
            ocr_app.engine._ready = True
            ocr_app.engine.mark_hung("inference timeout")
            resp = asyncio.run(ocr_app.health())
            self.assertEqual(resp.status_code, 503)
            body = json.loads(resp.body.decode("utf-8"))
            self.assertEqual(body["status"], "unhealthy")
        finally:
            ocr_app.engine._ready = prev_ready
            ocr_app.engine._hung = prev_hung
            ocr_app.engine._hung_reason = prev_reason

    def test_run_with_client_guard_triggers_on_hang_when_worker_ignores_cancel(self) -> None:
        """Если C++-поток игнорирует cancel_event дольше cancel_grace_sec, guard вызывает on_hang и отдаёт 504."""
        import http_helpers

        release = threading.Event()
        hung_reasons: list[str] = []

        def stubborn_worker(_cancel: threading.Event) -> str:
            release.wait(timeout=5.0)
            return "late"

        async def _run() -> int:
            req = _make_multipart_request(b"x", filename="a.png", path="/v1/ocr/image")
            cancel_event = threading.Event()
            try:
                await http_helpers.run_with_client_guard(
                    req,
                    lambda: stubborn_worker(cancel_event),
                    cancel_event,
                    timeout_sec=0.05,
                    cancel_grace_sec=0.05,
                    on_hang=lambda reason: hung_reasons.append(reason),
                )
            except HTTPException as exc:
                return exc.status_code
            return 200

        try:
            status = asyncio.run(_run())
            self.assertEqual(status, 504)
            self.assertEqual(len(hung_reasons), 1)
        finally:
            release.set()

    def test_configure_ort_session_defaults_sets_threads_and_disables_spinning(self) -> None:
        """_configure_ort_session_defaults отключает busy-spin, CPU-арену и mem_pattern на CPU (#1899, #1941)."""
        import engine as ocr_engine

        captured_opts: list[object] = []

        class FakeSessionOptions:
            def __init__(self) -> None:
                self.intra_op_num_threads = 0
                self.inter_op_num_threads = 0
                self.enable_cpu_mem_arena = True
                self.enable_mem_pattern = True
                self.entries: dict[str, str] = {}

            def add_session_config_entry(self, key: str, value: str) -> None:
                self.entries[key] = value

        class FakeInferenceSession:
            def __init__(self, model_path: str, sess_options: object = None, **kwargs: object) -> None:
                del model_path, kwargs
                captured_opts.append(sess_options)

        fake_ort = SimpleNamespace(
            SessionOptions=FakeSessionOptions,
            InferenceSession=FakeInferenceSession,
        )
        # Имитируем ранний `from onnxruntime import InferenceSession` до инициализации движка (#1899).
        early_imported_ref = fake_ort.InferenceSession
        with patch.dict("sys.modules", {"onnxruntime": fake_ort}):
            ocr_engine._configure_ort_session_defaults(omp_threads=4, allow_spinning=False, device="cpu")
            early_imported_ref("model-cpu.onnx")
            ocr_engine._configure_ort_session_defaults(omp_threads=4, allow_spinning=False, device="cuda")
            early_imported_ref("model-cuda.onnx")

        self.assertEqual(len(captured_opts), 2)
        cpu_opts, cuda_opts = captured_opts
        assert isinstance(cpu_opts, FakeSessionOptions)
        assert isinstance(cuda_opts, FakeSessionOptions)
        self.assertEqual(cpu_opts.intra_op_num_threads, 4)
        self.assertEqual(cpu_opts.inter_op_num_threads, 1)
        self.assertFalse(cpu_opts.enable_cpu_mem_arena)
        self.assertFalse(cpu_opts.enable_mem_pattern)
        self.assertEqual(cpu_opts.entries.get("session.intra_op.allow_spinning"), "0")
        self.assertEqual(cpu_opts.entries.get("session.inter_op.allow_spinning"), "0")
        # В CUDA-режиме CPU-арена отключена, но mem_pattern оставляется на усмотрение CUDA EP.
        self.assertFalse(cuda_opts.enable_cpu_mem_arena)
        self.assertTrue(cuda_opts.enable_mem_pattern)

    def test_engine_initialize_forces_det_limit_type_max_and_syncs_global_max_side(self) -> None:
        """OcrEngine.initialize передаёт Det.limit_type='max', Global.max_side_len >= limit_side_len и disable CPU arena (#1941)."""
        import engine as ocr_engine

        captured_params: list[dict[str, object]] = []

        class FakeRapidOCR:
            def __init__(self, params: dict[str, object]) -> None:
                captured_params.append(dict(params))

        fake_enum = SimpleNamespace(
            SERVER="server",
            MOBILE="mobile",
            CYRILLIC="cyrillic",
            ESLAV="eslav",
            ONNXRUNTIME="onnxruntime",
            PPOCRV5="ppocrv5",
            CH="ch",
        )
        with patch.dict(os.environ, {"OCR_LIMIT_SIDE_LEN": "2048", "OCR_DEVICE": "cpu"}, clear=True):
            cfg = load_config()
        eng = ocr_engine.OcrEngine(cfg)
        with (
            patch.object(ocr_engine, "RapidOCR", FakeRapidOCR),
            patch.object(ocr_engine, "RapidOrientation", None),
            patch.object(ocr_engine, "ModelType", fake_enum),
            patch.object(ocr_engine, "LangRec", fake_enum),
            patch.object(ocr_engine, "EngineType", fake_enum),
            patch.object(ocr_engine, "OCRVersion", fake_enum),
            patch.object(ocr_engine, "LangDet", fake_enum),
            patch.object(ocr_engine, "_configure_ort_session_defaults") as ort_mock,
        ):
            eng.initialize()

        ort_mock.assert_called_once_with(cfg.omp_threads, cfg.allow_spinning, device="cpu")
        self.assertEqual(len(captured_params), 1)
        params = captured_params[0]
        self.assertEqual(params["Det.limit_type"], "max")
        self.assertEqual(params["Det.limit_side_len"], 2048)
        self.assertEqual(params["Global.max_side_len"], 2048)
        self.assertFalse(params["EngineConfig.onnxruntime.enable_cpu_mem_arena"])

    def test_trim_process_memory_calls_gc_and_linux_malloc_trim(self) -> None:
        """trim_process_memory запускает gc.collect и на Linux вызывает libc.malloc_trim(0) (#1941)."""
        import engine as ocr_engine

        prev_handle = ocr_engine._libc_handle
        prev_loaded = ocr_engine._libc_loaded
        try:
            ocr_engine._libc_handle = None
            ocr_engine._libc_loaded = False

            with patch.object(ocr_engine.sys, "platform", "win32"), patch.object(
                ocr_engine.gc, "collect"
            ) as gc_mock:
                self.assertFalse(ocr_engine.trim_process_memory())
                gc_mock.assert_called_once()

            fake_libc = MagicMock()
            fake_libc.malloc_trim.return_value = 1
            ocr_engine._libc_handle = None
            ocr_engine._libc_loaded = False
            with (
                patch.object(ocr_engine.sys, "platform", "linux"),
                patch.object(ocr_engine.ctypes, "CDLL", return_value=fake_libc),
                patch.object(ocr_engine.gc, "collect") as gc_mock,
            ):
                self.assertTrue(ocr_engine.trim_process_memory())
                gc_mock.assert_called_once()
                fake_libc.malloc_trim.assert_called_once_with(0)
        finally:
            ocr_engine._libc_handle = prev_handle
            ocr_engine._libc_loaded = prev_loaded

    def test_dockerfile_limits_glibc_malloc_arenas(self) -> None:
        """Dockerfile выставляет MALLOC_ARENA_MAX=2 для ограничения фрагментации RSS без swap (#1941)."""
        dockerfile = (Path(__file__).resolve().parent / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("MALLOC_ARENA_MAX=2", dockerfile)

    def test_ocr_image_and_pdf_pages_trim_memory_after_processing(self) -> None:
        """/v1/ocr/image и /v1/ocr/pdf-pages вызывают trim_process_memory() в finally после обработки (#1941)."""
        img_buf = io.BytesIO()
        Image.new("RGB", (64, 32), color=(255, 255, 255)).save(img_buf, format="PNG")
        img_req = _make_multipart_request(img_buf.getvalue(), filename="sample.png", path="/v1/ocr/image")
        fake_res = ocr_app.OcrPageResult(page=1, text="Тест", confidence=0.95, rotation=0)

        with (
            patch.object(ocr_app.engine, "recognize_page", return_value=fake_res),
            patch.object(ocr_app, "trim_process_memory") as trim_img_mock,
        ):
            resp = asyncio.run(ocr_app.ocr_image(img_req))
        assert isinstance(resp, ocr_app.OcrResponse)
        trim_img_mock.assert_called_once()

        pdf_req = _make_multipart_request(
            b"%PDF-1.7\nbody", fields={"pages": "1"}, filename="sample.pdf", path="/v1/ocr/pdf-pages"
        )
        fake_page = PreparedPage(page=1, image=Image.new("RGB", (64, 32), color=(255, 255, 255)))
        with (
            patch.object(
                ocr_app,
                "iter_pdf_pages",
                return_value=(1, ((1, fake_page, None) for _ in range(1))),
            ),
            patch.object(ocr_app.engine, "recognize_page", return_value=fake_res),
            patch.object(ocr_app, "trim_process_memory") as trim_pdf_mock,
        ):
            pdf_resp = asyncio.run(ocr_app.ocr_pdf_pages(pdf_req))
        assert isinstance(pdf_resp, ocr_app.OcrResponse)
        trim_pdf_mock.assert_called_once()

    def test_http_disconnect_triggers_on_hang_without_waiting_full_timeout(self) -> None:
        """При http.disconnect зависший C++-поток ждётся только cancel_grace_sec, не весь timeout_sec (#1899)."""
        import http_helpers

        release = threading.Event()
        hung_reasons: list[str] = []

        def stubborn_worker() -> str:
            release.wait(timeout=5.0)
            return "late"

        async def _run() -> None:
            disconnect_ev = asyncio.Event()
            req = _make_multipart_request(
                b"x", filename="a.png", path="/v1/ocr/image", disconnect_event=disconnect_ev
            )
            cancel_event = threading.Event()
            task = asyncio.create_task(
                http_helpers.run_with_client_guard(
                    req,
                    stubborn_worker,
                    cancel_event,
                    timeout_sec=10.0,
                    cancel_grace_sec=0.05,
                    on_hang=lambda reason: hung_reasons.append(reason),
                )
            )
            await asyncio.sleep(0.02)
            disconnect_ev.set()
            with self.assertRaises(http_helpers.ClientDisconnectedError):
                await asyncio.wait_for(task, timeout=1.0)

        try:
            asyncio.run(_run())
            self.assertEqual(len(hung_reasons), 1)
        finally:
            release.set()

    def test_pdf_info_rejects_503_when_engine_hung(self) -> None:
        """/v1/ocr/pdf-info отклоняет запросы с 503, если движок помечен зависшим (hung, #1899)."""
        prev_hung = ocr_app.engine._hung
        try:
            ocr_app.engine._hung = True
            req = _make_multipart_request(b"%PDF-1.7\nbody", filename="a.pdf", path="/v1/ocr/pdf-info")
            with patch.object(ocr_app, "_schedule_cuda_restart_if_needed") as sched_mock:
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(ocr_app.ocr_pdf_info(req))
            self.assertEqual(ctx.exception.status_code, 503)
            sched_mock.assert_called_once()
        finally:
            ocr_app.engine._hung = prev_hung


if __name__ == "__main__":
    unittest.main()
