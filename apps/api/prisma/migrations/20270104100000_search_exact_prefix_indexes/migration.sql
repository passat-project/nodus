-- Поиск (#1695): частичные expression-индексы для регистронезависимого
-- префиксного поиска по `payload->>'regNumber'` и `payload->>'code'`.
--
-- В `exactCondition()` (search-query.sql.ts) условия
--   lower(doc.payload->>'regNumber') LIKE lower($prefix) ESCAPE '\'
--   lower(doc.payload->>'code')      LIKE lower($prefix) ESCAPE '\'
-- не матчились с btree-индексами без `lower()` и `text_pattern_ops`,
-- из-за чего на 1.2M строк `search_documents` планировщик уходил в
-- Parallel Seq Scan (~426 мс в exact_leg, ~4 756 мс в buildCountsSql).
-- Частичные индексы покрывают только строки с ненулевым полем
-- (письма/проекты — единицы/десятки строк из миллиона), оставаясь крошечными.
--
-- ОПЕРАЦИОННО: `CREATE INDEX CONCURRENTLY` внутри транзакции Prisma запрещён,
-- поэтому `CREATE INDEX IF NOT EXISTS` возьмёт `SHARE` lock на время скана
-- (чтение `SELECT` работает, запись в `search_documents` ждёт). На живом проде
-- с большой нагрузкой допустимо предварительно создать индексы вручную через
-- `CREATE INDEX CONCURRENTLY` до `migrate deploy` — `IF NOT EXISTS` их увидит
-- (при условии, что индекс не остался в состоянии `INVALID`).

CREATE INDEX IF NOT EXISTS "search_documents_reg_number_lower_prefix_idx"
    ON "search_documents" (lower(("payload" ->> 'regNumber')) text_pattern_ops)
    WHERE ("payload" ->> 'regNumber') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "search_documents_code_lower_prefix_idx"
    ON "search_documents" (lower(("payload" ->> 'code')) text_pattern_ops)
    WHERE ("payload" ->> 'code') IS NOT NULL;

ANALYZE "search_documents";
