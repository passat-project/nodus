-- Однократное напоминание за 1 рабочий день до срока задачи (#1676, expand-only).
ALTER TABLE "tasks" ADD COLUMN "deadline_soon_notified_at" TIMESTAMPTZ;

-- Горячий путь сканера приближающегося срока: живые открытые задачи со сроком без напоминания.
CREATE INDEX "tasks_deadline_soon_scan_idx" ON "tasks"("deadline", "id")
  WHERE "deleted_at" IS NULL
    AND "deadline" IS NOT NULL
    AND "deadline_soon_notified_at" IS NULL
    AND "overdue_notified_at" IS NULL
    AND "system_state" NOT IN ('done', 'closed');
