-- #636: Реестры и строки реестров (ADR-0037 п.9, ADR-0042 п.8–10).
-- Expand-only: новые таблицы, индексы под 10k+ строк и расширение CHECK-ограничений.

CREATE TABLE "registries" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "color" TEXT,
    "access_json" JSONB NOT NULL DEFAULT '{"view":{"mode":"restricted","roleIds":[],"departmentIds":[],"userIds":[]},"create":{"mode":"restricted","roleIds":[],"departmentIds":[],"userIds":[]},"edit":{"mode":"restricted","roleIds":[],"departmentIds":[],"userIds":[]},"delete":{"mode":"restricted","roleIds":[],"departmentIds":[],"userIds":[]}}',
    "form_json" JSONB NOT NULL DEFAULT '{"fields":[]}',
    "title_field_id" UUID,
    "archived_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "registries_pkey" PRIMARY KEY ("id")
);

-- Уникальное название среди активных (неархивных) реестров без учёта регистра.
CREATE UNIQUE INDEX "registries_name_active_uniq"
    ON "registries" (lower("name"))
    WHERE "archived_at" IS NULL;

CREATE INDEX "registries_created_by_idx" ON "registries"("created_by");

CREATE TABLE "registry_rows" (
    "id" UUID NOT NULL,
    "registry_id" UUID NOT NULL,
    "project_id" UUID,
    "node_id" UUID,
    "task_id" UUID,
    "letter_id" UUID,
    "custom_fields" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "registry_rows_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "registry_rows"
    ADD CONSTRAINT "registry_rows_registry_id_fkey"
    FOREIGN KEY ("registry_id") REFERENCES "registries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Индексы для быстрой серверной пагинации, рамок контекста и фильтрации JSONB на 10k+ строк.
CREATE INDEX "registry_rows_registry_created_idx"
    ON "registry_rows"("registry_id", "created_at" DESC, "id" DESC);
CREATE INDEX "registry_rows_registry_project_idx"
    ON "registry_rows"("registry_id", "project_id");
CREATE INDEX "registry_rows_registry_node_idx"
    ON "registry_rows"("registry_id", "node_id");
CREATE INDEX "registry_rows_registry_task_idx"
    ON "registry_rows"("registry_id", "task_id");
CREATE INDEX "registry_rows_registry_letter_idx"
    ON "registry_rows"("registry_id", "letter_id");
CREATE INDEX "registry_rows_project_idx" ON "registry_rows"("project_id");
CREATE INDEX "registry_rows_task_idx" ON "registry_rows"("task_id");
CREATE INDEX "registry_rows_created_by_idx" ON "registry_rows"("created_by");
CREATE INDEX "registry_rows_custom_fields_gin"
    ON "registry_rows" USING GIN ("custom_fields" jsonb_path_ops);

-- Расширение CHECK-ограничений ядра атрибутов, формул и счётчиков под `registry_row` / `registry_kind`.
ALTER TABLE "field_definitions" DROP CONSTRAINT "field_definitions_type_check";
ALTER TABLE "field_definitions"
    ADD CONSTRAINT "field_definitions_type_check"
    CHECK ("type" IN ('text', 'long_text', 'number', 'money', 'date', 'datetime',
                      'duration', 'bool', 'enum', 'multienum', 'user', 'users',
                      'department', 'project', 'counterparty', 'task', 'letter',
                      'node', 'registry_row', 'link', 'counter'));

ALTER TABLE "field_bindings" DROP CONSTRAINT "field_bindings_target_kind_check";
ALTER TABLE "field_bindings"
    ADD CONSTRAINT "field_bindings_target_kind_check"
    CHECK ("target_kind" IN ('process_type', 'project_type', 'node_kind', 'registry_kind'));

ALTER TABLE "formula_cells" DROP CONSTRAINT "formula_cells_host_kind_check";
ALTER TABLE "formula_cells"
    ADD CONSTRAINT "formula_cells_host_kind_check"
    CHECK ("host_kind" IN ('task', 'letter', 'node', 'project', 'registry_row'));

ALTER TABLE "number_assignments" DROP CONSTRAINT "number_assignments_host_kind_check";
ALTER TABLE "number_assignments"
    ADD CONSTRAINT "number_assignments_host_kind_check"
    CHECK ("host_kind" IN ('task', 'letter', 'node', 'project', 'registry_row'));

-- Расширение `saved_views` и `list_exports` под сущности и рамки реестров.
ALTER TABLE "saved_views" ADD COLUMN "registry_id" UUID;
CREATE INDEX "saved_views_registry_idx" ON "saved_views"("registry_id");

ALTER TABLE "saved_views" DROP CONSTRAINT "saved_views_scope_kind_check";
ALTER TABLE "saved_views" DROP CONSTRAINT "saved_views_entity_check";
ALTER TABLE "saved_views" DROP CONSTRAINT "saved_views_scope_level_check";
ALTER TABLE "saved_views"
    ADD CONSTRAINT "saved_views_scope_kind_check"
        CHECK ("scope_kind" IN ('journal', 'project', 'type_default', 'registry')),
    ADD CONSTRAINT "saved_views_entity_check"
        CHECK ("entity" IN ('task', 'letter', 'folder', 'registry_row')),
    ADD CONSTRAINT "saved_views_scope_level_check" CHECK (
        ("level" = 'personal' AND "owner_id" IS NOT NULL)
        OR ("level" = 'project' AND "scope_kind" = 'project' AND "project_id" IS NOT NULL AND "owner_id" IS NULL)
        OR ("level" = 'type_default' AND "scope_kind" = 'type_default' AND "type_id" IS NOT NULL AND "owner_id" IS NULL)
    );

ALTER TABLE "list_exports" DROP CONSTRAINT "list_exports_entity_check";
ALTER TABLE "list_exports"
    ADD CONSTRAINT "list_exports_entity_check"
    CHECK ("entity" IN ('task', 'letter', 'folder', 'registry_row'));

-- Расширяем CHECK журнала правил процессов на вид записи 'registry_row' (#636).
ALTER TABLE "workflow_rule_runs" DROP CONSTRAINT IF EXISTS "workflow_rule_runs_record_kind_check";
ALTER TABLE "workflow_rule_runs"
    ADD CONSTRAINT "workflow_rule_runs_record_kind_check"
    CHECK ("record_kind" IN ('task', 'letter', 'project', 'node', 'registry_row'));

-- Включаем фичефлаг `registries` по умолчанию (I10); ручное выключение сохраняется.
INSERT INTO "feature_flags" ("key", "enabled", "scope", "created_at", "updated_at")
VALUES ('registries', true, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
