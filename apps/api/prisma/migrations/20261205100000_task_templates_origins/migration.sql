-- #436: шаблоны задач у типа процесса и происхождение задач, созданных шагом
-- «Создать задачи по шаблону» (ADR-0037 п.6). Происхождение — отдельно от
-- `tasks.source/source_id`: там дедуп «В задачу» из чата (уникальный
-- `tasks_source_dedup_key`), а шаг законно создаёт несколько задач из одной
-- записи — по одной на каждое отмеченное значение.

-- CreateTable
CREATE TABLE "task_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "title" JSONB NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "assignee" JSONB,
    "deadline" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "task_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "task_templates_type_id_sort_order_idx" ON "task_templates"("type_id", "sort_order");

-- AddForeignKey
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "process_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "record_origins" (
    "task_id" UUID NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "owner_kind" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "owner_name" TEXT NOT NULL,
    "step_id" TEXT NOT NULL,
    "value_key" TEXT,
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_origins_pkey" PRIMARY KEY ("task_id"),
    CONSTRAINT "record_origins_source_kind_check" CHECK ("source_kind" IN ('task', 'letter', 'project', 'node')),
    CONSTRAINT "record_origins_owner_kind_check" CHECK ("owner_kind" IN ('button', 'rule'))
);

-- CreateIndex
CREATE INDEX "record_origins_source_kind_source_id_step_id_idx" ON "record_origins"("source_kind", "source_id", "step_id");

-- AddForeignKey
ALTER TABLE "record_origins" ADD CONSTRAINT "record_origins_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
