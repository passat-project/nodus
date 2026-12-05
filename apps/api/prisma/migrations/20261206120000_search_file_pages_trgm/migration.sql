-- Триграммный GIN-индекс по готовому OCR/нативному тексту вложений (#1250):
-- используется мягким fallback-поиском по `file_text_pages` для защиты от опечаток OCR (1–2 буквы)
-- оператором `<%` с `SET LOCAL pg_trgm.word_similarity_threshold = 0.55`.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "file_text_pages_text_trgm_idx"
  ON "file_text_pages"
  USING GIN ("text" gin_trgm_ops)
  WHERE "ocr_status" = 'ready';
