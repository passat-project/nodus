-- Expand-only миграция (#720, ADR-0063): признак формата текста сообщения
-- (plain — исторические и plain-отправители; markdown — расширенный безопасный Markdown).
ALTER TABLE "messages"
ADD COLUMN "text_format" TEXT NOT NULL DEFAULT 'plain';
