# PostgreSQL 18 Alpine + pgvector v0.8.7 (#1251, ADR-0062).
#
# Почему сборка поверх `postgres:18-alpine`, а не готовый Debian-образ `pgvector/pgvector:0.8.7-pg18`:
# существующий продовый том `nodus_pgdata` инициализирован на Alpine (musl `en_US.utf8`).
# Переход musl → glibc меняет порядок сортировки строк (`'B' < 'a'` vs `'a' < 'B'`) и
# тихо ломает B-tree индексы на проде. Multi-stage сборка pgvector поверх того же
# `postgres:18-alpine` обеспечивает 100% zero-downtime обновление без REINDEX и простоя.

FROM postgres:18-alpine AS builder

ARG PGVECTOR_VERSION=v0.8.7
ARG PGVECTOR_COMMIT=f37c13f68b57d2c3472b2214fbcff699d6d34876

# Собираем pgvector чистым GCC без LLVM bitcode (`with_llvm=no`): сборка занимает ~25 с
# и не тянет 200 МБ clang/llvm; `OPTFLAGS=""` отключает `-march=native` ради переносимости CPU.
# Проверяем точный commit SHA тега (supply-chain пиннинг).
RUN apk add --no-cache \
      git \
      build-base \
  && git clone --depth 1 --branch "${PGVECTOR_VERSION}" https://github.com/pgvector/pgvector.git /tmp/pgvector \
  && cd /tmp/pgvector \
  && test "$(git rev-parse HEAD)" = "${PGVECTOR_COMMIT}" \
  && make OPTFLAGS="" with_llvm=no \
  && make install with_llvm=no \
  && rm -rf /tmp/pgvector

FROM postgres:18-alpine

# Копируем только скомпилированное расширение pgvector (~300 КБ), оставляя минимальный runtime.
COPY --from=builder /usr/local/lib/postgresql/vector.so /usr/local/lib/postgresql/vector.so
COPY --from=builder /usr/local/share/postgresql/extension/vector* /usr/local/share/postgresql/extension/
