-- #463: описание создаваемой задачи в шаблоне типа — текст/формула, как
-- название (`title`); null — описания нет.
ALTER TABLE "task_templates" ADD COLUMN "description" JSONB;
