-- Expand-миграция (#865, ADR-0042): материализованные показатели папок и индекс по виду папки
ALTER TABLE "project_nodes" ADD COLUMN "indicator_values" JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX "project_nodes_kind_id_idx" ON "project_nodes"("kind_id");

CREATE INDEX "project_nodes_indicator_values_gin" ON "project_nodes" USING GIN ("indicator_values" jsonb_path_ops);
