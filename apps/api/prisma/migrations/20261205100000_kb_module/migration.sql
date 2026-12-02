-- Модуль «База знаний» (kb, #1208, ADR-0059):
-- таблицы kb_spaces, kb_space_access, kb_project_links, kb_pages,
-- kb_page_revisions, kb_page_files; колонка space_id в search_documents;
-- фичефлаг kb и выдача прав ролям admin/head.

-- Расширение поисковой проекции (expand-only, ADR-0052): индекс по базе знаний для pre-filter.
ALTER TABLE "search_documents" ADD COLUMN "space_id" UUID;
CREATE INDEX "search_documents_space_id_idx" ON "search_documents"("space_id");

-- Таблица баз знаний (корпоративные и проектные 1-к-1 с проектом).
CREATE TABLE "kb_spaces" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "project_id" UUID,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "icon" TEXT NOT NULL DEFAULT 'book-open',
    "tone" INTEGER NOT NULL DEFAULT 1,
    "read_mode" TEXT NOT NULL DEFAULT 'all',
    "edit_mode" TEXT NOT NULL DEFAULT 'restricted',
    "project_edit_mode" TEXT NOT NULL DEFAULT 'participants',
    "curator_id" UUID,
    "created_by_id" UUID NOT NULL,
    "archived_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "kb_spaces_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "kb_spaces_kind_check" CHECK ("kind" IN ('corporate', 'project')),
    CONSTRAINT "kb_spaces_tone_check" CHECK ("tone" BETWEEN 1 AND 6),
    CONSTRAINT "kb_spaces_read_mode_check" CHECK ("read_mode" IN ('all', 'restricted')),
    CONSTRAINT "kb_spaces_edit_mode_check" CHECK ("edit_mode" IN ('all', 'restricted')),
    CONSTRAINT "kb_spaces_project_edit_mode_check" CHECK ("project_edit_mode" IN ('participants', 'managers')),
    CONSTRAINT "kb_spaces_project_binding_check" CHECK (
        ("kind" = 'corporate' AND "project_id" IS NULL)
        OR ("kind" = 'project' AND "project_id" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "kb_spaces_slug_key" ON "kb_spaces"("slug");
CREATE UNIQUE INDEX "kb_spaces_project_id_unique_idx" ON "kb_spaces"("project_id") WHERE "project_id" IS NOT NULL;
CREATE INDEX "kb_spaces_kind_archived_at_idx" ON "kb_spaces"("kind", "archived_at");
CREATE INDEX "kb_spaces_project_id_idx" ON "kb_spaces"("project_id");
CREATE INDEX "kb_spaces_curator_id_idx" ON "kb_spaces"("curator_id");
CREATE INDEX "kb_spaces_created_by_id_idx" ON "kb_spaces"("created_by_id");

ALTER TABLE "kb_spaces" ADD CONSTRAINT "kb_spaces_curator_id_fkey"
    FOREIGN KEY ("curator_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "kb_spaces" ADD CONSTRAINT "kb_spaces_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Правила доступа корпоративной базы знаний (роль, подразделение, сотрудник).
CREATE TABLE "kb_space_access" (
    "id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "level" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kb_space_access_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "kb_space_access_subject_kind_check" CHECK ("subject_kind" IN ('role', 'department', 'user')),
    CONSTRAINT "kb_space_access_level_check" CHECK ("level" IN ('read', 'edit'))
);

CREATE UNIQUE INDEX "kb_space_access_space_id_subject_kind_subject_id_level_key"
    ON "kb_space_access"("space_id", "subject_kind", "subject_id", "level");
CREATE INDEX "kb_space_access_space_id_idx" ON "kb_space_access"("space_id");
CREATE INDEX "kb_space_access_subject_kind_subject_id_idx" ON "kb_space_access"("subject_kind", "subject_id");

ALTER TABLE "kb_space_access" ADD CONSTRAINT "kb_space_access_space_id_fkey"
    FOREIGN KEY ("space_id") REFERENCES "kb_spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Подключение корпоративных справочников к проектам (ярлыки без дублирования).
CREATE TABLE "kb_project_links" (
    "project_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kb_project_links_pkey" PRIMARY KEY ("project_id", "space_id")
);

CREATE INDEX "kb_project_links_space_id_idx" ON "kb_project_links"("space_id");
CREATE INDEX "kb_project_links_created_by_id_idx" ON "kb_project_links"("created_by_id");

ALTER TABLE "kb_project_links" ADD CONSTRAINT "kb_project_links_space_id_fkey"
    FOREIGN KEY ("space_id") REFERENCES "kb_spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "kb_project_links" ADD CONSTRAINT "kb_project_links_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Узлы дерева базы знаний (папки и статьи в GFM Markdown).
CREATE TABLE "kb_pages" (
    "id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "parent_id" UUID,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content_markdown" TEXT NOT NULL DEFAULT '',
    "content_sha" CHAR(64) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'published',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_pinned" BOOLEAN NOT NULL DEFAULT false,
    "curator_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "author_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "published_at" TIMESTAMPTZ,
    "archived_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "kb_pages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "kb_pages_kind_check" CHECK ("kind" IN ('folder', 'page')),
    CONSTRAINT "kb_pages_status_check" CHECK ("status" IN ('draft', 'published', 'archived')),
    CONSTRAINT "kb_pages_folder_status_check" CHECK ("kind" <> 'folder' OR "status" <> 'draft')
);

CREATE INDEX "kb_pages_space_id_parent_id_sort_order_idx" ON "kb_pages"("space_id", "parent_id", "sort_order");
CREATE INDEX "kb_pages_space_id_status_idx" ON "kb_pages"("space_id", "status");
CREATE INDEX "kb_pages_space_id_is_pinned_idx" ON "kb_pages"("space_id", "is_pinned");
CREATE INDEX "kb_pages_parent_id_idx" ON "kb_pages"("parent_id");
CREATE INDEX "kb_pages_curator_id_idx" ON "kb_pages"("curator_id");
CREATE INDEX "kb_pages_author_id_idx" ON "kb_pages"("author_id");
CREATE INDEX "kb_pages_updated_by_id_idx" ON "kb_pages"("updated_by_id");

ALTER TABLE "kb_pages" ADD CONSTRAINT "kb_pages_space_id_fkey"
    FOREIGN KEY ("space_id") REFERENCES "kb_spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "kb_pages" ADD CONSTRAINT "kb_pages_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "kb_pages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "kb_pages" ADD CONSTRAINT "kb_pages_curator_id_fkey"
    FOREIGN KEY ("curator_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "kb_pages" ADD CONSTRAINT "kb_pages_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "kb_pages" ADD CONSTRAINT "kb_pages_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only история версий статей.
CREATE TABLE "kb_page_revisions" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "content_markdown" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "change_note" TEXT,
    "author_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kb_page_revisions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "kb_page_revisions_page_id_version_key" ON "kb_page_revisions"("page_id", "version");
CREATE INDEX "kb_page_revisions_page_id_created_at_idx" ON "kb_page_revisions"("page_id", "created_at" DESC);
CREATE INDEX "kb_page_revisions_author_id_idx" ON "kb_page_revisions"("author_id");

ALTER TABLE "kb_page_revisions" ADD CONSTRAINT "kb_page_revisions_page_id_fkey"
    FOREIGN KEY ("page_id") REFERENCES "kb_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "kb_page_revisions" ADD CONSTRAINT "kb_page_revisions_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Привязка файлов/изображений к статье (plain UUID на file_objects по инварианту I3).
CREATE TABLE "kb_page_files" (
    "page_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kb_page_files_pkey" PRIMARY KEY ("page_id", "file_id")
);

CREATE INDEX "kb_page_files_file_id_idx" ON "kb_page_files"("file_id");
CREATE INDEX "kb_page_files_uploaded_by_id_idx" ON "kb_page_files"("uploaded_by_id");

ALTER TABLE "kb_page_files" ADD CONSTRAINT "kb_page_files_page_id_fkey"
    FOREIGN KEY ("page_id") REFERENCES "kb_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "kb_page_files" ADD CONSTRAINT "kb_page_files_uploaded_by_id_fkey"
    FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Флаг модуля включается миграцией на любой установке (I10); ON CONFLICT DO NOTHING
-- сохраняет ручное выключение администратором.
INSERT INTO "feature_flags" ("key", "enabled", "scope", "created_at", "updated_at")
VALUES ('kb', true, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

-- Права по умолчанию: «Администратор» получает создание и управление всеми БЗ;
-- «Руководитель» получает право создания корпоративных баз знаний.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission" FROM "roles" r
CROSS JOIN (VALUES ('kb.space.create'), ('kb.manage_all')) AS p("permission")
WHERE r."code" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", 'kb.space.create' FROM "roles" r
WHERE r."code" = 'head'
ON CONFLICT ("role_id", "permission") DO NOTHING;
