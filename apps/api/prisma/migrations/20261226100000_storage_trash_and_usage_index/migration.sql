-- #1238: 30-дневная корзина файлов (кто и почему удалил) и проекция file_usage_index
-- для вкладки «Настройки портала → Хранилище».

-- AlterTable
ALTER TABLE "file_objects"
    ADD COLUMN "deleted_by" UUID,
    ADD COLUMN "deleted_reason" TEXT;

-- CreateTable
CREATE TABLE "file_usage_index" (
    "file_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "context_id" UUID,
    "context_label" TEXT,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "confidential" BOOLEAN NOT NULL DEFAULT false,
    "versions_bytes" BIGINT NOT NULL DEFAULT 0,
    "derivatives_bytes" BIGINT NOT NULL DEFAULT 0,
    "total_bytes" BIGINT NOT NULL DEFAULT 0,
    "version_count" INTEGER NOT NULL DEFAULT 1,
    "indexed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_usage_index_pkey" PRIMARY KEY ("file_id")
);

-- CreateIndex
CREATE INDEX "file_usage_index_source_confidential_idx" ON "file_usage_index"("source", "confidential");
CREATE INDEX "file_usage_index_owner_id_idx" ON "file_usage_index"("owner_id");
CREATE INDEX "file_usage_index_total_bytes_idx" ON "file_usage_index"("total_bytes");
CREATE INDEX "file_usage_index_category_idx" ON "file_usage_index"("category");
CREATE INDEX "file_objects_deleted_at_idx" ON "file_objects"("deleted_at");
CREATE INDEX "file_objects_derived_from_idx" ON "file_objects"("derived_from");

-- AddForeignKey
ALTER TABLE "file_usage_index"
    ADD CONSTRAINT "file_usage_index_file_id_fkey"
    FOREIGN KEY ("file_id") REFERENCES "file_objects"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
