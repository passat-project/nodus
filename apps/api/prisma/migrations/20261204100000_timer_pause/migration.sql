-- Пауза таймера (#1049): started_at — начало ТЕКУЩЕГО рабочего сегмента,
-- accumulated_seconds — секунды прошлых сегментов, paused_at != NULL означает
-- «таймер на паузе» (текущий сегмент не тикает).
-- Expand-only: колонки только добавляются. Частичный unique открытого таймера
-- (time_entries_running_timer_key) не меняется: paused-таймер остаётся ОТКРЫТЫМ
-- (ended_at IS NULL), поэтому один открытый таймер на сотрудника сохраняется
-- и для паузы — старт нового таймера корректно закрывает paused-прежний.
ALTER TABLE "time_entries" ADD COLUMN "paused_at" TIMESTAMPTZ;
ALTER TABLE "time_entries" ADD COLUMN "accumulated_seconds" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_accumulated_seconds_check"
  CHECK ("accumulated_seconds" >= 0);
