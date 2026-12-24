-- Личный отчёт «Мои трудозатраты» из коробки и рамка «Только мои данные» (#1843, эпик #40):
-- 1) расширяем CHECK `reports_scope_kind_check` значением `'personal'`;
-- 2) добавляем таблицу `report_personal_seeds` для атомарного автопосева «засев один раз» (ADR-0021).

ALTER TABLE "reports" DROP CONSTRAINT IF EXISTS "reports_scope_kind_check";
ALTER TABLE "reports" ADD CONSTRAINT "reports_scope_kind_check"
    CHECK ("scope_kind" IN ('company', 'personal', 'project', 'portfolio'));

CREATE TABLE "report_personal_seeds" (
    "user_id" UUID NOT NULL,
    "template_code" TEXT NOT NULL,
    "seeded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_personal_seeds_pkey" PRIMARY KEY ("user_id", "template_code")
);

CREATE INDEX "report_personal_seeds_template_code_idx"
    ON "report_personal_seeds"("template_code");
