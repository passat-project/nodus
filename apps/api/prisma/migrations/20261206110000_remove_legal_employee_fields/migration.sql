-- #1060: удаление юридических справочников и legacy-полей сотрудника.
--
-- Решение владельца 04.12.2026: юридические отделы и должности не нужны,
-- значения не переносим и не сохраняем. Миграция forward-only: откат —
-- восстановление из бэкапа/предыдущего образа (см. runbook prod-update).
--
-- Перед удалением — падающая проверка: legal-строки не должны быть
-- управленческими ссылками (иначе FK SetNull молча обнулит department_id/
-- position_id или создаст второй management-корень). Если строки есть —
-- миграция останавливается, их разбирают вручную до выкатки.
DO $$
DECLARE
  wrong_department integer;
  wrong_position integer;
  wrong_child integer;
BEGIN
  SELECT count(*) INTO wrong_department
  FROM "users" u
  JOIN "departments" d ON d."id" = u."department_id"
  WHERE d."kind" = 'legal';

  SELECT count(*) INTO wrong_position
  FROM "users" u
  JOIN "positions" p ON p."id" = u."position_id"
  WHERE p."kind" = 'legal';

  SELECT count(*) INTO wrong_child
  FROM "departments" c
  JOIN "departments" p ON p."id" = c."parent_id"
  WHERE p."kind" = 'legal' AND c."kind" = 'management';

  IF wrong_department > 0 OR wrong_position > 0 OR wrong_child > 0 THEN
    RAISE EXCEPTION
      '#1060: legal dictionaries break management references (users.department_id=%, users.position_id=%, management children of legal=%); resolve manually',
      wrong_department, wrong_position, wrong_child;
  END IF;
END $$;

-- 1. Юридические подразделения: роли и заместители уходят каскадом FK,
--    дочерние узлы получают parent_id = NULL (SetNull), исторические
--    users.legal_department_id обнуляются (колонка удаляется ниже).
DELETE FROM "departments" WHERE "kind" = 'legal';

-- 2. Юридические должности: users.legal_position_id обнуляется FK SetNull
--    (колонка удаляется ниже). Управленческая users.position_id проверена
--    выше и на legal-должность не ссылается.
DELETE FROM "positions" WHERE "kind" = 'legal';

-- 3. Удаляем legacy-поля сотрудника вместе с их FK и индексами.
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_legal_department_id_fkey";
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_legal_position_id_fkey";
DROP INDEX IF EXISTS "users_legal_department_id_idx";
DROP INDEX IF EXISTS "users_legal_position_id_idx";
ALTER TABLE "users" DROP COLUMN "legal_department_id";
ALTER TABLE "users" DROP COLUMN "legal_position_id";
