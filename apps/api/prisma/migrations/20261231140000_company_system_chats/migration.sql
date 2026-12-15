-- Системные общекорпоративные чаты (#1590): «Общий чат» (company_general)
-- и канал «Новости компании» (company_news) с автосоставом всех активных сотрудников.

ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "system_key" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "conversations_system_key_unique"
  ON "conversations" ("system_key")
  WHERE "system_key" IS NOT NULL;

DO $$
DECLARE
  v_admin_id UUID;
  v_creator_id UUID;
  v_news_id UUID;
  v_general_id UUID;
  v_has_news_owner BOOLEAN;
  v_has_general_owner BOOLEAN;
BEGIN
  -- Роль owner даём ТОЛЬКО действующему администратору портала (рядовой первый по алфавиту
  -- сотрудник никогда не должен получать права владельца/публикации в «Новостях компании»).
  SELECT u."id" INTO v_admin_id
  FROM "users" u
  INNER JOIN "user_roles" ur ON ur."user_id" = u."id"
  INNER JOIN "roles" r ON r."id" = ur."role_id" AND r."code" = 'admin'
  WHERE u."status" = 'active'
  ORDER BY u."created_at" ASC, u."id" ASC
  LIMIT 1;

  SELECT COALESCE(
    v_admin_id,
    (SELECT "id" FROM "users" WHERE "status" = 'active' ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
  ) INTO v_creator_id;

  IF v_creator_id IS NULL THEN
    RETURN;
  END IF;

  -- 1. Канал «Новости компании» (company_news): подхватываем существующий на проде без создания дубля.
  SELECT "id" INTO v_news_id
  FROM "conversations"
  WHERE "system_key" = 'company_news'
  LIMIT 1;

  IF v_news_id IS NULL THEN
    SELECT "id" INTO v_news_id
    FROM "conversations"
    WHERE "type" = 'project_channel'
      AND "project_id" IS NULL
      AND "system_key" IS NULL
      AND "visibility" = 'open'
      AND lower(trim(COALESCE("title", ''))) = 'новости компании'
    ORDER BY "created_at" ASC, "id" ASC
    LIMIT 1;

    IF v_news_id IS NOT NULL THEN
      UPDATE "conversations"
      SET "system_key" = 'company_news',
          "visibility" = 'open',
          "permissions" = '{"changeInfo":"admin","addMembers":"admin","removeMembers":"admin","post":"admin","manageSettings":"owner"}'::jsonb,
          "updated_at" = now()
      WHERE "id" = v_news_id;
    ELSE
      v_news_id := gen_random_uuid();
      INSERT INTO "conversations" (
        "id", "type", "system_key", "title", "description", "visibility",
        "permissions", "created_by", "created_at", "updated_at"
      ) VALUES (
        v_news_id,
        'project_channel',
        'company_news',
        'Новости компании',
        'Официальные новости и объявления; обсуждение — в тредах постов.',
        'open',
        '{"changeInfo":"admin","addMembers":"admin","removeMembers":"admin","post":"admin","manageSettings":"owner"}'::jsonb,
        v_creator_id,
        now(),
        now()
      );
    END IF;
  END IF;

  -- 2. Общий корпоративный чат компании (company_general).
  SELECT "id" INTO v_general_id
  FROM "conversations"
  WHERE "system_key" = 'company_general'
  LIMIT 1;

  IF v_general_id IS NULL THEN
    v_general_id := gen_random_uuid();
    INSERT INTO "conversations" (
      "id", "type", "system_key", "title", "description", "visibility",
      "permissions", "created_by", "created_at", "updated_at"
    ) VALUES (
      v_general_id,
      'group',
      'company_general',
      'Общий чат',
      'Общий рабочий чат сотрудников компании.',
      'open',
      '{"changeInfo":"admin","addMembers":"admin","removeMembers":"admin","post":"member","manageSettings":"owner"}'::jsonb,
      v_creator_id,
      now(),
      now()
    );
  END IF;

  -- 3. Удаляем деактивированных участников из обоих системных чатов (на случай существующего канала на проде).
  DELETE FROM "conversation_members" cm
  USING "users" u
  WHERE cm."conversation_id" IN (v_news_id, v_general_id)
    AND cm."user_id" = u."id"
    AND u."status" <> 'active';

  -- 4. Зачисляем всех действующих сотрудников на «голову» истории (без ложных непрочитанных
  -- и без приветственных системных сообщений); owner — только администратору портала.
  SELECT EXISTS (
    SELECT 1 FROM "conversation_members" WHERE "conversation_id" = v_news_id AND "role" = 'owner'
  ) INTO v_has_news_owner;

  INSERT INTO "conversation_members" (
    "conversation_id",
    "user_id",
    "role",
    "last_read_seq",
    "last_feed_read_seq",
    "last_read_at",
    "last_feed_read_at",
    "joined_at",
    "updated_at"
  )
  SELECT
    c."id",
    u."id",
    CASE WHEN NOT v_has_news_owner AND v_admin_id IS NOT NULL AND u."id" = v_admin_id THEN 'owner' ELSE 'member' END,
    c."last_seq",
    c."last_seq",
    now(),
    now(),
    now(),
    now()
  FROM "conversations" c
  CROSS JOIN "users" u
  WHERE c."id" = v_news_id
    AND u."status" = 'active'
  ON CONFLICT ("conversation_id", "user_id") DO NOTHING;

  SELECT EXISTS (
    SELECT 1 FROM "conversation_members" WHERE "conversation_id" = v_general_id AND "role" = 'owner'
  ) INTO v_has_general_owner;

  INSERT INTO "conversation_members" (
    "conversation_id",
    "user_id",
    "role",
    "last_read_seq",
    "last_feed_read_seq",
    "last_read_at",
    "last_feed_read_at",
    "joined_at",
    "updated_at"
  )
  SELECT
    c."id",
    u."id",
    CASE WHEN NOT v_has_general_owner AND v_admin_id IS NOT NULL AND u."id" = v_admin_id THEN 'owner' ELSE 'member' END,
    c."last_seq",
    c."last_seq",
    now(),
    now(),
    now(),
    now()
  FROM "conversations" c
  CROSS JOIN "users" u
  WHERE c."id" = v_general_id
    AND u."status" = 'active'
  ON CONFLICT ("conversation_id", "user_id") DO NOTHING;
END $$;
