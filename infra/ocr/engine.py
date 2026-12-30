"""Движок локального OCR на базе RapidOCR (PP-OCRv5 ONNX) и автоповорота (#1246).

Обеспечивает:
- офлайн-предзагрузку весов на этапе сборки Docker-образа (`preload_models`);
- потокобезопасный инференс (ONNX Runtime CPU или CUDA);
- умный автоповорот целой страницы `0°/90°/180°/270°` с защитой от ложных
  переворотов на крупноформатных строительных чертежах (A2/A1).
"""

from __future__ import annotations

import ctypes
import gc
import logging
import os
import sys
import threading
import time
from dataclasses import dataclass

import numpy as np
from PIL import Image

logger = logging.getLogger("nodus_ocr")

# Маркеры фатальных ошибок CUDA/cuDNN в текстах исключений ONNX Runtime (#1663).
_CUDA_FATAL_MARKERS = (
    "cuda failure",
    "cudaerror",
    "out of memory",
    "cudnn_status",
    "bfcarena",
    "failed to allocate memory",
)


def _load_cuda_runtime() -> object | None:
    """Загружает `libcudart` для проверки состояния CUDA после инференса (#1663).

    Возвращает `None` в CPU-окружениях и на хостах без CUDA-рантайма.
    """
    for soname in ("libcudart.so.13", "libcudart.so.12", "libcudart.so"):
        try:
            lib = ctypes.CDLL(soname)
            lib.cudaPeekAtLastError.restype = ctypes.c_int
            lib.cudaGetLastError.restype = ctypes.c_int
            return lib
        except OSError:
            continue
    return None


def _is_cuda_runtime_exception(exc: BaseException) -> bool:
    """Распознаёт фатальные ошибки CUDA/VRAM в исключениях ONNX Runtime."""
    msg = str(exc).lower()
    return any(marker in msg for marker in _CUDA_FATAL_MARKERS)


_ort_patch_lock = threading.Lock()
_ort_runtime_settings: dict[str, object] = {
    "omp_threads": 4,
    "allow_spinning": False,
    "device": "cpu",
}
_libc_lock = threading.Lock()
_libc_handle: object | None = None
_libc_loaded = False


def trim_process_memory() -> bool:
    """Запускает сборку мусора Python и просит glibc (`malloc_trim(0)`) вернуть свободную кучу ОС (#1941).

    Критично для контейнера с `memswap_limit == memory` (без swap, #1773) при обработке
    десятков тысяч изображений переменного размера. На не-Linux платформах возвращает `False`.
    """
    gc.collect()
    if not sys.platform.startswith("linux"):
        return False
    global _libc_handle, _libc_loaded
    with _libc_lock:
        if not _libc_loaded:
            _libc_loaded = True
            try:
                lib = ctypes.CDLL("libc.so.6")
                lib.malloc_trim.argtypes = [ctypes.c_size_t]
                lib.malloc_trim.restype = ctypes.c_int
                _libc_handle = lib
            except (OSError, AttributeError):
                _libc_handle = None
        lib = _libc_handle
    if lib is None:
        return False
    try:
        return bool(lib.malloc_trim(0))  # type: ignore[attr-defined]
    except Exception:
        return False


def _configure_ort_session_defaults(
    omp_threads: int,
    allow_spinning: bool,
    *,
    device: str = "cpu",
) -> None:
    """Настраивает дефолты ONNX Runtime для всех сессий процесса (RapidOCR и RapidOrientation, #1899, #1941).

    Патчит `ort.InferenceSession.__init__` на месте (а не атрибут модуля), поэтому действует
    даже для модулей, уже выполнивших `from onnxruntime import InferenceSession` до старта
    (например, `rapid_orientation`). Исключает `pthread_setaffinity_np failed`, отключает
    busy-spin пула потоков (`session.intra_op/inter_op.allow_spinning = 0`), фиксирует
    `enable_cpu_mem_arena = False` и для CPU-режима отключает `enable_mem_pattern`
    (защита от раздувания RSS на изображениях переменного размера).
    """
    _ort_runtime_settings["omp_threads"] = max(1, int(omp_threads))
    _ort_runtime_settings["allow_spinning"] = bool(allow_spinning)
    _ort_runtime_settings["device"] = str(device).strip().lower() or "cpu"
    try:
        import onnxruntime as ort
    except ImportError:
        return
    with _ort_patch_lock:
        session_cls = ort.InferenceSession
        if getattr(session_cls, "_nodus_ort_init_patched", False):
            return
        orig_init = session_cls.__init__

        def _patched_init(self, path_or_bytes, sess_options=None, *args, **kwargs):  # type: ignore[no-untyped-def]
            so = sess_options if sess_options is not None else ort.SessionOptions()
            threads = int(_ort_runtime_settings["omp_threads"])  # type: ignore[arg-type]
            spin = "1" if _ort_runtime_settings["allow_spinning"] else "0"
            is_cpu = _ort_runtime_settings.get("device") != "cuda"
            if getattr(so, "intra_op_num_threads", 0) <= 0:
                so.intra_op_num_threads = threads
            if getattr(so, "inter_op_num_threads", 0) <= 0:
                so.inter_op_num_threads = 1
            if hasattr(so, "enable_cpu_mem_arena"):
                so.enable_cpu_mem_arena = False
            if is_cpu and hasattr(so, "enable_mem_pattern"):
                so.enable_mem_pattern = False
            for entry_key in ("session.intra_op.allow_spinning", "session.inter_op.allow_spinning"):
                try:
                    so.add_session_config_entry(entry_key, spin)
                except Exception:
                    pass
            orig_init(self, path_or_bytes, so, *args, **kwargs)

        session_cls.__init__ = _patched_init  # type: ignore[method-assign]
        setattr(session_cls, "_nodus_ort_init_patched", True)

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
        self._cuda_failed = False
        self._cuda_error_reason: str | None = None
        self._hung = False
        self._hung_reason: str | None = None
        self._cudart: object | None = None

    @property
    def ready(self) -> bool:
        """Возвращает True после успешной инициализации моделей, при исправной CUDA и без зависания."""
        return self._ready and not self._cuda_failed and not self._hung

    @property
    def cuda_failed(self) -> bool:
        """Возвращает True, если CUDA-контекст перешёл в состояние фатальной ошибки (OOM и т.п.)."""
        return self._cuda_failed

    @property
    def hung(self) -> bool:
        """Возвращает True, если инференс не ответил на отмену и процесс помечен на рестарт (#1899)."""
        return self._hung

    def mark_hung(self, reason: str) -> None:
        """Помечает воркер зависшим (/health → 503) для автоматического перезапуска (#1899)."""
        self._hung = True
        self._ready = False
        self._hung_reason = reason
        logger.error("Зависание инференса OCR — воркер помечен нездоровым: %s", reason)

    def _trip_cuda_failure(self, reason: str, cause: BaseException | None = None) -> None:
        """Фиксирует фатальный сбой CUDA, переводит /health в 503 и бросает MemoryError (#1663)."""
        self._cuda_failed = True
        self._ready = False
        self._cuda_error_reason = reason
        logger.error("Фатальный сбой CUDA OCR — воркер помечен нездоровым: %s", reason)
        if cause is not None:
            raise MemoryError(reason) from cause
        raise MemoryError(reason)

    def _assert_cuda_healthy(self, stage: str) -> None:
        """Проверяет состояние CUDA-рантайма (ловит тихий sticky CUDA OOM без исключения Python)."""
        if self.config.device != "cuda":
            return
        if self._cuda_failed:
            raise MemoryError(self._cuda_error_reason or "CUDA-контекст OCR повреждён")
        if self._cudart is None:
            return
        code = int(self._cudart.cudaPeekAtLastError())  # type: ignore[attr-defined]
        if code != 0:
            # Сбрасываем буфер последней ошибки и навсегда помечаем воркер нездоровым:
            # на WDDM/WSL2 после cudaErrorMemoryAllocation контекст остаётся неконсистентным.
            self._cudart.cudaGetLastError()  # type: ignore[attr-defined]
            self._trip_cuda_failure(
                f"Сбой CUDA при OCR ({stage}, код={code}): требуется перезапуск воркера"
            )

    def _invoke_ocr_unlocked(
        self,
        arr: np.ndarray,
        *,
        use_det: bool,
        use_cls: bool,
        use_rec: bool,
    ) -> object:
        """Выполняет вызов RapidOCR под `self._lock` с защитой от тихого CUDA OOM (#1663)."""
        assert self._ocr is not None, "OcrEngine не инициализирован"
        self._assert_cuda_healthy("before_infer")
        try:
            res = self._ocr(arr, use_det=use_det, use_cls=use_cls, use_rec=use_rec)
        except Exception as exc:
            if self.config.device == "cuda":
                cuda_code = (
                    int(self._cudart.cudaGetLastError())  # type: ignore[attr-defined]
                    if self._cudart is not None
                    else 0
                )
                if cuda_code != 0 or _is_cuda_runtime_exception(exc):
                    self._trip_cuda_failure(
                        f"Исключение CUDA при OCR (код={cuda_code}): {type(exc).__name__}",
                        cause=exc,
                    )
            raise
        self._assert_cuda_healthy("after_infer")
        return res

    def initialize(self) -> None:
        """Загружает модели детекции, распознавания и ориентации в память."""
        with self._lock:
            if self._cuda_failed:
                raise MemoryError(self._cuda_error_reason or "CUDA-контекст OCR повреждён")
            if self._ready:
                return
            if RapidOCR is None:
                raise RuntimeError("Пакет rapidocr не установлен в текущем окружении")
            os.environ.setdefault("OMP_NUM_THREADS", str(self.config.omp_threads))
            # Явные лимиты потоков ONNX Runtime (работает и для RapidOrientation без affinity-ошибок, #1899).
            os.environ["ORT_INTRA_OP_NUM_THREADS"] = str(self.config.omp_threads)
            os.environ["ORT_INTER_OP_NUM_THREADS"] = "1"
            # PASSIVE убирает OpenMP busy-spin под cgroup CPU-лимитом (#1499).
            os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")
            _configure_ort_session_defaults(
                self.config.omp_threads,
                getattr(self.config, "allow_spinning", False),
                device=self.config.device,
            )
            det_type = ModelType.SERVER if self.config.det_model == "server" else ModelType.MOBILE
            rec_lang = LangRec.CYRILLIC if self.config.rec_lang == "cyrillic" else LangRec.ESLAV
            use_cuda = self.config.device == "cuda"

            params: dict[str, object] = {
                "Global.use_cls": self.config.use_line_cls,
                # Синхронизируем потолок Global-препроцессора с Det.limit_side_len, чтобы сканы A4/чертежи
                # не сжимались до дефолтных 2000 px до детектора (#1941).
                "Global.max_side_len": max(self.config.limit_side_len, 2000),
                "EngineConfig.onnxruntime.intra_op_num_threads": self.config.omp_threads,
                "EngineConfig.onnxruntime.inter_op_num_threads": 1,
                "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
                "EngineConfig.onnxruntime.use_cuda": use_cuda,
                "Det.engine_type": EngineType.ONNXRUNTIME,
                "Det.ocr_version": OCRVersion.PPOCRV5,
                "Det.lang_type": LangDet.CH,
                "Det.model_type": det_type,
                "Det.limit_side_len": self.config.limit_side_len,
                # Обязательно `max` (#1941): дефолт `min` в rapidocr==3.10.0 апскейлит короткую сторону
                # любого изображения < 2048 px до 2048 px без потолка на длинную (узкий скриншот 1200×180
                # превращается в 13664×2048 → OOM kill exit=137, а 640px префильтр — в 3648×2048).
                "Det.limit_type": "max",
                "Det.unclip_ratio": self.config.unclip_ratio,
                "Det.box_thresh": self.config.box_thresh,
                "Rec.engine_type": EngineType.ONNXRUNTIME,
                "Rec.ocr_version": OCRVersion.PPOCRV5,
                "Rec.lang_type": rec_lang,
                "Rec.model_type": ModelType.MOBILE,
            }
            if use_cuda:
                # Экономная стратегия арены и быстрый подбор алгоритма свёртки (#1663):
                # дефолтные kNextPowerOfTwo + EXHAUSTIVE в RapidOCR выделяют гигабайтные
                # буферы на крупных чертежах A1 и провоцируют CUDA failure 2 (OOM).
                params["EngineConfig.onnxruntime.cuda_ep_cfg.arena_extend_strategy"] = (
                    "kSameAsRequested"
                )
                params["EngineConfig.onnxruntime.cuda_ep_cfg.cudnn_conv_algo_search"] = "HEURISTIC"
                if self.config.cuda_mem_limit_mb > 0:
                    params["EngineConfig.onnxruntime.cuda_ep_cfg.gpu_mem_limit"] = (
                        self.config.cuda_mem_limit_mb * 1024 * 1024
                    )
                self._cudart = _load_cuda_runtime()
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
            res = self._invoke_ocr_unlocked(
                np.array(probe), use_det=True, use_cls=False, use_rec=False
            )
        finally:
            if probe is not img:
                probe.close()
        if not res or getattr(res, "boxes", None) is None:
            return 0
        return len(res.boxes)  # type: ignore[attr-defined]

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
        res = self._invoke_ocr_unlocked(
            arr,
            use_det=True,
            use_cls=self.config.use_line_cls,
            use_rec=True,
        )
        if not res or not getattr(res, "txts", None):
            return [], [], []
        raw_boxes = getattr(res, "boxes", None)
        boxes = raw_boxes.tolist() if hasattr(raw_boxes, "tolist") else list(raw_boxes or [])
        texts = [str(t) for t in res.txts]  # type: ignore[attr-defined]
        scores = [float(s) for s in (getattr(res, "scores", None) or [])]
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
        if self._cuda_failed:
            raise MemoryError(self._cuda_error_reason or "CUDA-контекст OCR повреждён")
        if not self._ready:
            self.initialize()

        with self._lock:
            self._assert_cuda_healthy("recognize_page")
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
