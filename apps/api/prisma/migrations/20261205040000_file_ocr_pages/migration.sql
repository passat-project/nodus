-- Расширение кэша текста вложений и постраничная таблица для локального OCR (#1246).
-- Безопасная аддитивная миграция (expand-only, без блокирующей перезаписи таблиц).

-- 1. Расширяем file_text_extracts статусом OCR, SHA-256 для дедупликации и текстом ошибки.
ALTER TABLE "file_text_extracts"
  ADD COLUMN "ocr_status" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN "content_sha256" TEXT,
  ADD COLUMN "ocr_error" TEXT;

CREATE INDEX "file_text_extracts_content_sha256_idx"
  ON "file_text_extracts"("content_sha256");

CREATE INDEX "file_text_extracts_ocr_status_idx"
  ON "file_text_extracts"("ocr_status");

-- 2. Постраничный индекс извлечённого и распознанного текста вложений.
CREATE TABLE "file_text_pages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "file_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "page" INTEGER NOT NULL,
  "text" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'native',
  "confidence" DOUBLE PRECISION,
  "ocr_status" TEXT NOT NULL DEFAULT 'ready',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "file_text_pages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "file_text_pages_file_id_fkey"
    FOREIGN KEY ("file_id") REFERENCES "file_objects"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "file_text_pages_file_id_page_key"
  ON "file_text_pages"("file_id", "page");

CREATE INDEX "file_text_pages_file_id_version_idx"
  ON "file_text_pages"("file_id", "version");

-- Раскрытое выражение FTS (урок #952 / 20261201130000_search_tsv_index_fix):
-- PostgreSQL напрямую использует GIN-индекс при запросах `to_tsvector('russian', coalesce("text", '')) @@ ...`.
CREATE INDEX "file_text_pages_tsv_expr_idx"
  ON "file_text_pages"
  USING GIN ((to_tsvector('russian', coalesce("text", ''))));

-- 3. Массив ID вложений в search_documents для постраничной ноги поиска по 100-страничным PDF.
ALTER TABLE "search_documents"
  ADD COLUMN "attachment_file_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

CREATE INDEX "search_documents_attachment_file_ids_gin"
  ON "search_documents"
  USING GIN ("attachment_file_ids");
