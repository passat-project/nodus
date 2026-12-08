# Образ PostgreSQL 18 + `pgvector` v0.8.7 (`nodus-postgres`)

Собирается multi-stage поверх официального `postgres:18-alpine` (#1251, ADR-0062).

## Зачем отдельный Dockerfile

- Прод Nodus работает на `postgres:18-alpine` (musl `en_US.utf8`), тогда как официальные образы `pgvector/pgvector` выпускаются только на Debian (glibc).
- Прямая подмена musl → glibc на живом томе `nodus_pgdata` ломает порядок сортировки B-tree индексов.
- Данный образ сохраняет 100% бинарную совместимость со старым томом `nodus_pgdata` (zero-downtime обновление на проде) и добавляет расширение `pgvector` v0.8.7 с поддержкой HNSW и `hnsw.iterative_scan = relaxed_order`.

## Использование

- Dev / локальная сборка: `docker compose build postgres && docker compose up -d postgres`
- Прод (CI `images.yml`): `ghcr.io/passat-project/nodus-postgres:infra-<hash>` — content-hash каталога `infra/postgres` (#1324); тег меняется только при изменении Dockerfile/файлов и не привязан к версии портала.
- CI-тесты (чистая tmpfs-БД): используют официальный `pgvector/pgvector:0.8.7-pg18`.
