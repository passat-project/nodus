"""Точка входа локального OCR-микросервиса Nodus (`nodus_ocr`, #1499).

Запускает Uvicorn с числом процессов из `OCR_WORKERS` (`1..4`, по умолчанию `1`).
Загрузка конфигурации выполняется до старта воркеров, чтобы невалидные переменные
окружения сразу останавливали контейнер с понятной ошибкой без спавна дочерних
процессов. При `workers=1` поведение полностью эквивалентно `uvicorn app:app --workers 1`.
"""

from __future__ import annotations

import logging

try:
    import uvicorn
except ImportError:  # pragma: no cover - на хосте без uvicorn unit-тесты мокируют запуск
    uvicorn = None  # type: ignore[assignment]

from config import OcrServiceConfig, load_config
from http_helpers import cleanup_stale_temp_files

logger = logging.getLogger("nodus_ocr")

# Предел ожидания завершения активного OCR-запроса при штатной остановке контейнера (сек).
DEFAULT_GRACEFUL_SHUTDOWN_SEC = 30


def build_uvicorn_kwargs(cfg: OcrServiceConfig) -> dict[str, object]:
    """Формирует аргументы запуска `uvicorn.run` на основе валидированной конфигурации.

    При `workers > 1` отключает HTTP keep-alive (`Connection: close`, `timeout_keep_alive=0`),
    чтобы клиентский пул соединений Node.js (`undici`/`fetch`) не залипал на одном
    Uvicorn-процессе, пока остальные воркеры простаивают (#1663).
    """
    kwargs: dict[str, object] = {
        # Строковый путь `app:app` обязателен для Uvicorn при `workers > 1` (spawn-режим).
        "app": "app:app",
        "host": cfg.host,
        "port": cfg.port,
        "workers": cfg.workers,
        "timeout_graceful_shutdown": DEFAULT_GRACEFUL_SHUTDOWN_SEC,
    }
    if cfg.workers > 1:
        kwargs["timeout_keep_alive"] = 0
        kwargs["headers"] = [("connection", "close")]
    return kwargs


def main() -> None:
    """Валидирует окружение, зачищает осиротевшие temp-файлы прошлых запусков и запускает HTTP-сервер OCR."""
    cfg = load_config()
    if uvicorn is None:
        raise RuntimeError("Пакет uvicorn не установлен в текущем окружении")
    # До спавна воркеров активных запросов нет — безопасно удаляем все брошенные `nodus-ocr-*` (#1773, #1899).
    removed = cleanup_stale_temp_files(max_age_sec=0.0)
    if cfg.large_tmp_dir:
        removed += cleanup_stale_temp_files(max_age_sec=0.0, temp_dir=cfg.large_tmp_dir)
    if removed > 0:
        logger.warning("Очищены осиротевшие временные файлы OCR при старте: %d", removed)
    uvicorn.run(**build_uvicorn_kwargs(cfg))  # type: ignore[arg-type]


if __name__ == "__main__":
    main()
