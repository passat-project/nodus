-- Ход работы агента над ответом (#1422):
-- 1. assistant_tool_calls.step — шаг прогона, на котором модель попросила вызов: лента
--    восстанавливает порядок «реплика → вызовы» по шагу (seq — порядок внутри шага).
-- 2. assistant_messages.notes — промежуточные реплики агента перед вызовами шага
--    ([{ step, text }]); ответом остаётся text.
-- Обе колонки добавляются с дефолтом: существующие строки — шаг 0 и пустой список реплик.

ALTER TABLE "assistant_tool_calls"
  ADD COLUMN IF NOT EXISTS "step" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "assistant_messages"
  ADD COLUMN IF NOT EXISTS "notes" JSONB NOT NULL DEFAULT '[]';
