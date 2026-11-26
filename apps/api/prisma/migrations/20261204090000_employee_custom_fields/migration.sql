-- #814: атрибуты модуля «Сотрудники». Значения кастомных атрибутов карточки
-- живут JSONB-колонкой users.custom_fields — тот же паттерн, что у задач,
-- писем, проектов и папок (ADR-0029): карточка читает один документ, фильтров
-- и сортировок по атрибутам нет, поэтому GIN не заводим.
--
-- Expand-only: старый код колонку игнорирует, откат — DROP COLUMN (значения
-- теряются, только до появления данных).

ALTER TABLE "users" ADD COLUMN "custom_fields" JSONB NOT NULL DEFAULT '{}';

-- Флаг определения «Атрибут сотрудника»: действует на всех сотрудников,
-- привязок не имеет; модуль в реестре — производный фильтр по флагу
-- (колонки «модуль» в БД нет).
ALTER TABLE "field_definitions" ADD COLUMN "is_employee" BOOLEAN NOT NULL DEFAULT false;

-- Атрибут сотрудника не может быть глобальной переменной и наоборот:
-- семантика значений разная (одно значение компании vs значения каждого
-- сотрудника), а UI-виды взаимоисключающие.
ALTER TABLE "field_definitions"
  ADD CONSTRAINT "field_definitions_employee_company_check"
  CHECK (NOT ("is_employee" AND "is_company"));
