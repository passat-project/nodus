-- Резолюция и поручения по входящему письму (#463): реквизиты резолюции
-- живут в письме, роли участников — в letter_participants. Expand-only:
-- аддитивные колонки и ослабление ключа участников (новый ключ строже по
-- числу строк, но не запрещает ни одной существующей: у старой строки
-- ровно одна роль 'participant').

-- ===== Резолюция письма =====

ALTER TABLE "letters" ADD COLUMN "executor_id" UUID;
ALTER TABLE "letters" ADD COLUMN "resolver_id" UUID;
ALTER TABLE "letters" ADD COLUMN "resolution" TEXT;

-- Текст резолюции — реквизит карточки, а не заметка перехода: длина
-- ограничена, чтобы не превращаться в переписку (5000 знаков).
ALTER TABLE "letters"
    ADD CONSTRAINT "letters_resolution_length"
    CHECK ("resolution" IS NULL OR char_length("resolution") <= 5000);

CREATE INDEX "letters_executor_id_system_state_idx"
    ON "letters"("executor_id", "system_state");

CREATE INDEX "letters_resolver_id_system_state_idx"
    ON "letters"("resolver_id", "system_state");

-- ===== Роли участников письма =====

-- Один человек может быть в письме в нескольких ролях (участник обсуждения,
-- получатель ознакомления, участник поручения) — ключ включает роль.
ALTER TABLE "letter_participants" DROP CONSTRAINT "letter_participants_pkey";

ALTER TABLE "letter_participants"
    ADD CONSTRAINT "letter_participants_pkey" PRIMARY KEY ("letter_id", "user_id", "role");

ALTER TABLE "letter_participants"
    ADD CONSTRAINT "letter_participants_role_check"
    CHECK ("role" IN ('participant', 'observer', 'reader', 'task'));

CREATE INDEX "letter_participants_letter_id_role_idx"
    ON "letter_participants"("letter_id", "role");
