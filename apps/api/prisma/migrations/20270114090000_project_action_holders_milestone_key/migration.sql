-- Аддитивная колонка ключа текущей созревшей ручной вехи (`stageId:transitionIds`)
-- для корректного сброса `created_at` при смене вехи без изменения первичного ключа.
ALTER TABLE "project_action_holders"
  ADD COLUMN IF NOT EXISTS "milestone_key" TEXT NOT NULL DEFAULT '';
