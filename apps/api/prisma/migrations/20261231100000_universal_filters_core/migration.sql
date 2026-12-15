-- Универсальные настраиваемые фильтры (#1319): expand-only миграция.
-- 1) Расширяем saved_views (view_key, 12 сущностей, level = 'company').
-- 2) Добавляем снимок filter_tree_json в list_exports для фонового ViewsExportWorker.
-- 3) Создаём company_filter_defaults и user_filter_prefs с механизмом эпох.
-- 4) Добавляем частичный B-tree индекс для среза recent_14d в tasks и GIN на users.custom_fields.

ALTER TABLE "saved_views" ADD COLUMN "view_key" TEXT;

CREATE INDEX "saved_views_entity_level_view_key_idx"
    ON "saved_views"("entity", "level", "view_key");

ALTER TABLE "saved_views" DROP CONSTRAINT IF EXISTS "saved_views_level_check";
ALTER TABLE "saved_views" DROP CONSTRAINT IF EXISTS "saved_views_scope_kind_check";
ALTER TABLE "saved_views" DROP CONSTRAINT IF EXISTS "saved_views_entity_check";
ALTER TABLE "saved_views" DROP CONSTRAINT IF EXISTS "saved_views_scope_level_check";

ALTER TABLE "saved_views"
    ADD CONSTRAINT "saved_views_level_check"
        CHECK ("level" IN ('personal', 'project', 'type_default', 'company')),
    ADD CONSTRAINT "saved_views_scope_kind_check"
        CHECK ("scope_kind" IN ('journal', 'project', 'type_default', 'registry')),
    ADD CONSTRAINT "saved_views_entity_check"
        CHECK ("entity" IN (
            'task', 'letter', 'folder', 'registry_row',
            'project', 'employee', 'absence', 'counterparty',
            'meeting', 'resource_booking', 'resource_type', 'storage'
        )),
    ADD CONSTRAINT "saved_views_scope_level_check" CHECK (
        ("level" = 'personal' AND "owner_id" IS NOT NULL)
        OR ("level" = 'project' AND "scope_kind" = 'project' AND "project_id" IS NOT NULL AND "owner_id" IS NULL)
        OR ("level" = 'type_default' AND "scope_kind" = 'type_default' AND "type_id" IS NOT NULL AND "owner_id" IS NULL)
        OR ("level" = 'company' AND "scope_kind" = 'journal' AND "owner_id" IS NULL)
    );

ALTER TABLE "list_exports" ADD COLUMN "filter_tree_json" JSONB;

CREATE TABLE "company_filter_defaults" (
    "view_key"            TEXT NOT NULL,
    "default_view_id"     UUID,
    "default_builtin_id"  TEXT,
    "visible_fields_json" JSONB,
    "defaults_epoch"      INTEGER NOT NULL DEFAULT 1,
    "fields_epoch"        INTEGER NOT NULL DEFAULT 1,
    "updated_by"          UUID NOT NULL,
    "updated_at"          TIMESTAMPTZ NOT NULL,

    CONSTRAINT "company_filter_defaults_pkey" PRIMARY KEY ("view_key"),
    CONSTRAINT "company_filter_defaults_default_view_id_fkey"
        FOREIGN KEY ("default_view_id") REFERENCES "saved_views"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "company_filter_defaults_pin_mutex_check"
        CHECK (NOT ("default_view_id" IS NOT NULL AND "default_builtin_id" IS NOT NULL))
);

CREATE INDEX "company_filter_defaults_view_idx"
    ON "company_filter_defaults"("default_view_id");

CREATE TABLE "user_filter_prefs" (
    "user_id"             UUID NOT NULL,
    "view_key"            TEXT NOT NULL,
    "pinned_view_id"      UUID,
    "pinned_builtin_id"   TEXT,
    "visible_fields_json" JSONB,
    "pinned_epoch"        INTEGER NOT NULL DEFAULT 0,
    "fields_epoch"        INTEGER NOT NULL DEFAULT 0,
    "updated_at"          TIMESTAMPTZ NOT NULL,

    CONSTRAINT "user_filter_prefs_pkey" PRIMARY KEY ("user_id", "view_key"),
    CONSTRAINT "user_filter_prefs_pinned_view_id_fkey"
        FOREIGN KEY ("pinned_view_id") REFERENCES "saved_views"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "user_filter_prefs_pin_mutex_check"
        CHECK (NOT ("pinned_view_id" IS NOT NULL AND "pinned_builtin_id" IS NOT NULL))
);

CREATE INDEX "user_filter_prefs_view_idx"
    ON "user_filter_prefs"("pinned_view_id");

CREATE INDEX IF NOT EXISTS "tasks_closed_completed_at_idx"
    ON "tasks"("completed_at" DESC)
    WHERE "system_state" = 'closed' AND "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "users_custom_fields_gin"
    ON "users" USING GIN ("custom_fields" jsonb_path_ops);
