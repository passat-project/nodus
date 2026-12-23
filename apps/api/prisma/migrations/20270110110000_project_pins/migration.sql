-- Персональное закрепление проектов вверху журнала («скрепка», как в Битрикс24).
-- Expand-only миграция: создаёт отдельную таблицу `project_pins`, не затрагивая `project_views`.

CREATE TABLE "project_pins" (
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "pinned_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_pins_pkey" PRIMARY KEY ("project_id", "user_id")
);

CREATE INDEX "project_pins_user_id_pinned_at_idx" ON "project_pins"("user_id", "pinned_at" DESC);

ALTER TABLE "project_pins"
    ADD CONSTRAINT "project_pins_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
