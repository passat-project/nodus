-- #1110: идентификатор правила процесса в уведомлении «правило отключено».
-- Только workflow-уведомления; остальные виды оставляют NULL.
ALTER TABLE "notifications" ADD COLUMN "rule_id" TEXT;
