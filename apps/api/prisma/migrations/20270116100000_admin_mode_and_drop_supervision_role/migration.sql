-- Миграция #2018:
-- 1) Expand: добавляем `sessions.admin_elevated_until` для временного «Режима администратора» (60 мин).
-- 2) Безопасность надзора: права `project.view_secret` и `correspondence.view_confidential`
--    больше не выдаются ролям в БД (управляются строго через `.env` `ADMIN_SUPERVISION_EMAILS`
--    внутри активного режима администратора); системная роль `system-supervision` удаляется.
-- 3) Перед удалением `system-supervision` идемпотентно выдаём базовую роль `employee`
--    пользователям, у которых `system-supervision` была единственной ролью (и нет ролей отдела).

ALTER TABLE "sessions"
  ADD COLUMN IF NOT EXISTS "admin_elevated_until" TIMESTAMPTZ;

DELETE FROM "role_permissions"
WHERE "permission" IN ('project.view_secret', 'correspondence.view_confidential');

INSERT INTO "user_roles" ("user_id", "role_id")
SELECT ur."user_id", emp."id"
FROM "user_roles" ur
JOIN "roles" sup ON sup."id" = ur."role_id" AND sup."code" = 'system-supervision'
JOIN "roles" emp ON emp."code" = 'employee'
JOIN "users" u ON u."id" = ur."user_id"
WHERE NOT EXISTS (
  SELECT 1 FROM "user_roles" other
  WHERE other."user_id" = ur."user_id" AND other."role_id" <> sup."id"
)
AND NOT EXISTS (
  SELECT 1 FROM "department_roles" dr
  WHERE dr."department_id" = u."department_id" AND dr."role_id" <> sup."id"
)
ON CONFLICT ("user_id", "role_id") DO NOTHING;

DELETE FROM "roles"
WHERE "code" = 'system-supervision';

CREATE INDEX IF NOT EXISTS "list_exports_file_id_idx"
  ON "list_exports"("file_id");
