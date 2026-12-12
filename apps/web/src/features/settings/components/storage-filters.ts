import {
  storageDeleteReasonSchema,
  storageFileCategorySchema,
  storageSourceSchema,
  ui,
} from '@nodus/contracts';

import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import type { StorageSectionId } from './storage-section-switcher.js';

const strings = ui.portalSettings.storage;
const MB = 1024 * 1024;
const PASS = () => true;

/** Встроенные пресеты панели фильтров для реестров файлов (`Все файлы` / `Личные чаты`). */
export const STORAGE_FILE_PRESETS: FilterPreset[] = [
  { id: 'heavy-50mb', name: strings.toolbar.size50Mb, state: { minBytes: String(50 * MB) } },
  { id: 'heavy-100mb', name: strings.toolbar.size100Mb, state: { minBytes: String(100 * MB) } },
  { id: 'video', name: strings.categories.video, state: { category: 'video' } },
  { id: 'archives', name: strings.categories.archive, state: { category: 'archive' } },
  { id: 'older-6m', name: strings.toolbar.age6Months, state: { olderDays: '180' } },
  { id: 'duplicates', name: strings.toolbar.duplicatesOnly, state: { duplicates: '1' } },
];

/** Встроенные пресеты панели фильтров 30-дневной корзины. */
export const STORAGE_TRASH_PRESETS: FilterPreset[] = [
  { id: 'trash-admin', name: strings.reasons.admin_cleanup, state: { reason: 'admin_cleanup' } },
  {
    id: 'trash-chat',
    name: strings.reasons.chat_message_deleted,
    state: { reason: 'chat_message_deleted' },
  },
];

/**
 * Поля выезжающей панели фильтров `ListToolbar` для активного раздела «Хранилище» (#1238):
 * фильтрация выполняется на сервере (query-параметры URL), здесь описываются только
 * контролы панели и подписи съёмных чипов в строке поиска.
 */
export function buildStorageFilterDefs(
  section: StorageSectionId,
  ownerFilter?: { id?: string; name?: string },
): FilterFieldDef<unknown>[] {
  if (section === 'trash') {
    return [
      {
        id: 'reason',
        label: strings.columns.deletedReason,
        type: 'select',
        options: storageDeleteReasonSchema.options.map((r) => ({
          value: r,
          label: strings.reasons[r],
        })),
        match: PASS,
      },
    ];
  }

  if (section !== 'files' && section !== 'direct') return [];

  const defs: FilterFieldDef<unknown>[] = [];
  if (section === 'files') {
    defs.push({
      id: 'source',
      label: strings.columns.source,
      type: 'select',
      options: storageSourceSchema.options.map((src) => ({
        value: src,
        label: strings.sources[src],
      })),
      match: PASS,
    });
  }

  defs.push(
    {
      id: 'category',
      label: strings.columns.category,
      type: 'select',
      options: storageFileCategorySchema.options.map((cat) => ({
        value: cat,
        label: strings.categories[cat],
      })),
      match: PASS,
    },
    {
      id: 'minBytes',
      label: strings.columns.size,
      type: 'select',
      options: [
        { value: String(10 * MB), label: strings.toolbar.size10Mb },
        { value: String(50 * MB), label: strings.toolbar.size50Mb },
        { value: String(100 * MB), label: strings.toolbar.size100Mb },
      ],
      match: PASS,
    },
    {
      id: 'olderDays',
      label: strings.columns.createdAt,
      type: 'select',
      options: [
        { value: '90', label: strings.toolbar.age3Months },
        { value: '180', label: strings.toolbar.age6Months },
        { value: '365', label: strings.toolbar.age12Months },
      ],
      match: PASS,
    },
    {
      id: 'duplicates',
      label: strings.toolbar.duplicatesOnly,
      type: 'select',
      options: [{ value: '1', label: strings.toolbar.duplicatesOnly }],
      match: PASS,
    },
    {
      // Скрытое поле: появляется съёмным чипом в поиске при переходе из «По сотрудникам».
      id: 'ownerId',
      label: strings.columns.owner,
      type: 'select',
      hidden: true,
      options: ownerFilter?.id
        ? [{ value: ownerFilter.id, label: ownerFilter.name ?? strings.columns.owner }]
        : [],
      match: PASS,
    },
  );

  return defs;
}

/** Встроенные пресеты для текущего раздела «Хранилища». */
export function storagePresetsForSection(section: StorageSectionId): FilterPreset[] {
  if (section === 'files' || section === 'direct') return STORAGE_FILE_PRESETS;
  if (section === 'trash') return STORAGE_TRASH_PRESETS;
  return [];
}
