-- #637: Закреплённые типом проекта вкладки карточки по умолчанию (ADR-0037 п.10).
-- Expand-only: новая JSONB-колонка с безопасным дефолтом '[]'.

ALTER TABLE "project_types"
    ADD COLUMN "default_tabs_json" JSONB NOT NULL DEFAULT '[]';
