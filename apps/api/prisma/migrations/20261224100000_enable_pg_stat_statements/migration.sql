-- Включаем встроенное расширение PostgreSQL для профилирования SQL-запросов на проде (#1432).
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
