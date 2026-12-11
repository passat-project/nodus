-- Единые счётчики портала (#1416):
-- 1) projects.last_stage_change_via — маркер автосмены стадии по вехе схемы;
-- 2) task_views — личный признак просмотра задачи (серая точка наблюдателя);
-- 3) project_views — личный признак просмотра проекта (серая точка автосмены стадии);
-- 4) project_action_holders — проекция держателей ручной кнопки маршрута проекта.

ALTER TABLE "projects" ADD COLUMN "last_stage_change_via" TEXT;

CREATE TABLE "task_views" (
    "task_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "viewed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_views_pkey" PRIMARY KEY ("task_id", "user_id")
);

CREATE INDEX "task_views_user_id_idx" ON "task_views"("user_id");

ALTER TABLE "task_views" ADD CONSTRAINT "task_views_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "project_views" (
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "viewed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_views_pkey" PRIMARY KEY ("project_id", "user_id")
);

CREATE INDEX "project_views_user_id_idx" ON "project_views"("user_id");

ALTER TABLE "project_views" ADD CONSTRAINT "project_views_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "project_action_holders" (
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_action_holders_pkey" PRIMARY KEY ("project_id", "user_id")
);

CREATE INDEX "project_action_holders_user_id_project_id_idx" ON "project_action_holders"("user_id", "project_id");

ALTER TABLE "project_action_holders" ADD CONSTRAINT "project_action_holders_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
