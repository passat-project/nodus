-- Перевод векторной колонки `search_chunks.embedding` на `halfvec(1024)` (float16)
-- и выделение partial HNSW-индекса для Базы знаний (#1264, дополнение ADR-0062).
--
-- В PostgreSQL 18 страница = 8 КБ; один `vector(1024)` (~4394 B > 4076 B) занимает всю
-- страницу (1 узел/стр., ~7.6 ГБ HNSW RAM на 1M чанков). `halfvec(1024)` (~2346 B) укладывает
-- 3 узла на страницу (~2.5 ГБ/1M — 3× экономия RAM и 2× диска) при потере Recall < 0.2%,
-- полностью перекрываемой реранкером `bge-reranker-v2-m3`.
-- Partial-индекс `kb_page` защищает полноту RAG Базы знаний от миллионов чанков чатов.

DROP INDEX IF EXISTS search_chunks_embedding_hnsw_idx;

ALTER TABLE search_chunks
  ALTER COLUMN embedding TYPE halfvec(1024)
  USING embedding::halfvec(1024);

CREATE INDEX search_chunks_embedding_hnsw_idx
  ON search_chunks USING hnsw (embedding halfvec_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX search_chunks_kb_embedding_hnsw_idx
  ON search_chunks USING hnsw (embedding halfvec_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE source_type = 'kb_page';

-- Пересобираем статистику планировщика после ALTER COLUMN TYPE, чтобы PG 18 сразу строил HNSW-план (#1264).
ANALYZE search_chunks;
