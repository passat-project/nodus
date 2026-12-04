-- #1060: удаление юридических справочников и legacy-полей сотрудника.
--
-- Решение владельца 04.12.2026: юридические отделы и должности не нужны,
-- значения не переносим и не сохраняем. Миграция forward-only: откат —
-- восстановление из бэкапа/предыдущего образа (см. runbook prod-update).
--
-- 1. Юридические подразделения: роли и заместители уходят каскадом FK,
--    дочерние узлы получают parent_id = NULL (SetNull), исторические
--    users.legal_department_id обнуляются (колонка удаляется ниже).
DELETE FROM "departments" WHERE "kind" = 'legal';

-- 2. Юридические должности: users.legal_position_id и аномальный
--    users.position_id на legal-должность обнуляются FK SetNull.
DELETE FROM "positions" WHERE "kind" = 'legal';

-- 3. Удаляем legacy-поля сотрудника вместе с их FK и индексами.
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_legal_department_id_fkey";
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_legal_position_id_fkey";
DROP INDEX IF EXISTS "users_legal_department_id_idx";
DROP INDEX IF EXISTS "users_legal_position_id_idx";
ALTER TABLE "users" DROP COLUMN "legal_department_id";
ALTER TABLE "users" DROP COLUMN "legal_position_id";
