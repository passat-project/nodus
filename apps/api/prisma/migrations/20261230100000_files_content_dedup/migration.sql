-- Контентная дедупликация файлов в SILO (CAS, ADR-0068, #1504).
-- Expand-only миграция: существующие legacy-файлы (blob_id IS NULL) продолжают работать по key.

-- CreateTable
CREATE TABLE "file_blobs" (
    "id" UUID NOT NULL,
    "bucket" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'active',
    "orphaned_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_blobs_pkey" PRIMARY KEY ("id")
);

-- DropIndex: несколько логических файлов могут делить один физический ключ блоба
DROP INDEX "file_objects_key_key";

-- AlterTable
ALTER TABLE "file_objects" ADD COLUMN "blob_id" UUID;

-- AlterTable
ALTER TABLE "file_versions" ADD COLUMN "blob_id" UUID;

-- AlterTable
ALTER TABLE "file_derivatives" ADD COLUMN "blob_id" UUID,
ADD COLUMN "source_sha256" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "file_blobs_storage_key_key" ON "file_blobs"("storage_key");

-- CreateIndex
CREATE INDEX "file_blobs_state_orphaned_at_idx" ON "file_blobs"("state", "orphaned_at");

-- Частичный unique: в каждый момент в бакете существует не более одного активного
-- физического блоба для данного SHA-256 (блобы в state='deleting' не блокируют новые загрузки).
CREATE UNIQUE INDEX "file_blobs_active_bucket_sha256_key"
ON "file_blobs"("bucket", "sha256")
WHERE "state" = 'active';

-- Инварианты содержимого и жизненного цикла блоба (Prisma CHECK не выражает).
ALTER TABLE "file_blobs"
ADD CONSTRAINT "file_blobs_invariants_check"
CHECK ("size" >= 0 AND "sha256" ~ '^[0-9a-f]{64}$' AND "state" IN ('active', 'deleting'));

-- CreateIndex
CREATE INDEX "file_objects_key_idx" ON "file_objects"("key");

-- CreateIndex
CREATE INDEX "file_objects_blob_id_idx" ON "file_objects"("blob_id");

-- CreateIndex
CREATE INDEX "file_versions_blob_id_idx" ON "file_versions"("blob_id");

-- CreateIndex
CREATE INDEX "file_versions_key_idx" ON "file_versions"("key");

-- CreateIndex
CREATE INDEX "file_derivatives_blob_id_idx" ON "file_derivatives"("blob_id");

-- CreateIndex
CREATE INDEX "file_derivatives_key_idx" ON "file_derivatives"("key");

-- CreateIndex
CREATE INDEX "file_derivatives_source_sha256_kind_status_idx"
ON "file_derivatives"("source_sha256", "kind", "status");

-- AddForeignKey: ON DELETE RESTRICT страхует от случайного удаления живого блоба
ALTER TABLE "file_objects"
ADD CONSTRAINT "file_objects_blob_id_fkey"
FOREIGN KEY ("blob_id") REFERENCES "file_blobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_versions"
ADD CONSTRAINT "file_versions_blob_id_fkey"
FOREIGN KEY ("blob_id") REFERENCES "file_blobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_derivatives"
ADD CONSTRAINT "file_derivatives_blob_id_fkey"
FOREIGN KEY ("blob_id") REFERENCES "file_blobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
