-- Разрешение участникам добавлять свои варианты ответа в опросе (#1359).
-- Для существующих опросов в БД сохраняем прежнее поведение (true).
ALTER TABLE "message_polls" ADD COLUMN "allow_add_options" BOOLEAN NOT NULL DEFAULT true;
