-- Расширение настроек уведомлений (режим концентрации `pause_until`, матрица 6 категорий `categories`)
-- и персональных режимов тишины чата (`muted_until`, `mute_mode`, #2021).
-- Expand-only: все колонки nullable или имеют константный DEFAULT (мгновенно в PostgreSQL >= 11, без переписывания таблиц).

ALTER TABLE "notification_settings"
  ADD COLUMN "pause_until" TIMESTAMPTZ,
  ADD COLUMN "categories" JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "conversation_members"
  ADD COLUMN "muted_until" TIMESTAMPTZ,
  ADD COLUMN "mute_mode" TEXT NOT NULL DEFAULT 'all';
