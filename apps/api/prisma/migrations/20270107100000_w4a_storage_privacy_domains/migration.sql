-- Expand-only (#1709): раздельные домены приватности для проекции file_usage_index.
-- Старые строки с confidential = true и пустым privacy_domains трактуются fail-closed
-- до автоматической фоновой переиндексации.
ALTER TABLE "file_usage_index"
  ADD COLUMN "privacy_domains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
