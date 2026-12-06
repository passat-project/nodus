-- Б10 «Комплект» (#557, ADR-0021 «засев один раз», ADR-0042 п.1–5, п.10):
-- Чистый идемпотентный посев настроек ядра (0 доменного кода в ядре):
-- 1) справочник причин изменений `change-reason` (ГОСТ 21.1101 табл. Л.1 / СТБ 2255);
-- 2) атрибуты и серии счётчиков (`kit-revision`, `change-book-number`, `waybill-number`);
-- 3) реестры «Книга изменений» (`append_only = true`, права роли «Нормоконтроль») и «Накладные»;
-- 4) привязка «Инв. №» и проверка «Все комплекты выданы» на кнопках «Сдать заказчику» маршрута «Договор»;
-- 5) системный код `kit` на виде папки «Комплект» (показатели, подпись и действия досевает CatalogBootstrap).

-- 1. Несистемная роль «Нормоконтроль» (#557): управляется админом как обычная роль.
INSERT INTO "roles" ("id", "code", "name", "description", "is_system", "created_at", "updated_at")
VALUES (
  '55700000-0000-4000-8600-000000000001',
  'normocontrol',
  'Нормоконтроль',
  'Контроль комплектов, правка и аннулирование записей в книге изменений',
  false,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO NOTHING;

-- 1.1. Справочник кодов причин изменений (ГОСТ 21.1101 / СТБ 2255), НЕ системный (правится админом).
INSERT INTO "dictionaries" ("id", "code", "name", "hierarchical", "is_system", "created_at", "updated_at")
VALUES ('55700000-0000-4000-8400-000000000001', 'change-reason', 'Причины изменений', false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "dictionary_items" ("id", "dictionary_id", "code", "name", "sort_order", "created_at", "updated_at")
SELECT gen_random_uuid(), d."id", v."code", v."name", v."sort_order", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "dictionaries" d
CROSS JOIN (VALUES
  ('1', '1 — Усовершенствование', 10),
  ('2', '2 — Изменение норм', 20),
  ('3', '3 — Требования заказчика', 30),
  ('4', '4 — Устранение ошибок', 40),
  ('5', '5 — Прочее', 50)
) AS v("code", "name", "sort_order")
WHERE d."code" = 'change-reason'
ON CONFLICT ("dictionary_id", "code") DO NOTHING;

-- 2. Проставляем системный код `kit` существующему виду папки «Комплект».
UPDATE "node_kinds"
SET "code" = 'kit', "updated_at" = CURRENT_TIMESTAMP
WHERE "id" = '33333333-3333-4333-8333-333333333307' AND "code" IS NULL;

-- 3. Серии счётчиков, атрибуты, реестры, формулы привязки и проверка маршрута «Договор».
DO $$
DECLARE
  sys_actor UUID := '00000000-0000-4000-8000-000000000000'::uuid;
  kit_kind_id UUID := '33333333-3333-4333-8333-333333333307'::uuid;
  contract_type_id UUID := '11111111-1111-4111-8111-111111111111'::uuid;
  contract_wf_id UUID := '51000000-0000-4000-8000-000000000001'::uuid;
  reg_change_book_id UUID := '55700000-0000-4000-8200-000000000001'::uuid;
  reg_waybills_id UUID := '55700000-0000-4000-8200-000000000002'::uuid;
  ind_in_work_id TEXT := '55700000-0000-4000-8300-000000000002';
  ind_issued_id TEXT := '55700000-0000-4000-8300-000000000003';

  dict_reason_id UUID;
  normocontrol_role_id UUID;
  normo_roles_json JSONB;

  rec RECORD;
  free_name TEXT;
  suffix INT;

  n_inv_no INT;
  n_work INT;
  n_izm INT;
  n_reason INT;
  n_basis_text INT;
  n_ext_obj INT;
  n_manual_reason INT;
  n_manual_basis INT;

  has_work_cond JSONB;
  f_book_kit JSONB;
  f_book_rev JSONB;
  f_book_reason JSONB;
  f_book_basis JSONB;
  deliver_validator JSONB;
BEGIN
  SELECT "id" INTO dict_reason_id FROM "dictionaries" WHERE "code" = 'change-reason' LIMIT 1;
  SELECT "id" INTO normocontrol_role_id FROM "roles" WHERE "code" = 'normocontrol' LIMIT 1;
  normo_roles_json := CASE
    WHEN normocontrol_role_id IS NOT NULL THEN jsonb_build_array(normocontrol_role_id::text)
    ELSE '[]'::jsonb
  END;

  -- 3.1. Базовые серии счётчиков (не зависят от номера другого атрибута).
  INSERT INTO "number_series" (
    "id", "code", "prefix", "reset", "name", "containers", "period", "template", "start_value", "step",
    "created_at", "updated_at"
  ) VALUES
    (
      '55700000-0000-4000-8100-000000000002',
      'kit-revision',
      '',
      'year',
      'Изм. комплекта',
      jsonb_build_array(jsonb_build_object('kind', 'folder', 'nodeKindId', kit_kind_id::text)),
      'none',
      jsonb_build_array(jsonb_build_object('kind', 'counter')),
      1,
      1,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    ),
    (
      '55700000-0000-4000-8100-000000000008',
      'change-book-number',
      '',
      'year',
      'Номер изменения (книга)',
      '[]'::jsonb,
      'year',
      jsonb_build_array(
        jsonb_build_object('kind', 'counter', 'minLength', 2),
        jsonb_build_object('kind', 'literal', 'text', '-'),
        jsonb_build_object('kind', 'year', 'digits', 2)
      ),
      1,
      1,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
  ON CONFLICT ("code") DO NOTHING;

  -- 3.2. Атрибуты (кроме счётчика накладной, которому нужен `number` атрибута «Инв. №»).
  FOR rec IN
    SELECT * FROM (VALUES
      ('55700000-0000-4000-8000-000000000001'::uuid, 'link',         'Файл',               '{}'::jsonb,                                                              NULL::uuid,                                         201),
      ('55700000-0000-4000-8000-000000000002'::uuid, 'counter',      'Изм.',               '{}'::jsonb,                                                              '55700000-0000-4000-8100-000000000002'::uuid,       202),
      ('55700000-0000-4000-8000-000000000003'::uuid, 'enum',         'Код причины',        jsonb_build_object('dictionaryId', dict_reason_id::text),                 NULL::uuid,                                         203),
      ('55700000-0000-4000-8000-000000000004'::uuid, 'letter',       'Основание (письмо)', '{}'::jsonb,                                                              NULL::uuid,                                         204),
      ('55700000-0000-4000-8000-000000000005'::uuid, 'text',         'Основание (текст)',  '{}'::jsonb,                                                              NULL::uuid,                                         205),
      ('55700000-0000-4000-8000-000000000006'::uuid, 'text',         'Листы',              '{}'::jsonb,                                                              NULL::uuid,                                         206),
      ('55700000-0000-4000-8000-000000000007'::uuid, 'registry_row', 'Строка книги',       jsonb_build_object('registryId', reg_change_book_id::text),               NULL::uuid,                                         207),
      ('55700000-0000-4000-8000-000000000008'::uuid, 'counter',      'Номер изменения',    '{}'::jsonb,                                                              '55700000-0000-4000-8100-000000000008'::uuid,       208),
      ('55700000-0000-4000-8000-000000000009'::uuid, 'text',         'Номер в книге',      '{}'::jsonb,                                                              NULL::uuid,                                         209),
      ('55700000-0000-4000-8000-000000000010'::uuid, 'task',         'Работа',             '{}'::jsonb,                                                              NULL::uuid,                                         210),
      ('55700000-0000-4000-8000-000000000011'::uuid, 'user',         'Кто взял',           '{}'::jsonb,                                                              NULL::uuid,                                         211),
      ('55700000-0000-4000-8000-000000000012'::uuid, 'date',         'Дата выдачи',        '{}'::jsonb,                                                              NULL::uuid,                                         212),
      ('55700000-0000-4000-8000-000000000013'::uuid, 'text',         'Объект (вне Nodus)', '{}'::jsonb,                                                              NULL::uuid,                                         213),
      ('55700000-0000-4000-8000-000000000014'::uuid, 'enum',         'Причина (ручная)',   jsonb_build_object('dictionaryId', dict_reason_id::text),                 NULL::uuid,                                         214),
      ('55700000-0000-4000-8000-000000000015'::uuid, 'text',         'Основание (ручное)', '{}'::jsonb,                                                              NULL::uuid,                                         215),
      ('55700000-0000-4000-8000-000000000016'::uuid, 'text',         'Объект / комплект',  '{}'::jsonb,                                                              NULL::uuid,                                         216),
      ('55700000-0000-4000-8000-000000000017'::uuid, 'text',         'Выпуск',             '{}'::jsonb,                                                              NULL::uuid,                                         217),
      ('55700000-0000-4000-8000-000000000018'::uuid, 'text',         'Основание',          '{}'::jsonb,                                                              NULL::uuid,                                         218),
      ('55700000-0000-4000-8000-000000000019'::uuid, 'text',         'Инв. №',             '{}'::jsonb,                                                              NULL::uuid,                                         219),
      ('55700000-0000-4000-8000-000000000021'::uuid, 'node',         'Комплект',           '{}'::jsonb,                                                              NULL::uuid,                                         221),
      ('55700000-0000-4000-8000-000000000022'::uuid, 'text',         'Номер изм.',         '{}'::jsonb,                                                              NULL::uuid,                                         222),
      ('55700000-0000-4000-8000-000000000023'::uuid, 'number',       'Экземпляры',         '{"precision":0}'::jsonb,                                                 NULL::uuid,                                         223),
      ('55700000-0000-4000-8000-000000000024'::uuid, 'text',         'Получатель',         '{}'::jsonb,                                                              NULL::uuid,                                         224),
      ('55700000-0000-4000-8000-000000000025'::uuid, 'date',         'Дата передачи',      '{}'::jsonb,                                                              NULL::uuid,                                         225)
    ) AS t(f_id, f_type, f_name, f_settings, f_series_id, f_sort)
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
        rec.f_settings, NULL, false, false, false, rec.f_sort,
        NULL, rec.f_series_id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
      ON CONFLICT ("id") DO NOTHING;
    END IF;
  END LOOP;

  -- 3.3. Серия и атрибут счётчика «Номер накладной» (`{Проект · Инв. №}-{N}`).
  SELECT "number" INTO n_inv_no FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000019';

  INSERT INTO "number_series" (
    "id", "code", "prefix", "reset", "name", "containers", "period", "template", "start_value", "step",
    "created_at", "updated_at"
  ) VALUES (
    '55700000-0000-4000-8100-000000000020',
    'waybill-number',
    '',
    'year',
    'Номер накладной',
    jsonb_build_array(jsonb_build_object('kind', 'project')),
    'none',
    jsonb_build_array(
      jsonb_build_object('kind', 'field', 'fieldNumber', n_inv_no, 'source', 'project'),
      jsonb_build_object('kind', 'literal', 'text', '-'),
      jsonb_build_object('kind', 'counter')
    ),
    1,
    1,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  )
  ON CONFLICT ("code") DO NOTHING;

  IF NOT EXISTS (SELECT 1 FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000020') THEN
    free_name := 'Номер накладной';
    suffix := 1;
    WHILE EXISTS (SELECT 1 FROM "field_definitions" WHERE lower(btrim("name")) = lower(free_name)) LOOP
      suffix := suffix + 1;
      free_name := 'Номер накладной ' || suffix::text;
    END LOOP;
    INSERT INTO "field_definitions" (
      "id", "number", "type", "name", "hint", "settings", "default_value",
      "report_indexed", "is_company", "employee_card", "sort_order",
      "created_by_id", "number_series_id", "created_at", "updated_at"
    ) VALUES (
      '55700000-0000-4000-8000-000000000020', nextval('field_definitions_number_seq'), 'counter',
      free_name, NULL, '{}'::jsonb, NULL, false, false, false, 220,
      NULL, '55700000-0000-4000-8100-000000000020'::uuid, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  -- 3.4. Реестр «Книга изменений» (`code = 'change-book'`, `append_only = true`).
  IF NOT EXISTS (SELECT 1 FROM "registries" WHERE "code" = 'change-book' OR "id" = reg_change_book_id) THEN
    INSERT INTO "registries" (
      "id", "code", "name", "description", "icon", "color",
      "access_json", "form_json", "title_field_id",
      "append_only", "catalog_revision", "created_by", "created_at", "updated_at"
    ) VALUES (
      reg_change_book_id,
      'change-book',
      'Книга изменений',
      'Сквозная регистрация номеров изменений (NN-ГГ) по компании. Удаление запрещено; аннулирует нормоконтроль с причиной.',
      'book-open',
      'amber',
      jsonb_build_object(
        'view',   jsonb_build_object('mode', 'all', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'create', jsonb_build_object('mode', 'all', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'edit',   jsonb_build_object('mode', 'restricted', 'roleIds', normo_roles_json, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'delete', jsonb_build_object('mode', 'restricted', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'annul',  jsonb_build_object('mode', 'restricted', 'roleIds', normo_roles_json, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb)
      ),
      jsonb_build_object(
        'fields', jsonb_build_array(
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000013', 'state', 'optional'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000014', 'state', 'optional'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000015', 'state', 'optional'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000012', 'state', 'optional'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000011', 'state', 'optional')
        )
      ),
      '55700000-0000-4000-8000-000000000008'::uuid,
      true,
      1,
      sys_actor,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    );
  END IF;

  -- Формульные и обычные колонки реестра «Книга изменений» (динамические `number` атрибутов).
  SELECT "number" INTO n_work          FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000010';
  SELECT "number" INTO n_izm           FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000002';
  SELECT "number" INTO n_reason        FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000003';
  SELECT "number" INTO n_basis_text    FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000005';
  SELECT "number" INTO n_ext_obj       FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000013';
  SELECT "number" INTO n_manual_reason FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000014';
  SELECT "number" INTO n_manual_basis  FROM "field_definitions" WHERE "id" = '55700000-0000-4000-8000-000000000015';

  -- Ленивый гард заполненности ссылки «Работа»: `len(concat(self.Работа, "")) > 0`.
  has_work_cond := jsonb_build_object(
    'kind', 'op', 'op', 'gt',
    'args', jsonb_build_array(
      jsonb_build_object(
        'kind', 'call', 'fn', 'len',
        'args', jsonb_build_array(
          jsonb_build_object(
            'kind', 'op', 'op', 'concat',
            'args', jsonb_build_array(
              jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'self'), 'number', n_work, 'name', 'Работа'),
              jsonb_build_object('kind', 'literal', 'value', '')
            )
          )
        )
      ),
      jsonb_build_object('kind', 'literal', 'value', 0)
    )
  );

  f_book_kit := jsonb_build_object(
    'kind', 'call', 'fn', 'if',
    'args', jsonb_build_array(
      has_work_cond,
      jsonb_build_object('kind', 'system', 'source', jsonb_build_object('kind', 'folder_nearest', 'kindId', kit_kind_id::text), 'entity', 'node', 'key', 'name', 'name', 'Комплект'),
      jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'self'), 'number', n_ext_obj, 'name', 'Объект (вне Nodus)')
    )
  );

  f_book_rev := jsonb_build_object(
    'kind', 'call', 'fn', 'if',
    'args', jsonb_build_array(
      has_work_cond,
      jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'ref_field', 'field', n_work), 'number', n_izm, 'name', 'Изм.'),
      jsonb_build_object('kind', 'literal', 'value', '')
    )
  );

  f_book_reason := jsonb_build_object(
    'kind', 'call', 'fn', 'if',
    'args', jsonb_build_array(
      has_work_cond,
      jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'ref_field', 'field', n_work), 'number', n_reason, 'name', 'Код причины'),
      jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'self'), 'number', n_manual_reason, 'name', 'Причина (ручная)')
    )
  );

  f_book_basis := jsonb_build_object(
    'kind', 'call', 'fn', 'if',
    'args', jsonb_build_array(
      has_work_cond,
      jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'ref_field', 'field', n_work), 'number', n_basis_text, 'name', 'Основание (текст)'),
      jsonb_build_object('kind', 'field', 'source', jsonb_build_object('kind', 'self'), 'number', n_manual_basis, 'name', 'Основание (ручное)')
    )
  );

  INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "default_formula", "number_on_create", "created_at")
  SELECT gen_random_uuid(), v.def_id, 'registry_kind', reg_change_book_id, v.formula, v.on_create, CURRENT_TIMESTAMP
  FROM (VALUES
    ('55700000-0000-4000-8000-000000000008'::uuid, NULL::jsonb,   true),
    ('55700000-0000-4000-8000-000000000016'::uuid, f_book_kit,    false),
    ('55700000-0000-4000-8000-000000000017'::uuid, f_book_rev,    false),
    ('55700000-0000-4000-8000-000000000003'::uuid, f_book_reason, false),
    ('55700000-0000-4000-8000-000000000018'::uuid, f_book_basis,  false),
    ('55700000-0000-4000-8000-000000000010'::uuid, NULL::jsonb,   false),
    ('55700000-0000-4000-8000-000000000011'::uuid, NULL::jsonb,   false),
    ('55700000-0000-4000-8000-000000000012'::uuid, NULL::jsonb,   false),
    ('55700000-0000-4000-8000-000000000013'::uuid, NULL::jsonb,   false),
    ('55700000-0000-4000-8000-000000000014'::uuid, NULL::jsonb,   false),
    ('55700000-0000-4000-8000-000000000015'::uuid, NULL::jsonb,   false)
  ) AS v(def_id, formula, on_create)
  WHERE EXISTS (SELECT 1 FROM "registries" WHERE "id" = reg_change_book_id)
  ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;

  -- 3.5. Реестр «Накладные» (`code = 'waybills'`).
  IF NOT EXISTS (SELECT 1 FROM "registries" WHERE "code" = 'waybills' OR "id" = reg_waybills_id) THEN
    INSERT INTO "registries" (
      "id", "code", "name", "description", "icon", "color",
      "access_json", "form_json", "title_field_id",
      "append_only", "catalog_revision", "created_by", "created_at", "updated_at"
    ) VALUES (
      reg_waybills_id,
      'waybills',
      'Накладные',
      'Учёт передачи выпущенных комплектов и изменений заказчику с нумерацией по объекту.',
      'file-check',
      'emerald',
      jsonb_build_object(
        'view',   jsonb_build_object('mode', 'all', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'create', jsonb_build_object('mode', 'all', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'edit',   jsonb_build_object('mode', 'all', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'delete', jsonb_build_object('mode', 'restricted', 'roleIds', '[]'::jsonb, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb),
        'annul',  jsonb_build_object('mode', 'restricted', 'roleIds', normo_roles_json, 'departmentIds', '[]'::jsonb, 'userIds', '[]'::jsonb)
      ),
      jsonb_build_object(
        'fields', jsonb_build_array(
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000021', 'state', 'optional'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000022', 'state', 'optional'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000023', 'state', 'required'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000024', 'state', 'required'),
          jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000025', 'state', 'required')
        )
      ),
      '55700000-0000-4000-8000-000000000020'::uuid,
      false,
      1,
      sys_actor,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    );
  END IF;

  INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "number_on_create", "created_at")
  SELECT gen_random_uuid(), v.def_id, 'registry_kind', reg_waybills_id, v.on_create, CURRENT_TIMESTAMP
  FROM (VALUES
    ('55700000-0000-4000-8000-000000000020'::uuid, true),
    ('55700000-0000-4000-8000-000000000021'::uuid, false),
    ('55700000-0000-4000-8000-000000000022'::uuid, false),
    ('55700000-0000-4000-8000-000000000023'::uuid, false),
    ('55700000-0000-4000-8000-000000000024'::uuid, false),
    ('55700000-0000-4000-8000-000000000025'::uuid, false)
  ) AS v(def_id, on_create)
  WHERE EXISTS (SELECT 1 FROM "registries" WHERE "id" = reg_waybills_id)
  ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;

  -- 3.6. Привязка атрибута «Инв. №» к типу проекта «Договор».
  IF EXISTS (SELECT 1 FROM "project_types" WHERE "id" = contract_type_id) THEN
    INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "created_at")
    VALUES (gen_random_uuid(), '55700000-0000-4000-8000-000000000019'::uuid, 'project_type', contract_type_id, CURRENT_TIMESTAMP)
    ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;

    UPDATE "project_types"
    SET "form" = jsonb_set(
      "form",
      '{fields}',
      COALESCE("form"->'fields', '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object('fieldId', '55700000-0000-4000-8000-000000000019', 'state', 'optional')
      )
    ),
    "updated_at" = CURRENT_TIMESTAMP
    WHERE "id" = contract_type_id
      AND "customized_at" IS NULL
      AND "form" IS NOT NULL
      AND NOT ("form"->'fields' @> '[{"fieldId":"55700000-0000-4000-8000-000000000019"}]'::jsonb);
  END IF;

  -- 3.7. Проверка «Все комплекты выданы» на кнопках «Сдать заказчику» маршрута «Договор» (только если маршрут не правили руками).
  -- По канону (`unified-model.md`): «комплект выдан» = есть действующий выпуск И ничего не в работе.
  deliver_validator := jsonb_build_object(
    'kind', 'records',
    'title', 'Все комплекты выданы',
    'query', jsonb_build_object(
      'subject', jsonb_build_object('kind', 'project_folders', 'folderTypeId', kit_kind_id::text),
      'where', jsonb_build_array(
        jsonb_build_object('kind', 'field', 'field', 'ind.' || ind_issued_id, 'op', 'filled'),
        jsonb_build_object('kind', 'field', 'field', 'ind.' || ind_in_work_id, 'op', 'not_filled')
      ),
      'quantifier', 'all'
    ),
    'override', jsonb_build_object('mode', 'default', 'extraUserIds', '[]'::jsonb)
  );

  UPDATE "workflow_transitions" wt
  SET "rules" = jsonb_set(
    wt."rules",
    '{validators}',
    jsonb_build_array(deliver_validator)
  ),
  "updated_at" = CURRENT_TIMESTAMP
  FROM "workflows" w
  WHERE wt."workflow_id" = w."id"
    AND w."id" = contract_wf_id
    AND w."customized_at" IS NULL
    AND wt."code" IN ('deliver_direct', 'deliver_after_expertise')
    AND jsonb_array_length(COALESCE(wt."rules"->'validators', '[]'::jsonb)) = 0;
END $$;
