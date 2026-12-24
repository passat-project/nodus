import { z } from 'zod';

import { biBuilderQuerySchema } from './dashboard-builder.schemas.js';

/**
 * Дополнительные схемы и поля виджетов (медиа, сводная матрица, мини-таблица)
 * для декомпозиции `dashboard-widgets.schemas.ts` по I5.
 */

/** Период конкретного виджета: наследовать глобальный или переопределить. */
export const widgetPeriodSchema = z.enum([
  'inherit',
  'today',
  'yesterday',
  'this_week',
  'prev_week',
  '7d',
  '30d',
  'this_month',
  'prev_month',
  '90d',
  'this_year',
  'prev_year',
  '365d',
  'all',
]);
export type WidgetPeriod = z.infer<typeof widgetPeriodSchema>;

/** Цветовой слот из colorblind-safe палитры `--chart-1..6`. */
export const chartToneSchema = z.enum([
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
]);
export type ChartTone = z.infer<typeof chartToneSchema>;

/** Безопасный URL для ссылок, баннеров и внешних картинок (anti-XSS). */
export const safeLinkUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) => {
      // eslint-disable-next-line no-control-regex -- защита от управляющих символов в URL
      if (/[\u0000-\u001f\u007f]/.test(value)) return false;
      if (value.startsWith('/')) {
        if (value.startsWith('//') || value.includes('\\')) return false;
        try {
          return new URL(value, 'https://portal.invalid').origin === 'https://portal.invalid';
        } catch {
          return false;
        }
      }
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Допустимы только внутренние пути (/...) или ссылки http(s)://' },
  );

/** Один элемент медиа-виджета (внешняя ссылка для адвент-календаря или файл из хранилища). */
export const mediaWidgetItemSchema = z.discriminatedUnion('source', [
  z.object({
    id: z.string().min(1).max(64),
    source: z.literal('url'),
    url: safeLinkUrlSchema,
    /** Добавлять ежедневный `_d=YYYY-MM-DD` (кейс адвент-календаря). */
    cacheBustDaily: z.boolean().default(false),
    caption: z.string().trim().max(200).optional(),
    linkTo: safeLinkUrlSchema.optional(),
  }),
  z.object({
    id: z.string().min(1).max(64),
    source: z.literal('file'),
    fileId: z.uuid(),
    caption: z.string().trim().max(200).optional(),
    linkTo: safeLinkUrlSchema.optional(),
  }),
]);
export type MediaWidgetItem = z.infer<typeof mediaWidgetItemSchema>;

/** Пороги-светофоры для KPI 2.0. */
export const kpiThresholdsSchema = z.object({
  good: z.number(),
  warn: z.number(),
  direction: z.enum(['higher_better', 'lower_better']).default('higher_better'),
});
export type KpiThresholds = z.infer<typeof kpiThresholdsSchema>;

/** Поля текстового виджета (`markdown`). */
export const markdownWidgetFields = {
  kind: z.literal('markdown'),
  body: z.string().trim().max(4000),
  variant: z.enum(['note', 'section_header']).default('note'),
};

/** Поля объявления / баннера (`banner`). */
export const bannerWidgetFields = {
  kind: z.literal('banner'),
  body: z.string().trim().max(1000),
  tone: chartToneSchema,
  actionLabel: z.string().trim().max(48).optional(),
  actionUrl: safeLinkUrlSchema.optional(),
};

/** Поля виджета сводной таблицы (`pivot`). */
export const pivotWidgetFields = {
  kind: z.literal('pivot'),
  builderQuery: biBuilderQuerySchema,
  period: widgetPeriodSchema,
  tone: chartToneSchema,
  showTotals: z.boolean().default(true),
  heatmapCells: z.boolean().default(true),
};

/** Поля табличного виджета (`table`). */
export const tableWidgetFields = {
  kind: z.literal('table'),
  builderQuery: biBuilderQuerySchema,
  period: widgetPeriodSchema,
  limit: z.number().int().min(5).max(50).default(10),
};

/** Поля медиа-виджета (`media`). */
export const mediaWidgetFields = {
  kind: z.literal('media'),
  displayMode: z.enum(['single', 'carousel', 'grid']).default('single'),
  fit: z.enum(['cover', 'contain']).default('cover'),
  autoPlaySeconds: z.number().int().min(0).max(30).default(0),
  items: z.array(mediaWidgetItemSchema).max(24).default([]),
};
