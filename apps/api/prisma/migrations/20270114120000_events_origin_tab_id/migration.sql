-- Expand-only (zero-downtime, #1967): отдельная nullable-колонка для идентификатора
-- вкладки-инициатора HTTP-мутации (не примешивается в JSONB `events.payload`, чтобы
-- не нарушать `.strict()`-схемы подписчиков outbox и не утекать в REST-историю).
ALTER TABLE "events" ADD COLUMN "origin_tab_id" TEXT;
