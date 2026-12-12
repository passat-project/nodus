-- Модуль «Отчёты и BI-дашборды» (#1466, эпик #40, ADR-0058):
-- таблицы report_folders, reports, report_shares, report_favorites, report_files;
-- фичефлаг reports и права reports.manage_shared / reports.manage_all для роли admin.

-- 1. Папки дерева отчётов (до 5 уровней вложенности; при удалении дети переносятся вверх сервисом).
CREATE TABLE "report_folders" (
    "id" UUID NOT NULL,
    "section" TEXT NOT NULL,
    "owner_id" UUID,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "report_folders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_folders_section_check" CHECK ("section" IN ('shared', 'personal', 'templates')),
    CONSTRAINT "report_folders_owner_check" CHECK (
        ("section" = 'personal' AND "owner_id" IS NOT NULL)
        OR ("section" <> 'personal' AND "owner_id" IS NULL)
    )
);

CREATE INDEX "report_folders_section_owner_id_parent_id_sort_order_idx"
    ON "report_folders"("section", "owner_id", "parent_id", "sort_order");
CREATE INDEX "report_folders_parent_id_idx" ON "report_folders"("parent_id");
CREATE UNIQUE INDEX "report_folders_unique_name_per_parent_idx"
    ON "report_folders"(
        "section",
        COALESCE("owner_id", '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),
        lower(btrim("name"))
    );

ALTER TABLE "report_folders" ADD CONSTRAINT "report_folders_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "report_folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 2. Отчёты и шаблоны (документ полотна живёт в dashboards(scope='report', scope_id=id)).
CREATE TABLE "reports" (
    "id" UUID NOT NULL,
    "section" TEXT NOT NULL,
    "scope_kind" TEXT NOT NULL,
    "project_id" UUID,
    "portfolio_id" UUID,
    "folder_id" UUID,
    "owner_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "icon" TEXT NOT NULL DEFAULT 'chart',
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "system_code" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reports_section_check" CHECK ("section" IN ('shared', 'personal', 'templates', 'project')),
    CONSTRAINT "reports_scope_kind_check" CHECK ("scope_kind" IN ('company', 'project', 'portfolio')),
    CONSTRAINT "reports_project_binding_check" CHECK (
        ("section" = 'project' AND "project_id" IS NOT NULL AND "scope_kind" = 'project')
        OR ("section" <> 'project' AND "project_id" IS NULL)
    )
);

CREATE UNIQUE INDEX "reports_system_code_key" ON "reports"("system_code");
CREATE INDEX "reports_section_folder_id_idx" ON "reports"("section", "folder_id");
CREATE INDEX "reports_owner_id_section_idx" ON "reports"("owner_id", "section");
CREATE INDEX "reports_project_id_idx" ON "reports"("project_id");
CREATE INDEX "reports_scope_kind_idx" ON "reports"("scope_kind");
CREATE INDEX "reports_folder_id_idx" ON "reports"("folder_id");

ALTER TABLE "reports" ADD CONSTRAINT "reports_folder_id_fkey"
    FOREIGN KEY ("folder_id") REFERENCES "report_folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. Правила доступа к отчёту (fail-closed для shared при пустом списке).
CREATE TABLE "report_shares" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "subject_id" UUID,
    "level" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_shares_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_shares_subject_kind_check" CHECK ("subject_kind" IN ('all', 'role', 'department', 'user')),
    CONSTRAINT "report_shares_subject_id_check" CHECK (
        ("subject_kind" = 'all' AND "subject_id" IS NULL)
        OR ("subject_kind" <> 'all' AND "subject_id" IS NOT NULL)
    ),
    CONSTRAINT "report_shares_level_check" CHECK ("level" IN ('view', 'edit'))
);

CREATE UNIQUE INDEX "report_shares_unique_subject_idx"
    ON "report_shares"("report_id", "subject_kind", "subject_id") NULLS NOT DISTINCT;
CREATE INDEX "report_shares_report_id_idx" ON "report_shares"("report_id");
CREATE INDEX "report_shares_subject_kind_subject_id_idx" ON "report_shares"("subject_kind", "subject_id");

ALTER TABLE "report_shares" ADD CONSTRAINT "report_shares_report_id_fkey"
    FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Избранные отчёты сотрудника.
CREATE TABLE "report_favorites" (
    "user_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_favorites_pkey" PRIMARY KEY ("user_id", "report_id")
);

CREATE INDEX "report_favorites_report_id_idx" ON "report_favorites"("report_id");

ALTER TABLE "report_favorites" ADD CONSTRAINT "report_favorites_report_id_fkey"
    FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 5. Привязка медиа-файлов к Главной ('home'/'default') и отчётам ('report'/<uuid>) с ref-counting.
CREATE TABLE "report_files" (
    "owner_scope" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "file_id" UUID NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_files_pkey" PRIMARY KEY ("owner_scope", "owner_id", "file_id"),
    CONSTRAINT "report_files_owner_scope_check" CHECK ("owner_scope" IN ('home', 'report'))
);

CREATE INDEX "report_files_file_id_idx" ON "report_files"("file_id");
CREATE INDEX "report_files_uploaded_by_id_idx" ON "report_files"("uploaded_by_id");

-- Флаг модуля включается миграцией на любой установке (I10); ON CONFLICT DO NOTHING
-- сохраняет ручное выключение администратором.
INSERT INTO "feature_flags" ("key", "enabled", "scope", "created_at", "updated_at")
VALUES ('reports', true, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

-- Права по умолчанию: «Администратор» получает управление общими отчётами и полный контроль.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission" FROM "roles" r
CROSS JOIN (VALUES ('reports.manage_shared'), ('reports.manage_all')) AS p("permission")
WHERE r."code" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;
