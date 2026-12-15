-- Включение режима «Не беспокоить» (22:00–08:00) по умолчанию (#1578).
ALTER TABLE "notification_settings"
ALTER COLUMN "dnd_enabled" SET DEFAULT true;

-- Разово включаем тихие часы для уже существующих записей настроек.
UPDATE "notification_settings"
SET "dnd_enabled" = true
WHERE "dnd_enabled" = false;
