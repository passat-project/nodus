-- Посев #638 «Задания смежникам и сметчикам» + реквизиты и роли типа проекта «Договор»
-- (ADR-0021 «засев один раз», ADR-0037 п.11, ADR-0042, ADR-0065):
-- 1) справочники `assignment-issue-kind` («Вид выдачи задания») и `assignment-issue-state` («Состояние выдачи задания»);
-- 2) атрибуты «Договора» («Сметная документация» и 4 роли: Ведущий АР/КР/ИОС, Сметный отдел);
-- 3) атрибуты заданий смежникам/сметчикам (комплект-получатель, получатель, пути к файлам, что изменилось, вид выдачи, версия, последняя выдача, причина отклонения);
-- 4) реестр «Выдачи заданий» (`code = 'assignment-issues'`) с формульными колонками из карточки задания.
-- Полностью идемпотентно: повторный прогон и существующие пользовательские данные безопасны.

-- 1. Справочники (НЕ системные: администратор правит значения без разработки).
INSERT INTO "dictionaries" ("id", "code", "name", "hierarchical", "is_system", "created_at", "updated_at")
VALUES
  ('63800000-0000-4000-8400-000000000001', 'assignment-issue-kind',  'Вид выдачи задания',       false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('63800000-0000-4000-8400-000000000002', 'assignment-issue-state', 'Состояние выдачи задания', false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "dictionary_items" ("id", "dictionary_id", "code", "name", "color", "sort_order", "created_at", "updated_at")
SELECT v."id", d."id", v."code", v."name", v."color", v."sort_order", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "dictionaries" d
CROSS JOIN (VALUES
  ('63800000-0000-4000-8401-000000000001'::uuid, 'new_revision', 'Новая редакция',      NULL::text, 10),
  ('63800000-0000-4000-8401-000000000002'::uuid, 'addendum',     'Дополнение к версии', NULL::text, 20)
) AS v("id", "code", "name", "color", "sort_order")
WHERE d."code" = 'assignment-issue-kind'
ON CONFLICT ("dictionary_id", "code") DO NOTHING;

INSERT INTO "dictionary_items" ("id", "dictionary_id", "code", "name", "color", "sort_order", "created_at", "updated_at")
SELECT v."id", d."id", v."code", v."name", v."color", v."sort_order", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "dictionaries" d
CROSS JOIN (VALUES
  ('63800000-0000-4000-8402-000000000001'::uuid, 'in_review', 'На ознакомлении', 'info',    10),
  ('63800000-0000-4000-8402-000000000002'::uuid, 'accepted',  'Принято',         'success', 20),
  ('63800000-0000-4000-8402-000000000003'::uuid, 'rejected',  'Отклонено',       'danger',  30)
) AS v("id", "code", "name", "color", "sort_order")
WHERE d."code" = 'assignment-issue-state'
ON CONFLICT ("dictionary_id", "code") DO NOTHING;

-- 2. Портальные атрибуты и реестр «Выдачи заданий».
DO $$
DECLARE
  sys_actor UUID := '00000000-0000-4000-8000-000000000000'::uuid;
  reg_issues_id UUID := '63800000-0000-4000-8200-000000000001'::uuid;
  dict_kind_id UUID;
  dict_state_id UUID;

  rec RECORD;
  free_name TEXT;
  suffix INT;

  n_task INT;
  n_issue_kind INT;
  n_changes INT;

  has_task_cond JSONB;
  f_kind_from_task JSONB;
  f_changes_from_task JSONB;
BEGIN
  SELECT "id" INTO dict_kind_id FROM "dictionaries" WHERE "code" = 'assignment-issue-kind' LIMIT 1;
  SELECT "id" INTO dict_state_id FROM "dictionaries" WHERE "code" = 'assignment-issue-state' LIMIT 1;

  -- 2.1. Атрибуты «Договора», заданий смежникам/сметчикам и реестра «Выдачи заданий».
  FOR rec IN
    SELECT * FROM (VALUES
      -- Атрибуты типа проекта «Договор» (флаг смет + 4 именованные роли проекта)
      ('63800000-0000-4000-8000-000000000001'::uuid, 'bool',         'Сметная документация',        '{}'::jsonb,                                                        NULL::jsonb,   301),
      ('63800000-0000-4000-8000-000000000002'::uuid, 'user',         'Ведущий АР',                  '{}'::jsonb,                                                        NULL::jsonb,   302),
      ('63800000-0000-4000-8000-000000000003'::uuid, 'user',         'Ведущий КР',                  '{}'::jsonb,                                                        NULL::jsonb,   303),
      ('63800000-0000-4000-8000-000000000004'::uuid, 'user',         'Ведущий ИОС',                 '{}'::jsonb,                                                        NULL::jsonb,   304),
      ('63800000-0000-4000-8000-000000000005'::uuid, 'user',         'Сметный отдел',               '{}'::jsonb,                                                        NULL::jsonb,   305),
      -- Атрибуты заданий смежникам и сметчикам
      ('63800000-0000-4000-8000-000000000010'::uuid, 'node',         'Комплект-получатель',         '{}'::jsonb,                                                        NULL::jsonb,   310),
      ('63800000-0000-4000-8000-000000000011'::uuid, 'user',         'Получатель задания',          '{}'::jsonb,                                                        NULL::jsonb,   311),
      ('63800000-0000-4000-8000-000000000012'::uuid, 'link',         'Пути к файлам',               '{}'::jsonb,                                                        NULL::jsonb,   312),
      ('63800000-0000-4000-8000-000000000013'::uuid, 'long_text',    'Что изменилось',              '{}'::jsonb,                                                        NULL::jsonb,   313),
      ('63800000-0000-4000-8000-000000000014'::uuid, 'enum',         'Вид выдачи',                  jsonb_build_object('dictionaryId', dict_kind_id::text),             NULL::jsonb,   314),
      ('63800000-0000-4000-8000-000000000015'::uuid, 'number',       'Версия',                      '{"precision":0}'::jsonb,                                           NULL::jsonb,   315),
      ('63800000-0000-4000-8000-000000000016'::uuid, 'registry_row', 'Последняя выдача',            jsonb_build_object('registryId', reg_issues_id::text),              NULL::jsonb,   316),
      ('63800000-0000-4000-8000-000000000017'::uuid, 'text',         'Причина отклонения',          '{}'::jsonb,                                                        NULL::jsonb,   317),
      -- Атрибуты реестра «Выдачи заданий»
      ('63800000-0000-4000-8000-000000000020'::uuid, 'task',         'Задание',                     '{}'::jsonb,                                                        NULL::jsonb,   320),
      ('63800000-0000-4000-8000-000000000021'::uuid, 'text',         'Версия выдачи',               '{}'::jsonb,                                                        NULL::jsonb,   321),
      ('63800000-0000-4000-8000-000000000022'::uuid, 'enum',         'Состояние выдачи',            jsonb_build_object('dictionaryId', dict_state_id::text),            NULL::jsonb,   322),
      ('63800000-0000-4000-8000-000000000023'::uuid, 'user',         'Кто принял',                  '{}'::jsonb,                                                        NULL::jsonb,   323),
      ('63800000-0000-4000-8000-000000000024'::uuid, 'date',         'Дата решения',                '{}'::jsonb,                                                        NULL::jsonb,   324),
      ('63800000-0000-4000-8000-000000000025'::uuid, 'text',         'Причина отклонения выдачи',   '{}'::jsonb,                                                        NULL::jsonb,   325),
      ('63800000-0000-4000-8000-000000000026'::uuid, 'text',         'Вид выдачи (из задания)',     '{}'::jsonb,                                                        NULL::jsonb,   326),
      ('63800000-0000-4000-8000-000000000027'::uuid, 'text',         'Что изменилось (из задания)', '{}'::jsonb,                                                        NULL::jsonb,   327)
    ) AS t(f_id, f_type, f_name, f_settings, f_default, f_sort)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM "field_definitions" WHERE "id" = rec.f_id) THEN
      free_name := rec.f_name;
      suffix := 1;
      WHILE EXISTS (SELECT 1 FROM "field_definitions" WHERE lower(btrim("name")) = lower(free_name)) LOOP
        suffix := suffix + 1;
        free_name := rec.f_name || ' ' || suffix::text;
      END LOOP;
      INSERT INTO "field_definitions" (
        "id", "number", "type", "name", "hint", "settings", "default_value",
        "report_indexed", "is_company", "employee_card", "sort_order",
        "created_by_id", "number_series_id", "created_at", "updated_at"
      ) VALUES (
        rec.f_id, nextval('field_definitions_number_seq'), rec.f_type, free_name, NULL,
        rec.f_settings, rec.f_default, false, false, false, rec.f_sort,
        NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
      ON CONFLICT ("id") DO NOTHING;
    END IF;
  END LOOP;

  -- 2.2. Реестр «Выдачи заданий» (`code = 'assignment-issues'`).
  IF NOT EXISTS (SELECT 1 FROM "registries" WHERE "code" = 'assignment-issues' OR "id" = reg_issues_id) THEN
    INSERT INTO "registries" (
      "id", "code", "name", "description", "icon", "color",
      "access_json", "form_json", "title_field_id",
      "append_only", "catalog_revision", "created_by", "created_at", "updated_at"
    ) VALUES (
      reg_issues_id,
      'assignment-issues',
      'Выдачи заданий',
      'История выдач и подтверждений заданий смежникам и сметчикам по версиям.',
      'send',
      'blue',
      jsonb_build_object(
        'view',   jsonb_build_object('mode', 'all', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'create', jsonb_build_object('mode', 'restricted', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'edit',   jsonb_build_object('mode', 'restricted', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'delete', jsonb_build_object('mode', 'restricted', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb)
      ),
      jsonb_build_object(
        'fields', jsonb_build_array(
          jsonb_build_object('fieldId', '63800000-0000-4000-8000-000000000020', 'state', 'optional'),
          jsonb_build_object('fieldId', '63800000-0000-4000-8000-000000000021', 'state', 'optional'),
          jsonb_build_object('fieldId', '63800000-0000-4000-8000-000000000022', 'state', 'optional'),
          jsonb_build_object('fieldId', '63800000-0000-4000-8000-000000000023', 'state', 'optional'),
          jsonb_build_object('fieldId', '63800000-0000-4000-8000-000000000024', 'state', 'optional'),
          jsonb_build_object('fieldId', '63800000-0000-4000-8000-000000000025', 'state', 'optional')
        )
      ),
      '63800000-0000-4000-8000-000000000021'::uuid,
      true,
      1,
      sys_actor,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    );
  END IF;

  -- 2.3. Привязки колонок реестра «Выдачи заданий» (включая формулы из карточки задания).
  SELECT "number" INTO n_task       FROM "field_definitions" WHERE "id" = '63800000-0000-4000-8000-000000000020';
  SELECT "number" INTO n_issue_kind FROM "field_definitions" WHERE "id" = '63800000-0000-4000-8000-000000000014';
  SELECT "number" INTO n_changes    FROM "field_definitions" WHERE "id" = '63800000-0000-4000-8000-000000000013';

  has_task_cond := jsonb_build_object(
    'kind', 'op', 'op', 'gt',
    'args', jsonb_build_array(
      jsonb_build_object(
        'kind', 'call', 'fn', 'len',
        'args', jsonb_build_array(
          jsonb_build_object(
            'kind', 'op', 'op', 'concat',
            'args', jsonb_build_array(
              jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'self'), 'number', n_task, 'name', 'Задание'),
              jsonb_build_object('kind', 'literal', 'value', '')
            )
          )
        )
      ),
      jsonb_build_object('kind', 'literal', 'value', 0)
    )
  );

  f_kind_from_task := jsonb_build_object(
    'kind', 'call', 'fn', 'if',
    'args', jsonb_build_array(
      has_task_cond,
      jsonb_build_object(
        'kind', 'op', 'op', 'concat',
        'args', jsonb_build_array(
          jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'ref_field', 'field', n_task), 'number', n_issue_kind, 'name', 'Вид выдачи'),
          jsonb_build_object('kind', 'literal', 'value', '')
        )
      ),
      jsonb_build_object('kind', 'literal', 'value', '')
    )
  );

  f_changes_from_task := jsonb_build_object(
    'kind', 'call', 'fn', 'if',
    'args', jsonb_build_array(
      has_task_cond,
      jsonb_build_object(
        'kind', 'op', 'op', 'concat',
        'args', jsonb_build_array(
          jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'ref_field', 'field', n_task), 'number', n_changes, 'name', 'Что изменилось'),
          jsonb_build_object('kind', 'literal', 'value', '')
        )
      ),
      jsonb_build_object('kind', 'literal', 'value', '')
    )
  );

  INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "default_formula", "number_on_create", "created_at")
  SELECT gen_random_uuid(), v.def_id, 'registry_kind', reg_issues_id, v.formula, false, CURRENT_TIMESTAMP
  FROM (VALUES
    ('63800000-0000-4000-8000-000000000020'::uuid, NULL::jsonb),
    ('63800000-0000-4000-8000-000000000021'::uuid, NULL::jsonb),
    ('63800000-0000-4000-8000-000000000022'::uuid, NULL::jsonb),
    ('63800000-0000-4000-8000-000000000023'::uuid, NULL::jsonb),
    ('63800000-0000-4000-8000-000000000024'::uuid, NULL::jsonb),
    ('63800000-0000-4000-8000-000000000025'::uuid, NULL::jsonb),
    ('63800000-0000-4000-8000-000000000026'::uuid, f_kind_from_task),
    ('63800000-0000-4000-8000-000000000027'::uuid, f_changes_from_task)
  ) AS v(def_id, formula)
  WHERE EXISTS (SELECT 1 FROM "registries" WHERE "id" = reg_issues_id)
  ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;
END $$;
