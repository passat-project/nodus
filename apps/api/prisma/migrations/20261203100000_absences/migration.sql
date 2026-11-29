-- Модуль «Отсутствия» (#1097, ADR-0057): график отсутствий сотрудников.

-- CreateTable
CREATE TABLE "absences" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'confirmed',
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "comment" TEXT,
    "substitute_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "absences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "absences_user_id_start_date_idx" ON "absences"("user_id", "start_date");

-- CreateIndex
CREATE INDEX "absences_start_date_idx" ON "absences"("start_date");

-- CreateIndex
CREATE INDEX "absences_end_date_idx" ON "absences"("end_date");

-- CreateIndex
CREATE INDEX "absences_substitute_id_idx" ON "absences"("substitute_id");

-- CreateIndex
CREATE INDEX "absences_created_by_id_idx" ON "absences"("created_by_id");

-- AddForeignKey
ALTER TABLE "absences" ADD CONSTRAINT "absences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "absences" ADD CONSTRAINT "absences_substitute_id_fkey" FOREIGN KEY ("substitute_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "absences" ADD CONSTRAINT "absences_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Период: конец не раньше начала (Prisma CHECK не выражает).
ALTER TABLE "absences" ADD CONSTRAINT "absences_period_check" CHECK ("end_date" IS NULL OR "end_date" >= "start_date");

-- Один открытый период (без даты окончания) на сотрудника: второй «бессрочный»
-- больничный — ошибка ввода; гонку двух запросов закрывает индекс, а не сервис.
CREATE UNIQUE INDEX "absences_open_ended_user_key" ON "absences"("user_id") WHERE "end_date" IS NULL;

-- Флаг модуля включается миграцией на любой установке (сид на проде не
-- запускается); ON CONFLICT DO NOTHING не перетирает явное «выкл» администратора.
INSERT INTO "feature_flags" ("key", "enabled", "scope", "created_at", "updated_at")
VALUES ('absences', true, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

-- Права: вести отсутствия всех — «Администратор»; вести отсутствия
-- подчинённых — «Администратор» и «Руководитель». Отделу кадров право
-- «всех» выдаётся матрицей «Права доступа» раздела «Сотрудники».
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission" FROM "roles" r
CROSS JOIN (VALUES ('absence.manage'), ('absence.manage_subordinates')) AS p("permission")
WHERE r."code" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", 'absence.manage_subordinates' FROM "roles" r
WHERE r."code" = 'head'
ON CONFLICT ("role_id", "permission") DO NOTHING;
