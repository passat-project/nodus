"""Точка входа локального OCR-микросервиса Nodus (`nodus_ocr`, #1499).

Запускает Uvicorn с числом процессов из `OCR_WORKERS` (`1..4`, по умолчанию `1`).
Загрузка конфигурации выполняется до старта воркеров, чтобы невалидные переменные
окружения сразу останавливали контейнер с понятной ошибкой без спавна дочерних
процессов. При `workers=1` поведение полностью эквивалентно `uvicorn app:app --workers 1`.
"""

from __future__ import annotations

try:
    import uvicorn
except ImportError:  # pragma: no cover - на хосте без uvicorn unit-тесты мокируют запуск
    uvicorn = None  # type: ignore[assignment]

from config import OcrServiceConfig, load_config

# Предел ожидания завершения активного OCR-запроса при штатной остановке контейнера (сек).
DEFAULT_GRACEFUL_SHUTDOWN_SEC = 30


def build_uvicorn_kwargs(cfg: OcrServiceConfig) -> dict[str, object]:
    """Формирует аргументы запуска `uvicorn.run` на основе валидированной конфигурации."""
    return {
        # Строковый путь `app:app` обязателен для Uvicorn при `workers > 1` (spawn-режим).
        "app": "app:app",
        "host": cfg.host,
        "port": cfg.port,
        "workers": cfg.workers,
        "timeout_graceful_shutdown": DEFAULT_GRACEFUL_SHUTDOWN_SEC,
    }


def main() -> None:
    """Валидирует окружение и запускает HTTP-сервер OCR."""
    cfg = load_config()
    if uvicorn is None:
        raise RuntimeError("Пакет uvicorn не установлен в текущем окружении")
    uvicorn.run(**build_uvicorn_kwargs(cfg))  # type: ignore[arg-type]


if __name__ == "__main__":
    main()
