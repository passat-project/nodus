-- Расширение настроек уведомлений: переключатель звука и выбор встроенной мелодии (#2017).
-- Безопасная expand-only миграция: PostgreSQL 18 добавляет NOT NULL колонки с константным DEFAULT мгновенно без переписывания таблицы.
ALTER TABLE "notification_settings"
  ADD COLUMN "sound_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "sound_preset" TEXT NOT NULL DEFAULT 'nodus';
