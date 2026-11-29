-- #1074: id генерирует Prisma-клиент (`@default(uuid())`, как у всех моделей
-- схемы), а миграция 20261201170000 создала колонку с DEFAULT в БД — схема и
-- база расходились, и каждый `prisma migrate dev` предлагал лишний
-- DROP DEFAULT. Все INSERT в user_tokens идут через клиент (сырые запросы —
-- только SELECT). Данные не трогаются.
ALTER TABLE "user_tokens" ALTER COLUMN "id" DROP DEFAULT;
