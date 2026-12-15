"""Движок локального OCR на базе RapidOCR (PP-OCRv5 ONNX) и автоповорота (#1246).

Обеспечивает:
- офлайн-предзагрузку весов на этапе сборки Docker-образа (`preload_models`);
- потокобезопасный инференс (ONNX Runtime CPU или CUDA);
- умный автоповорот целой страницы `0°/90°/180°/270°` с защитой от ложных
  переворотов на крупноформатных строительных чертежах (A2/A1).
"""

from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass

import numpy as np
from PIL import Image

try:
    from rapid_orientation import RapidOrientation
    from rapidocr import EngineType, LangDet, LangRec, ModelType, OCRVersion, RapidOCR
except ImportError:  # pragma: no cover - на хосте без ONNX/RapidOCR unit-тесты мокируют движок
    RapidOrientation = None  # type: ignore[assignment,misc]
    EngineType = LangDet = LangRec = ModelType = OCRVersion = RapidOCR = None  # type: ignore[assignment,misc]

from config import OcrServiceConfig
from tiling import PreparedPage, clamp_image_size, run_tiled_ocr


class OcrCancelledError(Exception):
    """Исключение кооперативной отмены распознавания страницы по `cancel_event`."""


@dataclass(frozen=True)
class OcrPageResult:
    """Результат распознавания одной страницы документа или изображения."""

    page: int
    text: str
    confidence: float
    rotation: int
    error: str | None = None
    skipped: bool = False


class OcrEngine:
    """Потокобезопасная обёртка над RapidOCR PP-OCRv5 и RapidOrientation."""

    def __init__(self, config: OcrServiceConfig) -> None:
        self.config = config
        self._lock = threading.Lock()
        self._ocr: RapidOCR | None = None
        self._ori: RapidOrientation | None = None
        self._ready = False

    @property
    def ready(self) -> bool:
        """Возвращает True после успешной инициализации всех ONNX-сессий."""
        return self._ready

    def initialize(self) -> None:
        """Загружает модели детекции, распознавания и ориентации в память."""
        with self._lock:
            if self._ready:
                return
            if RapidOCR is None:
                raise RuntimeError("Пакет rapidocr не установлен в текущем окружении")
            os.environ.setdefault("OMP_NUM_THREADS", str(self.config.omp_threads))
            # PASSIVE убирает OpenMP busy-spin под cgroup CPU-лимитом: без него 2+ воркера
            # сжигают квоту на spin-wait и упираются в CFS throttling (#1499).
            os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")
            det_type = ModelType.SERVER if self.config.det_model == "server" else ModelType.MOBILE
            rec_lang = LangRec.CYRILLIC if self.config.rec_lang == "cyrillic" else LangRec.ESLAV
            use_cuda = self.config.device == "cuda"

            params: dict[str, object] = {
                "Global.use_cls": self.config.use_line_cls,
                "EngineConfig.onnxruntime.intra_op_num_threads": self.config.omp_threads,
                "EngineConfig.onnxruntime.inter_op_num_threads": 1,
                "EngineConfig.onnxruntime.use_cuda": use_cuda,
                "Det.engine_type": EngineType.ONNXRUNTIME,
                "Det.ocr_version": OCRVersion.PPOCRV5,
                "Det.lang_type": LangDet.CH,
                "Det.model_type": det_type,
                "Det.limit_side_len": self.config.limit_side_len,
                "Det.unclip_ratio": self.config.unclip_ratio,
                "Det.box_thresh": self.config.box_thresh,
                "Rec.engine_type": EngineType.ONNXRUNTIME,
                "Rec.ocr_version": OCRVersion.PPOCRV5,
                "Rec.lang_type": rec_lang,
                "Rec.model_type": ModelType.MOBILE,
            }
            self._ocr = RapidOCR(params=params)
            self._ori = (
                RapidOrientation()
                if self.config.use_doc_ori and RapidOrientation is not None
                else None
            )
            self._ready = True

    def _detect_text_boxes_unlocked(self, img: Image.Image) -> int:
        """Быстрый det-only проход на уменьшенной копии (~640px) без запуска `rec` (#1250).

        Возвращает число обнаруженных текстовых прямоугольников; используется для
        отсечения фото стройки, мемов и текстур до тяжёлого этапа распознавания.
        """
        assert self._ocr is not None, "OcrEngine не инициализирован"
        probe = clamp_image_size(img, self.config.prefilter_max_side)
        try:
            res = self._ocr(np.array(probe), use_det=True, use_cls=False, use_rec=False)
        finally:
            if probe is not img:
                probe.close()
        if not res or res.boxes is None:
            return 0
        return len(res.boxes)

    def _run_raw_ocr(
        self,
        arr: np.ndarray,
    ) -> tuple[list[list[list[float]]], list[str], list[float]]:
        """Запускает базовый RapidOCR на numpy-массиве изображения.

        В `rapidocr==3.10.0` вызов `RapidOCR.__call__` через `update_params`
        мутирует атрибуты `self` (`use_det`/`use_cls`/`use_rec`) для всех
        переданных не-None параметров. После det-only префильтра (`use_rec=False`)
        явно восстанавливаем все три флага на каждом полном запуске.
        """
        assert self._ocr is not None, "OcrEngine не инициализирован"
        res = self._ocr(
            arr,
            use_det=True,
            use_cls=self.config.use_line_cls,
            use_rec=True,
        )
        if not res or not res.txts:
            return [], [], []
        boxes = res.boxes.tolist() if hasattr(res.boxes, "tolist") else list(res.boxes or [])
        texts = [str(t) for t in res.txts]
        scores = [float(s) for s in (res.scores or [])]
        return boxes, texts, scores

    def _run_page_ocr(
        self,
        img: Image.Image,
        *,
        cancel_event: threading.Event | None = None,
    ) -> tuple[str, float]:
        """Распознаёт одно изображение с учётом настройки тайлинга и кооперативной отмены."""
        if cancel_event is not None and cancel_event.is_set():
            return "", 0.0
        if self.config.tile_enabled:
            texts, scores = run_tiled_ocr(
                self._run_raw_ocr,
                img,
                tile_threshold=self.config.tile_threshold,
                tile_size=self.config.tile_size,
                overlap=self.config.tile_overlap,
                cancel_event=cancel_event,
            )
        else:
            _, texts, scores = self._run_raw_ocr(np.array(img))
        clean_lines = [line.strip() for line in texts if line and line.strip()]
        text = "\n".join(clean_lines)
        confidence = round(sum(scores) / len(scores), 4) if scores else 0.0
        return text, confidence

    def _should_use_doc_ori(self, prepared: PreparedPage) -> bool:
        """Отключает слепой doc_ori для крупноформатных чертежей (> A3)."""
        if not self._ori:
            return False
        if prepared.width_pt is not None and prepared.height_pt is not None:
            if max(prepared.width_pt, prepared.height_pt) > self.config.doc_ori_max_pt:
                return False
        return True

    def recognize_page(
        self,
        prepared: PreparedPage,
        *,
        prefilter: bool = False,
        text_presence_only: bool = False,
        cancel_event: threading.Event | None = None,
    ) -> OcrPageResult:
        """Распознаёт подготовленную страницу с умным автоповоротом и защитой от деградации.

        При `prefilter=True` или `text_presence_only=True` сначала запускается только детектор
        текстовых боксов (`det`) на уменьшенной копии (~640px): если боксов меньше
        `prefilter_min_boxes`, страница немедленно возвращается со статусом `skipped=True`.
        При установленном `cancel_event` кооперативно прерывает распознавание до тяжёлых шагов.
        """
        if cancel_event is not None and cancel_event.is_set():
            return OcrPageResult(
                page=prepared.page,
                text="",
                confidence=0.0,
                rotation=0,
                error="Операция отменена",
            )
        if not self._ready:
            self.initialize()

        with self._lock:
            if cancel_event is not None and cancel_event.is_set():
                return OcrPageResult(
                    page=prepared.page,
                    text="",
                    confidence=0.0,
                    rotation=0,
                    error="Операция отменена",
                )
            img = prepared.image
            if prefilter or text_presence_only:
                boxes_count = self._detect_text_boxes_unlocked(img)
                if boxes_count < self.config.prefilter_min_boxes:
                    return OcrPageResult(
                        page=prepared.page,
                        text="",
                        confidence=0.0,
                        rotation=0,
                        skipped=True,
                    )
                if text_presence_only:
                    return OcrPageResult(
                        page=prepared.page,
                        text="",
                        confidence=0.0,
                        rotation=0,
                        skipped=False,
                    )
            rotation = 0
            predicted_rot = 0

            if self._should_use_doc_ori(prepared) and self._ori is not None:
                try:
                    ori_label, _ = self._ori(np.array(img))
                    if str(ori_label) in ("90", "180", "270"):
                        predicted_rot = int(str(ori_label))
                except Exception:
                    predicted_rot = 0

            if cancel_event is not None and cancel_event.is_set():
                raise OcrCancelledError("Распознавание страницы отменено")

            if predicted_rot in (90, 180, 270):
                # Сравниваем повёрнутую и исходную ориентацию: защищаемся от ложных поворотов
                # (например на плотных графических схемах или бланках с крупным логотипом).
                rotated_img = img.rotate(predicted_rot, expand=True)
                try:
                    rot_text, rot_conf = self._run_page_ocr(rotated_img, cancel_event=cancel_event)
                finally:
                    rotated_img.close()
                if cancel_event is not None and cancel_event.is_set():
                    return OcrPageResult(
                        page=prepared.page,
                        text="",
                        confidence=0.0,
                        rotation=0,
                        error="Операция отменена",
                    )
                if rot_conf >= 0.85 and len(rot_text) >= 40:
                    return OcrPageResult(
                        page=prepared.page,
                        text=rot_text,
                        confidence=rot_conf,
                        rotation=predicted_rot,
                    )
                orig_text, orig_conf = self._run_page_ocr(img, cancel_event=cancel_event)
                if orig_conf > rot_conf or (orig_conf >= rot_conf - 0.03 and len(orig_text) > len(rot_text)):
                    return OcrPageResult(
                        page=prepared.page,
                        text=orig_text,
                        confidence=orig_conf,
                        rotation=0,
                    )
                return OcrPageResult(
                    page=prepared.page,
                    text=rot_text,
                    confidence=rot_conf,
                    rotation=predicted_rot,
                )

            text, conf = self._run_page_ocr(img, cancel_event=cancel_event)
            return OcrPageResult(
                page=prepared.page,
                text=text,
                confidence=conf,
                rotation=rotation,
            )


def preload_models() -> None:
    """Предзагружает ONNX-веса во время `docker build` для 100% офлайн-старта (I11).

    RapidOCR v3 скачивает ONNX-файлы лениво при первом инференсе, поэтому выполняем
    короткий прогон пустого растра, чтобы все веса гарантированно легли в образ.
    """
    from config import load_config

    started = time.perf_counter()
    cfg = load_config()
    engine = OcrEngine(cfg)
    engine.initialize()
    dummy = np.full((64, 64, 3), 255, dtype=np.uint8)
    engine._run_raw_ocr(dummy)
    if engine._ori is not None:
        engine._ori(dummy)
    elapsed = time.perf_counter() - started
    print(
        f"Preloaded RapidOCR models: det={cfg.det_model}, rec={cfg.rec_lang}, "
        f"doc_ori={cfg.use_doc_ori}, device={cfg.device} in {elapsed:.2f}s"
    )
