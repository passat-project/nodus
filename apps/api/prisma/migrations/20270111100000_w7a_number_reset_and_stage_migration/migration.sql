-- Расширение ограничения reset на все поддерживаемые периоды (expand-only, колонка сохраняется для безопасного отката на v0.35.0).
ALTER TABLE "number_series" DROP CONSTRAINT IF EXISTS "number_series_reset_check";
ALTER TABLE "number_series" ADD CONSTRAINT "number_series_reset_check" CHECK ("reset" IN ('year', 'quarter', 'month', 'day'));

-- Целевая стадия переноса при архивации стадии маршрута (защита от out-of-order фоновых переносов).
ALTER TABLE "workflow_stages" ADD COLUMN "migrated_to_stage_id" UUID;
CREATE INDEX "workflow_stages_migrated_to_stage_id_idx" ON "workflow_stages"("migrated_to_stage_id");
