-- Идемпотентная нормализация ключей порядка (fractional-index, #1448):
-- алгоритм keyBetween запрещает пустые строки, не-base62 символы и хвостовой '0'
-- (например, импортированные из Bitrix24 ключи вида 'a0000010' или сидовые 'a10').
-- Дописывание '1' к ключу с хвостовым '0' сохраняет исходный байтовый порядок
-- (COLLATE "C"): 'a00000101' < 'a00000201'. Повторный запуск обновляет 0 строк.

UPDATE "tasks"
SET "stage_order" = CASE
  WHEN "stage_order" = '' OR "stage_order" !~ '^[0-9A-Za-z]+$' THEN 'V'
  ELSE "stage_order" || '1'
END
WHERE "stage_order" = ''
   OR "stage_order" LIKE '%0'
   OR "stage_order" !~ '^[0-9A-Za-z]+$';

UPDATE "task_checklist_items"
SET "sort_order" = CASE
  WHEN "sort_order" = '' OR "sort_order" !~ '^[0-9A-Za-z]+$' THEN 'V'
  ELSE "sort_order" || '1'
END
WHERE "sort_order" = ''
   OR "sort_order" LIKE '%0'
   OR "sort_order" !~ '^[0-9A-Za-z]+$';

UPDATE "project_nodes"
SET "order" = CASE
  WHEN "order" = '' OR "order" !~ '^[0-9A-Za-z]+$' THEN 'V'
  ELSE "order" || '1'
END
WHERE "order" = ''
   OR "order" LIKE '%0'
   OR "order" !~ '^[0-9A-Za-z]+$';

UPDATE "task_personal_placements"
SET "sort_order" = CASE
  WHEN "sort_order" = '' OR "sort_order" !~ '^[0-9A-Za-z]+$' THEN 'V'
  ELSE "sort_order" || '1'
END
WHERE "sort_order" = ''
   OR "sort_order" LIKE '%0'
   OR "sort_order" !~ '^[0-9A-Za-z]+$';
