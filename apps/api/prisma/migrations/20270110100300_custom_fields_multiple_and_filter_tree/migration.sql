-- Миграция #1748 и #1749:
-- 1. Унификация множественных атрибутов через `settings.multiple = true`
--    с удалением парных типов `multienum` и `users`.
-- 2. Перенос `settings.projectTypeIds` в универсальный `settings.filterTree`
--    и полное удаление ключа `projectTypeIds`.
-- 3. Сужение `field_definitions_type_check` до 19 базовых типов.

-- 1. Конвертация парных типов `multienum` → `enum` и `users` → `user`.
UPDATE "field_definitions"
SET "type" = 'enum',
    "settings" = COALESCE("settings", '{}'::jsonb) || '{"multiple": true}'::jsonb
WHERE "type" = 'multienum';

UPDATE "field_definitions"
SET "type" = 'user',
    "settings" = COALESCE("settings", '{}'::jsonb) || '{"multiple": true}'::jsonb
WHERE "type" = 'users';

-- 2. Конвертация непустого `settings.projectTypeIds` в `settings.filterTree` (`type in [...]`).
UPDATE "field_definitions"
SET "settings" = (COALESCE("settings", '{}'::jsonb) - 'projectTypeIds') || jsonb_build_object(
  'filterTree',
  jsonb_build_object(
    'kind', 'group',
    'logic', 'and',
    'items', jsonb_build_array(
      jsonb_build_object(
        'kind', 'rule',
        'field', 'type',
        'op', 'in',
        'value', "settings" -> 'projectTypeIds'
      )
    )
  )
)
WHERE "type" = 'project'
  AND CASE
    WHEN jsonb_typeof("settings" -> 'projectTypeIds') = 'array'
      THEN jsonb_array_length("settings" -> 'projectTypeIds') > 0
    ELSE false
  END
  AND ("settings" -> 'filterTree' IS NULL OR "settings" -> 'filterTree' = 'null'::jsonb);

-- Удаляем пустой или остаточный ключ `projectTypeIds` (без легаси).
UPDATE "field_definitions"
SET "settings" = "settings" - 'projectTypeIds'
WHERE "settings" ? 'projectTypeIds';

-- Проверка инварианта перед сужением CHECK.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "field_definitions" WHERE "type" IN ('multienum', 'users')) THEN
    RAISE EXCEPTION 'Migration invariant failed: legacy custom field types remain';
  END IF;
  IF EXISTS (SELECT 1 FROM "field_definitions" WHERE "settings" ? 'projectTypeIds') THEN
    RAISE EXCEPTION 'Migration invariant failed: settings.projectTypeIds remains';
  END IF;
END $$;

-- 3. Обновление домена типов атрибутов (ровно 19 базовых типов из @nodus/contracts).
ALTER TABLE "field_definitions" DROP CONSTRAINT "field_definitions_type_check";
ALTER TABLE "field_definitions"
    ADD CONSTRAINT "field_definitions_type_check"
    CHECK ("type" IN (
      'text', 'long_text', 'number', 'money', 'date', 'datetime',
      'duration', 'bool', 'enum', 'user',
      'department', 'project', 'counterparty', 'task', 'letter',
      'node', 'registry_row', 'link', 'counter'
    ));
