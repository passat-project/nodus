import { z } from 'zod';
import {
  notificationKindSchema,
  notificationPrioritySchema,
  tableViewPrefsSchema,
  uiPreferencesSchema,
  VIEW_FIELD_MAX_WIDTH,
  VIEW_FIELD_MIN_WIDTH,
  viewSortSchema,
} from '@nodus/contracts';

import { CHAT_WALLPAPER_IDS, isSafeCustomWallpaperUrl } from '../chat/chat-wallpapers.js';
import { PORTAL_BACKDROP_IDS } from './portal-themes.js';

/**
 * Zod-валидация persist-сторов при rehydrate (I7 «zod на границах», аудит
 * #45 — КРИТИЧНО: navOrder:"строка" ронял весь портал в белый экран через
 * TypeError в resolveOrder). Zustand persist сам переживает лишь БИТЫЙ JSON;
 * валидный JSON с неверной формой (ручная правка, устаревший формат после
 * релиза, обрыв записи) без валидации молча смержился бы в state. Каждый
 * persist-стор валидирует сохранённое envelope-схемой: невалидный узел
 * отбрасывается на дефолт через .catch (гранулярность — один скоуп/вид,
 * соседние настройки не страдают). Envelope — клиентские обёртки над DTO
 * contracts (не API-контракты, потому живут здесь, а не в packages).
 * version: 1 у сторов без migrate: при смене версии zustand отбрасывает
 * сохранённое сам — смена формы состояния = bump версии, миграция не нужна,
 * пока настройки допустимо сбрасывать (до пилота — допустимо).
 */

/** Скоупы персонализации навигации: сломанный скоуп → {} (слой «не задан»). */
export const uiPrefsEnvelopeSchema = z.object({
  personal: uiPreferencesSchema.catch({}),
  company: uiPreferencesSchema.catch({}),
});

/**
 * Клиентская схема чтения настроек колонки из localStorage (#1836):
 * устаревшие ширины (например, > 1600 px из версий с большим потолком) мягко
 * зажимаются в допустимый диапазон, а битый отдельный атрибут сбрасывается
 * точечно без потери остальных колонок вида.
 */
const persistedViewFieldPrefsSchema = z.object({
  visible: z.boolean().catch(true),
  width: z.preprocess(
    (v) =>
      typeof v === 'number' && Number.isFinite(v)
        ? Math.min(VIEW_FIELD_MAX_WIDTH, Math.max(VIEW_FIELD_MIN_WIDTH, Math.round(v)))
        : undefined,
    z.number().int().min(VIEW_FIELD_MIN_WIDTH).max(VIEW_FIELD_MAX_WIDTH).optional(),
  ),
  order: z.number().int().min(0).optional().catch(undefined),
  pinned: z.boolean().optional().catch(undefined),
});

/** Настройки представлений: сломанный вид → {} (дефолт реестра полей). */
export const viewsEnvelopeSchema = z.object({
  views: z
    .record(z.string(), z.record(z.string(), persistedViewFieldPrefsSchema).catch({}))
    .catch({}),
  sorts: z.record(z.string(), viewSortSchema).catch({}),
  tablePrefs: z.record(z.string(), tableViewPrefsSchema.catch({})).catch({}),
});

/** Каркас (тема + фон периметра + свёрнутость меню): сломанное поле → дефолт поля.
 *  Старый envelope без `menuCollapsed` или `backdrop` валиден и даёт дефолты
 *  (#722, #1566); легаси-поле `edgeOpen` молча отбрасывается. */
export const shellEnvelopeSchema = z.object({
  theme: z.enum(['dark', 'light']).catch('light'),
  backdrop: z.enum(PORTAL_BACKDROP_IDS).catch('default'),
  menuCollapsed: z.boolean().catch(false),
});

/** «Что нового» (#386): последний просмотренный выпуск по пользователю
 *  (userId → semver); сломанная карта → {} (покажем последний выпуск снова). */
export const whatsNewEnvelopeSchema = z.object({
  seen: z.record(z.string(), z.string()).catch({}),
});

/** Частота реакций (#1082): userId → эмодзи → очки с моментом обновления
 *  (затухание считается при чтении); сломанная карта пользователя → {}. */
export const reactionUsageEnvelopeSchema = z.object({
  byUser: z
    .record(
      z.string(),
      z
        .record(
          z.string(),
          z.object({ score: z.number().nonnegative(), at: z.number().int().nonnegative() }),
        )
        .catch({}),
    )
    .catch({}),
});

/** Настройки ленты чата (выравнивание, персональный фон и подавление карточек при записи экрана). */
export const chatPrefsEnvelopeSchema = z.object({
  align: z.enum(['one', 'both']).catch('one'),
  wallpaperId: z.enum(CHAT_WALLPAPER_IDS).catch('default'),
  customPhotoUrl: z
    .string()
    .refine(isSafeCustomWallpaperUrl, 'Ожидается безопасный растровый data:image/ URL')
    .nullable()
    .catch(null),
  /** Скрывать десктопные всплывающие карточки при демонстрации/записи экрана (по умолчанию true, #1844). */
  suppressPopupsOnScreenBusy: z.boolean().catch(true),
});

/** Настройки просмотрщика документов: цвет листа PDF в тёмной теме ('dark' по умолчанию). */
export const viewerPrefsEnvelopeSchema = z.object({
  pdfPaperInDark: z.enum(['dark', 'light']).catch('dark'),
});

/** Вкладки-фильтры ленты уведомлений (#189, #1511, #2021, #2072): кастомные вкладки,
 *  скрытые системные и пользовательский порядок. «Все» закреплена первой и не скрывается;
 *  сломанная вкладка или битый порядок отбрасываются на дефолт (.catch). */
export const notificationTabsEnvelopeSchema = z.object({
  custom: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1).max(40),
        kinds: z.array(notificationKindSchema).catch([]),
        priorities: z.array(notificationPrioritySchema).catch([]),
      }),
    )
    .catch([]),
  hiddenSystem: z.array(z.enum(['tasks', 'task_chats', 'urgent', 'high', 'mentions'])).catch([]),
  order: z.array(z.string().min(1)).catch([]),
});

/** Черновики композера (#87): текст + сериализуемый контекст reply/edit.
 *  Вложения НЕ персистятся (канон research: файлы черновика не переживают
 *  reload ни у кого) — partialize стора их отсекает. Сломанный черновик
 *  беседы отбрасывается, соседние живут. */
const chatDraftSchema = z.object({
  text: z.string().catch(''),
  // Реестр упоминаний черновика (#228): display-текст + диапазоны чипов.
  mentions: z
    .array(
      z.object({
        start: z.number().int().nonnegative(),
        end: z.number().int().nonnegative(),
        id: z.string(),
        label: z.string(),
      }),
    )
    .catch([]),
  reply: z
    .object({
      messageId: z.string(),
      author: z.object({
        id: z.string(),
        displayName: z.string(),
        avatarUrl: z.string().nullable(),
      }),
      snippet: z.string(),
      quoteText: z.string().nullable(),
      // 'sticker' (#288): черновик ответа-на-стикер обязан переживать reload —
      // без значения enum разваливался весь reply-узел (.catch(null)).
      attachmentKind: z.enum(['image', 'video', 'voice', 'file', 'sticker']).nullable(),
      voiceDurationMs: z.number().int().min(0).nullable().optional(),
      // #288: мини-глиф оригинального стикера в цитате; битое значение →
      // null (глиф пропадает), а не весь черновик.
      stickerUrl: z.string().nullable().catch(null),
      stickerEmoji: z.string().nullable().catch(null),
      stickerMime: z.string().nullable().catch(null),
      inThread: z.string().nullable(),
    })
    .nullable()
    .catch(null),
  edit: z
    .object({
      messageId: z.string(),
      originalText: z.string(),
      originalIds: z.array(z.string()).catch([]),
    })
    .nullable()
    .catch(null),
  preEditText: z.string().nullable().catch(null),
});

export const chatDraftsEnvelopeSchema = z.object({
  drafts: z.record(z.string(), chatDraftSchema).catch({}),
});

/** Место чтения ленты (#1135): userId → scope ленты → «сообщение у верхнего
 *  края + смещение». Сломанная запись места → null (на чтении отфильтровывается
 *  и затирается), соседние ленты и пользователи живут. */
export const feedPositionSchema = z.object({
  messageId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  offset: z.number().finite(),
  at: z.number().int().nonnegative(),
});

export const feedPositionsEnvelopeSchema = z.object({
  byUser: z
    .record(z.string(), z.record(z.string(), feedPositionSchema.nullable().catch(null)).catch({}))
    .catch({}),
});

/**
 * Фабрика merge-функции zustand persist: сохранённое состояние пропускается
 * через envelope-схему; невалидное целиком (не объект) → текущий дефолт.
 * Передавать в опцию `merge` persist-мидлвары с ЯВНЫМ типом полного стора:
 * `merge: zodPersistMerge<MyState>(myEnvelopeSchema)` — persisted-часть
 * (partialized) мёржится поверх current, функции стора не затрагиваются.
 */
export function zodPersistMerge<S extends object>(schema: z.ZodType<unknown>) {
  return (persisted: unknown, current: S): S => {
    const parsed = schema.safeParse(persisted);
    return parsed.success ? { ...current, ...(parsed.data as Partial<S>) } : current;
  };
}
