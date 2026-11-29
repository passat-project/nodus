-- Частичный день отсутствия (#1097): «сегодня с 15:00 до 17:00».
-- Обе границы вместе либо обе NULL (весь день); формат HH:MM проверяется
-- в контрактах (checkAbsenceTime), БД хранит только представление.
ALTER TABLE "absences" ADD COLUMN "start_time" VARCHAR(5);
ALTER TABLE "absences" ADD COLUMN "end_time" VARCHAR(5);

ALTER TABLE "absences" ADD CONSTRAINT "absences_time_pair_check" CHECK (
  ("start_time" IS NULL AND "end_time" IS NULL)
  OR ("start_time" IS NOT NULL AND "end_time" IS NOT NULL AND "end_time" > "start_time")
);
