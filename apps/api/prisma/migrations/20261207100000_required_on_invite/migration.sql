-- #815: флаг «Обязательный при приглашении» у определения атрибута.
-- Действует только у атрибута с местом «Карточка сотрудника» (employee_card);
-- CHECK не даёт сохранить обязательность без карточки. Существующие строки
-- получают false — поведение не меняется, backfill не нужен.

ALTER TABLE "field_definitions"
  ADD COLUMN "required_on_invite" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "field_definitions"
  ADD CONSTRAINT "field_definitions_required_on_invite_employee_check"
  CHECK (NOT "required_on_invite" OR "employee_card");
