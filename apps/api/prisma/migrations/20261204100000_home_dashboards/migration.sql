-- Корпоративный сайт-дашборд Главной и универсальный движок раскладок (#1201, эпик #40, ADR-0058).

-- CreateTable
CREATE TABLE "dashboards" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "scope_id" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "document" JSONB NOT NULL,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "dashboards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dashboards_scope_scope_id_key" ON "dashboards"("scope", "scope_id");

-- CreateIndex
CREATE INDEX "dashboards_updated_by_idx" ON "dashboards"("updated_by");

-- Область дашборда — закрытый перечень (Prisma CHECK не выражает).
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_scope_check" CHECK ("scope" IN ('home', 'project', 'report'));

-- Положительные версия схемы и ревизия.
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_versions_check" CHECK ("schema_version" >= 1 AND "revision" >= 1);

-- Право настройки Главной выдаётся системной роли «Администратор» миграцией
-- (сид на проде не запускается); другим ролям — матрицей «Настройки портала → Права доступа».
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", 'home.manage' FROM "roles" r
WHERE r."code" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;
