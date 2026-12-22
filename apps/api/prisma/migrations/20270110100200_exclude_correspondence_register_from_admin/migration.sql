-- Исключить право `correspondence.register` из системной роли «Администратор» (`admin`, #1757).
-- Очередь неразобранной входящей почты («Корреспонденция → Новые») и уведомления
-- `letter.arrived` принадлежат исключительно системной роли «Канцелярия» (`office`),
-- по аналогии с `absence.approve` (#1485).
--
-- В той же транзакции (если право действительно было снято и у `admin` есть активные
-- участники) пишем событие `directory.role.access_changed` в outbox `events`:
-- штатные подписчики отзовут живые access-токены (`RoleAccessChangedHandler`), сбросят
-- кэш прав (`OrgRoleCacheInvalidatorHandler`), вычистят бывших `admin` без
-- `correspondence.register` из чатов незарегистрированных входящих писем (SEC-18,
-- `LetterRoleAccessChatHandler`) и удалят старые уведомления `letter.arrived`
-- по таким письмам (`LetterRoleAccessLostHandler`).
--
-- Откат: INSERT INTO "role_permissions" ("role_id", "permission")
--   SELECT "id", 'correspondence.register' FROM "roles" WHERE "code" = 'admin'
--   ON CONFLICT ("role_id", "permission") DO NOTHING;

WITH removed AS (
  DELETE FROM "role_permissions" rp
  USING "roles" r
  WHERE rp."role_id" = r."id"
    AND r."code" = 'admin'
    AND rp."permission" = 'correspondence.register'
  RETURNING r."id" AS role_id
),
affected_users AS (
  SELECT rem.role_id, array_agg(DISTINCT ur."user_id"::text) AS user_ids
  FROM removed rem
  JOIN "user_roles" ur ON ur."role_id" = rem.role_id
  JOIN "users" u ON u."id" = ur."user_id" AND u."status" = 'active'
  GROUP BY rem.role_id
)
INSERT INTO "events" ("id", "type", "actor_id", "aggregate_type", "aggregate_id", "payload", "created_at")
SELECT
  gen_random_uuid(),
  'directory.role.access_changed',
  NULL,
  'role',
  au.role_id,
  jsonb_build_object(
    'roleId', au.role_id::text,
    'reason', 'permissions',
    'userIds', to_jsonb(au.user_ids)
  ),
  CURRENT_TIMESTAMP
FROM affected_users au
WHERE array_length(au.user_ids, 1) > 0;
