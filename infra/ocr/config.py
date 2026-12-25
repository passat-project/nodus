"""Конфигурация локального OCR-микросервиса Nodus (#1246).

Все параметры читаются из переменных окружения и имеют безопасные значения по умолчанию,
подобранные по результатам бенчмарков на реальных письмах и чертежах проектной компании.
"""

from __future__ import annotations

import os
from dataclasses import dataclass


def _int_env(name: str, default: int, min_value: int, max_value: int) -> int:
    """Читает целочисленную переменную окружения с защитой диапазона."""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"Некорректное целое значение {name}={raw!r}") from exc
    return max(min_value, min(max_value, value))


def _float_env(name: str, default: float, min_value: float, max_value: float) -> float:
    """Читает вещественную переменную окружения с защитой диапазона."""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"Некорректное число {name}={raw!r}") from exc
    return max(min_value, min(max_value, value))


def _bool_env(name: str, default: bool) -> bool:
    """Читает булеву переменную окружения."""
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class OcrServiceConfig:
    """Параметры работы локального сервиса распознавания текста."""

    host: str
    port: int
    auth_token: str
    allow_unauthenticated: bool
    det_model: str
    rec_lang: str
    use_line_cls: bool
    use_doc_ori: bool
    doc_ori_max_pt: float
    pdf_dpi: int
    limit_side_len: int
    unclip_ratio: float
    box_thresh: float
    max_render_side: int
    max_image_pixels: int
    max_upload_bytes: int
    max_pages_per_request: int
    request_timeout_sec: float
    cancel_grace_sec: float
    exit_on_hang: bool
    allow_spinning: bool
    large_upload_spool_bytes: int
    large_tmp_dir: str
    omp_threads: int
    workers: int
    device: str
    cuda_mem_limit_mb: int
    cuda_exit_on_failure: bool
    tile_enabled: bool
    tile_threshold: int
    tile_size: int
    tile_overlap: int
    prefilter_max_side: int
    prefilter_min_boxes: int


def load_config() -> OcrServiceConfig:
    """Собирает и валидирует конфигурацию сервиса из переменных окружения."""
    det_model = os.environ.get("OCR_DET_MODEL", "server").strip().lower()
    if det_model not in ("mobile", "server"):
        raise ValueError(f"OCR_DET_MODEL должен быть 'mobile' или 'server', получено: {det_model!r}")

    rec_lang = os.environ.get("OCR_REC_LANG", "cyrillic").strip().lower()
    if rec_lang not in ("cyrillic", "eslav"):
        raise ValueError(f"OCR_REC_LANG должен быть 'cyrillic' или 'eslav', получено: {rec_lang!r}")

    device = os.environ.get("OCR_DEVICE", "cpu").strip().lower()
    if device not in ("cpu", "cuda"):
        raise ValueError(f"OCR_DEVICE должен быть 'cpu' или 'cuda', получено: {device!r}")

    return OcrServiceConfig(
        host=os.environ.get("HOST", "0.0.0.0").strip() or "0.0.0.0",
        port=_int_env("PORT", 9008, 1, 65535),
        auth_token=os.environ.get("AUTH_TOKEN", "").strip(),
        # Fail-closed по умолчанию (#1246 security): без AUTH_TOKEN POST-запросы отклоняются 503.
        allow_unauthenticated=_bool_env("OCR_ALLOW_UNAUTHENTICATED", False),
        det_model=det_model,
        rec_lang=rec_lang,
        # Китайский line-cls ошибочно переворачивает курсивные русские строки на 180° —
        # по умолчанию выключен, поворот целой страницы делает doc_ori с проверкой качества.
        use_line_cls=_bool_env("OCR_USE_LINE_CLS", False),
        use_doc_ori=_bool_env("OCR_USE_DOC_ORI", True),
        # Для листов больше A3 (> 1000 pt, т.е. чертежи A2/A1) слепой doc_ori отключается:
        # на чертежах с 90% линий труб и мелким текстом он даёт ложные перевороты.
        doc_ori_max_pt=_float_env("OCR_DOC_ORI_MAX_PT", 1000.0, 200.0, 10000.0),
        pdf_dpi=_int_env("OCR_PDF_DPI", 220, 100, 400),
        limit_side_len=_int_env("OCR_LIMIT_SIDE_LEN", 2048, 640, 4096),
        unclip_ratio=_float_env("OCR_UNCLIP_RATIO", 1.5, 1.0, 2.5),
        box_thresh=_float_env("OCR_BOX_THRESH", 0.5, 0.1, 0.9),
        max_render_side=_int_env("OCR_MAX_RENDER_SIDE", 4200, 1200, 8000),
        max_image_pixels=_int_env("OCR_MAX_IMAGE_PIXELS", 45_000_000, 1_000_000, 120_000_000),
        max_upload_bytes=_int_env("OCR_MAX_UPLOAD_BYTES", 500 * 1024 * 1024, 1_048_576, 600 * 1024 * 1024),
        max_pages_per_request=_int_env("OCR_MAX_PAGES_PER_REQUEST", 20, 1, 50),
        # Серверный потолок времени выполнения одного HTTP-запроса OCR (#1706, #1899):
        # строго меньше клиентского OCR_TIMEOUT_MS (180 с), чтобы сервер отвечал 504 до обрыва клиента.
        request_timeout_sec=_float_env("OCR_REQUEST_TIMEOUT_SEC", 150.0, 5.0, 1800.0),
        # Сколько секунд ждём кооперативного выхода рабочего потока после таймаута; при превышении — watchdog рестарта (#1899).
        cancel_grace_sec=_float_env("OCR_CANCEL_GRACE_SEC", 15.0, 1.0, 120.0),
        # Завершать процесс с кодом 1 при зависании C++ инференса сверх cancel_grace_sec (#1899).
        exit_on_hang=_bool_env("OCR_EXIT_ON_HANG", True),
        # Отключаем busy-spin пула ONNX Runtime по умолчанию: исключает 800% холостую нагрузку CPU (#1899).
        allow_spinning=_bool_env("OCR_ALLOW_SPINNING", False),
        # Загрузки крупнее порога спулятся на диск (`large_tmp_dir`), не переполняя tmpfs в RAM (#1899).
        large_upload_spool_bytes=_int_env(
            "OCR_LARGE_UPLOAD_SPOOL_BYTES", 150 * 1024 * 1024, 10 * 1024 * 1024, 600 * 1024 * 1024
        ),
        large_tmp_dir=os.environ.get("OCR_LARGE_TMP_DIR", "/var/tmp").strip() or "/var/tmp",
        omp_threads=_int_env("OCR_OMP_THREADS", 4, 1, 32),
        # Число независимых Uvicorn-воркеров (#1499): дефолт 1 (безопасный бюджет под 32 ГБ),
        # диапазон 1..4 (временный разгон при массовых бэкфиллах / миграциях).
        workers=_int_env("OCR_WORKERS", 1, 1, 4),
        device=device,
        # Мягкий потолок VRAM для CUDA-арены ONNX Runtime в МБ (0 = без явного лимита, #1663).
        cuda_mem_limit_mb=_int_env("OCR_CUDA_MEM_LIMIT_MB", 0, 0, 65_536),
        # Завершать воркер с exit code 1 после фатального сбоя CUDA, чтобы Docker/Uvicorn
        # немедленно поднял свежий CUDA-контекст вместо «зомби-503» (#1667).
        cuda_exit_on_failure=_bool_env("OCR_CUDA_EXIT_ON_FAILURE", True),
        # Тайлинг по умолчанию выключен: `det_server` с `limit_side_len=2048` читает
        # A4/A3/A2/A1 за 1 проход без разрезания слов на стыках; включается флагом при желании.
        tile_enabled=_bool_env("OCR_TILE_ENABLED", False),
        tile_threshold=_int_env("OCR_TILE_THRESHOLD", 3200, 1500, 8000),
        tile_size=_int_env("OCR_TILE_SIZE", 2000, 800, 4000),
        tile_overlap=_int_env("OCR_TILE_OVERLAP", 240, 64, 600),
        # Быстрый det-only префильтр для картинок из чатов (#1250): уменьшаем копию до 640px
        # и требуем ≥ 2 текстовых боксов, чтобы фото стройки/мемы не тратили CPU на rec.
        prefilter_max_side=_int_env("OCR_PREFILTER_MAX_SIDE", 640, 320, 1280),
        prefilter_min_boxes=_int_env("OCR_PREFILTER_MIN_BOXES", 2, 1, 10),
    )
