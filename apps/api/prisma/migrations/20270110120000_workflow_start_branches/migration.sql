-- Условные ветки старта маршрута и закрепление ветки создания задачи (#1808, ADR-0037).
-- Expand-only миграция: metadata-only ADD COLUMN в PostgreSQL 18 без переписи таблицы.
ALTER TABLE "workflows" ADD COLUMN "start_branches" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "tasks" ADD COLUMN "creation_branch_id" UUID;
