-- Добавляем режим поиска (`instant` | `semantic`) в аналитику запросов `search_queries` (#1252).
ALTER TABLE "search_queries"
  ADD COLUMN IF NOT EXISTS "mode" TEXT NOT NULL DEFAULT 'instant';
