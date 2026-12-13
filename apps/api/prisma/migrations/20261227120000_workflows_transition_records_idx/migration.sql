-- Индекс для BI-аналитики переходов и SLA по виду сущности и дате (#1466, expand-only).
CREATE INDEX IF NOT EXISTS "transition_records_entity_kind_created_at_idx"
  ON "transition_records"("entity_kind", "created_at" DESC);
