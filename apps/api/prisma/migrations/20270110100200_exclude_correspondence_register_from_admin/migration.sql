-- Исключить право `correspondence.register` из системной роли «Администратор» (`admin`, #1757).
-- Очередь неразобранной входящей почты («Корреспонденция → Новые») и уведомления
-- `letter.arrived` принадлежат исключительно системной роли «Канцелярия» (`office`),
-- по аналогии с `absence.approve` (#1485).
-- Откат: INSERT INTO "role_permissions" ("role_id", "permission")
--   SELECT "id", 'correspondence.register' FROM "roles" WHERE "code" = 'admin'
--   ON CONFLICT ("role_id", "permission") DO NOTHING;

DELETE FROM "role_permissions" rp
USING "roles" r
WHERE rp."role_id" = r."id"
  AND r."code" = 'admin'
  AND rp."permission" = 'correspondence.register';
