-- Таблица связей «индексированный родительский документ ↔ файл» для pre-filter
-- видимости сущности `file` в едином поиске без кросс-модульных чтений (#1833).
CREATE TABLE "search_document_files" (
    "file_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,

    CONSTRAINT "search_document_files_pkey" PRIMARY KEY ("file_id", "source_type", "source_id")
);

CREATE INDEX "search_document_files_source_idx"
    ON "search_document_files"("source_type", "source_id");
