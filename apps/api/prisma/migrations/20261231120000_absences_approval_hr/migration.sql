-- Согласование отсутствий, системная роль «Кадровик» (`hr`) и напоминания по ТК РБ (#1485, ADR-0057).

-- 1. Новые поля решения, просмотра сотрудником и меток напоминаний (expand-only).
ALTER TABLE "absences"
  ADD COLUMN "decision_comment" TEXT,
  ADD COLUMN "decided_by_id" UUID,
  ADD COLUMN "decided_at" TIMESTAMPTZ,
  ADD COLUMN "employee_seen_at" TIMESTAMPTZ,
  ADD COLUMN "employee_seen_tier" TEXT,
  ADD COLUMN "reminder_sent_at" TIMESTAMPTZ,
  ADD COLUMN "due_reminder_sent_at" TIMESTAMPTZ;

ALTER TABLE "absences"
  ADD CONSTRAINT "absences_decided_by_id_fkey"
  FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 2. Ограничения целостности статусов, причины отказа и действий истории.
ALTER TABLE "absences"
  ADD CONSTRAINT "absences_status_check"
  CHECK ("status" IN ('planned', 'confirmed', 'rejected'));

ALTER TABLE "absences"
  ADD CONSTRAINT "absences_rejected_comment_check"
  CHECK ("status" <> 'rejected' OR ("decision_comment" IS NOT NULL AND length(btrim("decision_comment")) > 0));

ALTER TABLE "absence_history"
  DROP CONSTRAINT IF EXISTS "absence_history_action_check";

ALTER TABLE "absence_history"
  ADD CONSTRAINT "absence_history_action_check"
  CHECK ("action" IN ('create', 'update', 'delete', 'approve', 'reject'));

-- 3. Индексы: отклонённый открытый больничный не блокирует новый; быстрый скан очередей/крона.
DROP INDEX IF EXISTS "absences_open_ended_user_key";
CREATE UNIQUE INDEX "absences_open_ended_user_key"
  ON "absences"("user_id")
  WHERE "end_date" IS NULL AND "status" <> 'rejected';

CREATE INDEX "absences_decided_by_id_idx" ON "absences"("decided_by_id");
CREATE INDEX "absences_status_start_date_idx" ON "absences"("status", "start_date");

-- 4. Backfill: исторические оформленные записи до внедрения согласования считаются уже
--    просмотренными сотрудником, чтобы после деплоя не зажечь массово тихие точки у всех.
UPDATE "absences"
SET "employee_seen_at" = "updated_at",
    "employee_seen_tier" = 'confirmed'
WHERE "status" = 'confirmed'
  AND "employee_seen_tier" IS NULL;

-- 5. Системная роль «Кадровик» (`hr`) и право `absence.approve` (исключено из роли `admin`).
INSERT INTO "roles" ("id", "code", "name", "description", "is_system", "created_at", "updated_at")
VALUES (
  gen_random_uuid(),
  'hr',
  'Кадровик',
  'Согласование и оформление отсутствий, настройка сроков напоминаний по ТК РБ',
  true,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (VALUES ('directory.read'), ('absence.manage'), ('absence.approve')) AS p("permission")
WHERE r."code" = 'hr'
ON CONFLICT ("role_id", "permission") DO NOTHING;
