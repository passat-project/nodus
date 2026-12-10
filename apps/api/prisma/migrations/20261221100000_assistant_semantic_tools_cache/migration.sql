-- #1386: отказ от LLM-диспетчера (удаление колонок router_*) и учёт KV-cache (cached_input_tokens).
ALTER TABLE "assistant_runs"
  ADD COLUMN IF NOT EXISTS "cached_input_tokens" INTEGER;

ALTER TABLE "assistant_settings"
  DROP COLUMN IF EXISTS "router_provider_id",
  DROP COLUMN IF EXISTS "router_model_id";
