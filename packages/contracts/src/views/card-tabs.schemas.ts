import { z } from 'zod';

/**
 * Контракты вкладок карточки из источников (#637, ADR-0037 п.10):
 * - закреплённые типом (`defaultTabs` у типа задачи, письма или проекта) —
 *   присутствуют в каждой записи типа и не закрываются;
 * - личные через «+» (`customTabs` в `personal.cardTabs`) — видны только
 *   владельцу настроек и свободно закрываются.
 *
 * Источники: реестр (#636) с рамкой места, сохранённый список (#435) с рамкой,
 * чат связанной задачи (по виду связи) и список связанных записей.
 */

/** Пределы вкладок-источников (страховка от раздувания JSONB и prefs). */
export const CARD_TAB_LIMITS = {
  pinned: 15,
  personal: 15,
  titleMax: 60,
} as const;

/** Виды карточек, поддерживающих вкладки из источников. */
export const cardTabHostKindSchema = z.enum(['task', 'letter', 'project']);
export type CardTabHostKind = z.infer<typeof cardTabHostKindSchema>;

/** Рамка места вкладки: текущая запись, папка или проект. */
export const cardTabScopeSchema = z.enum(['record', 'folder', 'project']);
export type CardTabScope = z.infer<typeof cardTabScopeSchema>;

/** Виды связей задач для источника «Чат связанной задачи». */
export const cardTabRelationKindSchema = z.enum(['relates', 'blocks', 'precedes', 'duplicates']);
export type CardTabRelationKind = z.infer<typeof cardTabRelationKindSchema>;

/** Описание источника вкладки карточки (#637). */
export const cardTabSourceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('registry'),
      registryId: z.uuid(),
      scope: cardTabScopeSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('saved_view'),
      viewId: z.uuid(),
      scope: z.enum(['folder', 'project']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('related_chat'),
      relationKind: cardTabRelationKindSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('related_records'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('report'),
      reportId: z.uuid(),
      scope: z.literal('project'),
    })
    .strict(),
]);
export type CardTabSource = z.infer<typeof cardTabSourceSchema>;

/** Одна вкладка-источник (закреплённая типом или личная «+»). */
export const pinnedCardTabSchema = z
  .object({
    id: z.string().min(1).max(60),
    title: z.string().trim().min(1).max(CARD_TAB_LIMITS.titleMax),
    source: cardTabSourceSchema,
  })
  .strict();
export type PinnedCardTab = z.infer<typeof pinnedCardTabSchema>;

/** Массив закреплённых/личных вкладок с проверкой уникальности `id`. */
export const pinnedCardTabsSchema = z
  .array(pinnedCardTabSchema)
  .max(CARD_TAB_LIMITS.pinned)
  .superRefine((tabs, ctx) => {
    const seen = new Set<string>();
    for (const [index, tab] of tabs.entries()) {
      if (seen.has(tab.id)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: `Вкладка ${tab.id} повторяется`,
        });
      }
      seen.add(tab.id);
    }
  });

/** Толерантное чтение списка закреплённых вкладок из JSONB (битые записи отбрасываются). */
export function parsePinnedCardTabs(raw: unknown): PinnedCardTab[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const valid: PinnedCardTab[] = [];
  for (const item of raw) {
    const parsed = pinnedCardTabSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    valid.push(parsed.data);
    if (valid.length >= CARD_TAB_LIMITS.pinned) break;
  }
  return valid;
}

/**
 * Проверяет совместимость источника вкладки с видом карточки:
 * - проект: реестр (`project`) и сохранённый список (`project`);
 * - письмо: реестр (`record` | `project`), сохранённый список (`project`), связанные записи;
 * - задача: реестр (`record` | `folder` | `project`), сохранённый список (`folder` | `project`),
 *   чат связанной задачи и связанные записи.
 */
export function isCardTabAllowedForHost(source: CardTabSource, hostKind: CardTabHostKind): boolean {
  if (hostKind === 'project') {
    return (
      (source.kind === 'registry' && source.scope === 'project') ||
      (source.kind === 'saved_view' && source.scope === 'project') ||
      (source.kind === 'report' && source.scope === 'project')
    );
  }
  if (source.kind === 'report') {
    return false;
  }
  if (hostKind === 'letter') {
    if (source.kind === 'registry') return source.scope === 'record' || source.scope === 'project';
    if (source.kind === 'saved_view') return source.scope === 'project';
    return source.kind === 'related_records';
  }
  return true;
}

/** Префиксы runtime-id вкладок-источников в полосе `CardTabAreas`. */
export const PINNED_TAB_PREFIX = 'pinned:';
export const PERSONAL_TAB_PREFIX = 'personal:';

/** Runtime-id закреплённой типом вкладки. */
export function pinnedTabId(id: string): string {
  return `${PINNED_TAB_PREFIX}${id}`;
}

/** Runtime-id личной вкладки, открытой через «+». */
export function personalTabId(id: string): string {
  return `${PERSONAL_TAB_PREFIX}${id}`;
}

/** Признак закреплённой типом вкладки (её нельзя закрыть или скрыть). */
export function isPinnedTabId(tabId: string): boolean {
  return tabId.startsWith(PINNED_TAB_PREFIX);
}

/** Признак личной вкладки-источника (закрывается крестиком). */
export function isPersonalTabId(tabId: string): boolean {
  return tabId.startsWith(PERSONAL_TAB_PREFIX);
}

/** Извлекает исходный `id` вкладки из `pinned:<id>` / `personal:<id>`. */
export function extractSourceTabId(tabId: string): string | null {
  if (tabId.startsWith(PINNED_TAB_PREFIX)) return tabId.slice(PINNED_TAB_PREFIX.length);
  if (tabId.startsWith(PERSONAL_TAB_PREFIX)) return tabId.slice(PERSONAL_TAB_PREFIX.length);
  return null;
}
