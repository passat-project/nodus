import { z } from 'zod';

/**
 * Типы клиентских метрик реального пользовательского опыта (self-hosted RUM, #1432):
 * - `INP` — Interaction to Next Paint (отклик на клик/ввод, порог > 200 мс);
 * - `LCP` — Largest Contentful Paint (скорость появления главного контента, порог > 2500 мс);
 * - `CLS` — Cumulative Layout Shift (сдвиг макета, 0..10);
 * - `LOAF` — Long Animation Frame (длинный кадр анимации > 150 мс).
 */
export const rumMetricNameSchema = z.enum(['INP', 'LCP', 'CLS', 'LOAF']);

/** Оценка метрики по шкале Core Web Vitals. */
export const rumRatingSchema = z.enum(['good', 'needs-improvement', 'poor']);

/**
 * Одна запись клиентской метрики производительности.
 * Поля `route` и `target` строго ограничены по длине и формату, чтобы исключить
 * попадание PII, UUID, query-строк и пользовательского текста в серверные логи.
 */
export const rumMetricSchema = z.object({
  name: rumMetricNameSchema,
  value: z.number().finite().min(0).max(60_000),
  rating: rumRatingSchema,
  route: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^\/[a-zA-Z0-9/_:-]*$/, 'Маршрут RUM должен быть нормализованным путём без query'),
  target: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_.:#-]+$/, 'Идентификатор элемента RUM содержит недопустимые символы')
    .optional(),
});

/** Пакет клиентских метрик RUM для отправки на сервер (1..20 записей за батч). */
export const rumBatchSchema = z.object({
  metrics: z.array(rumMetricSchema).min(1).max(20),
});

export type RumMetricName = z.infer<typeof rumMetricNameSchema>;
export type RumRating = z.infer<typeof rumRatingSchema>;
export type RumMetric = z.infer<typeof rumMetricSchema>;
export type RumBatch = z.infer<typeof rumBatchSchema>;
