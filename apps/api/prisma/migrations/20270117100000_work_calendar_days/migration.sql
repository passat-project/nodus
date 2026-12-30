-- Производственный календарь компании (#2061): праздничные дни, ежегодные праздники
-- (опорный год 2000, recurring = true) и переносы рабочих дней. Резервная колонка
-- shortened_minutes заложена под сокращённые предпраздничные дни (#2062).

CREATE TABLE "work_calendar_days" (
  "date" DATE NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "name" VARCHAR(120),
  "recurring" BOOLEAN NOT NULL DEFAULT false,
  "transfer_date" DATE,
  "shortened_minutes" INTEGER,
  "updated_by_id" UUID,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "work_calendar_days_pkey" PRIMARY KEY ("date"),
  CONSTRAINT "work_calendar_days_kind_check" CHECK ("kind" IN ('holiday', 'workday')),
  CONSTRAINT "work_calendar_days_shortened_minutes_check" CHECK (
    "shortened_minutes" IS NULL OR ("shortened_minutes" >= 1 AND "shortened_minutes" <= 480)
  )
);

CREATE INDEX "work_calendar_days_recurring_idx" ON "work_calendar_days" ("recurring");

-- Стартовый посев: 9 постоянных ежегодных праздников (опорный год 2000) +
-- плавающие даты и переносы 2025–2027 (идемпотентно ON CONFLICT DO NOTHING).
INSERT INTO "work_calendar_days" ("date", "kind", "name", "recurring", "transfer_date") VALUES
  ('2000-01-01', 'holiday', 'Новый год', true, NULL),
  ('2000-01-02', 'holiday', 'Новый год', true, NULL),
  ('2000-01-07', 'holiday', 'Рождество Христово (православное)', true, NULL),
  ('2000-03-08', 'holiday', 'День женщин', true, NULL),
  ('2000-05-01', 'holiday', 'Праздник труда', true, NULL),
  ('2000-05-09', 'holiday', 'День Победы', true, NULL),
  ('2000-07-03', 'holiday', 'День Независимости Республики Беларусь', true, NULL),
  ('2000-11-07', 'holiday', 'День Октябрьской революции', true, NULL),
  ('2000-12-25', 'holiday', 'Рождество Христово (католическое)', true, NULL),
  -- 2025: Радуница и переносы рабочих дней
  ('2025-04-29', 'holiday', 'Радуница', false, NULL),
  ('2025-01-06', 'holiday', 'Перенос рабочего дня', false, '2025-01-11'),
  ('2025-01-11', 'workday', 'Перенос рабочего дня', false, '2025-01-06'),
  ('2025-04-28', 'holiday', 'Перенос рабочего дня', false, '2025-04-26'),
  ('2025-04-26', 'workday', 'Перенос рабочего дня', false, '2025-04-28'),
  ('2025-07-04', 'holiday', 'Перенос рабочего дня', false, '2025-07-12'),
  ('2025-07-12', 'workday', 'Перенос рабочего дня', false, '2025-07-04'),
  ('2025-12-26', 'holiday', 'Перенос рабочего дня', false, '2025-12-20'),
  ('2025-12-20', 'workday', 'Перенос рабочего дня', false, '2025-12-26'),
  -- 2026: Радуница и перенос 20.04 <-> 25.04
  ('2026-04-21', 'holiday', 'Радуница', false, NULL),
  ('2026-04-20', 'holiday', 'Перенос рабочего дня', false, '2026-04-25'),
  ('2026-04-25', 'workday', 'Перенос рабочего дня', false, '2026-04-20'),
  -- 2027: Радуница
  ('2027-05-11', 'holiday', 'Радуница', false, NULL)
ON CONFLICT ("date") DO NOTHING;
