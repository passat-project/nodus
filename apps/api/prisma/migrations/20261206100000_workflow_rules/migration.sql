-- #448: правила процесса — «событие → условия → шаги» без нажатия (ADR-0037
-- п.7). Правила живут в документе маршрута типа (`workflows.rules`) и
-- публикуются вместе с ним: одна история версий, одна проверка публикации.
-- Журнал запусков отвечает «почему не сработало»; состояние правила вне
-- документа — сбои подряд и автоотключение после RULE_LIMITS.failuresToDisable.

-- AlterTable
ALTER TABLE "workflows" ADD COLUMN "rules" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "workflow_rule_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workflow_id" UUID NOT NULL,
    "rule_id" TEXT NOT NULL,
    "record_kind" TEXT NOT NULL,
    "record_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "reason" JSONB,
    "report" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_rule_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workflow_rule_runs_status_check" CHECK ("status" IN ('done', 'skipped', 'failed')),
    CONSTRAINT "workflow_rule_runs_record_kind_check" CHECK ("record_kind" IN ('task', 'letter', 'project', 'node'))
);

-- CreateIndex
CREATE UNIQUE INDEX "workflow_rule_runs_rule_id_record_id_event_id_key" ON "workflow_rule_runs"("rule_id", "record_id", "event_id");

-- CreateIndex
CREATE INDEX "workflow_rule_runs_workflow_id_rule_id_created_at_idx" ON "workflow_rule_runs"("workflow_id", "rule_id", "created_at" DESC);

-- CreateTable
CREATE TABLE "workflow_rule_states" (
    "workflow_id" UUID NOT NULL,
    "rule_id" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "disabled_at" TIMESTAMPTZ,

    CONSTRAINT "workflow_rule_states_pkey" PRIMARY KEY ("workflow_id", "rule_id")
);

-- AddForeignKey
ALTER TABLE "workflow_rule_runs" ADD CONSTRAINT "workflow_rule_runs_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_rule_states" ADD CONSTRAINT "workflow_rule_states_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
