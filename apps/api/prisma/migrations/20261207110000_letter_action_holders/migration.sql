-- Держатели «требует моего действия» у письма (#463, ADR-0026 п.2):
-- проекция движка «Процессы» — от кого сейчас ждут кнопку. Пересчитывается
-- идемпотентно (набор заменяется целиком) по событиям письма и публикации
-- маршрута; журнал и счётчик «требует моего действия» (#465) читают её же.
-- Expand-only: новая таблица, существующие данные не трогаются.

CREATE TABLE "letter_action_holders" (
    "letter_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "letter_action_holders_pkey" PRIMARY KEY ("letter_id", "user_id")
);

-- Счётчик и выборка «мои письма, ждущие кнопку» — по сотруднику.
CREATE INDEX "letter_action_holders_user_id_letter_id_idx"
    ON "letter_action_holders"("user_id", "letter_id");

-- Сотрудник — plain UUID без FK (I3, как у участников письма): строка
-- держателя живёт ровно до пересчёта, уволенный уходит следующим набором.
ALTER TABLE "letter_action_holders"
    ADD CONSTRAINT "letter_action_holders_letter_id_fkey"
    FOREIGN KEY ("letter_id") REFERENCES "letters"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
