-- Добавление заголовка объекта-источника для 2-строчных карточек уведомлений (#1626)
ALTER TABLE "notifications" ADD COLUMN "subject_title" TEXT;
