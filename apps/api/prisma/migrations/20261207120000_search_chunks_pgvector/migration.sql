-- Расширение pgvector и единая таблица чанков `search_chunks` (#1251, ADR-0062).
-- Общая векторная база для `Ctrl+K` (#1252), RAG Базы знаний (#1209) и ИИ-ассистента (#889).
-- Конфиденциальные письма (ADR-0050) в таблицу не попадают; при смене флага или удалении
-- источника чанки удаляются немедленно.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE search_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type TEXT NOT NULL,
  source_id UUID NOT NULL,
  file_id UUID NULL,
  chunk_index INT NOT NULL,
  page INT NULL,
  heading_slug TEXT NULL,
  heading_path TEXT NULL,
  context_prefix TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  content_sha256 CHAR(64) NOT NULL,
  embedding_model TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Уникальный ключ чанка: нормализация NULL file_id через sentinel-UUID для ON CONFLICT и дедупа.
CREATE UNIQUE INDEX search_chunks_identity_uidx
  ON search_chunks (
    source_type,
    source_id,
    COALESCE(file_id, '00000000-0000-0000-0000-000000000000'::uuid),
    chunk_index
  );

-- HNSW-индекс по косинусному расстоянию (векторы L2-нормализованы, Matryoshka 1024d).
CREATE INDEX search_chunks_embedding_hnsw_idx
  ON search_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX search_chunks_source_idx
  ON search_chunks (source_type, source_id);

CREATE INDEX search_chunks_file_idx
  ON search_chunks (file_id)
  WHERE file_id IS NOT NULL;
