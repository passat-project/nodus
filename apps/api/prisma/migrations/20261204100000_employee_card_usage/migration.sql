-- #814: «Атрибут сотрудника» стал местом использования «Карточка сотрудника»
-- внутри bindings, а не отдельным видом атрибута. Колонка переименовывается:
-- существующие is_employee=true автоматически становятся employee_card=true,
-- значения users.custom_fields не трогаются.
--
-- Старую миграцию 20261204090000_employee_custom_fields не правим — она уже
-- применена в dev/test. CHECK «не одновременно company и employee» Postgres
-- обновляет сам при переименовании колонки (выражение пересобирается).

ALTER TABLE "field_definitions" RENAME COLUMN "is_employee" TO "employee_card";
