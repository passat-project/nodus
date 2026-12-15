import type {
  LetterBox,
  LetterListItem,
  LetterListPreset,
  ListViewColumn,
  ProcessType,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { LettersListFilters } from '../../../shared/api/letters-keys.js';
import { isFilterConditionValue, type FilterState } from '../../../shared/views/list-filters.js';
import { listFieldOfColumn } from '../../../shared/views/list-ext/list-ext-query.js';
import type { FilterColumnsBridge } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import {
  createViewStoreColumnsBridge,
  type ColumnDefLike,
} from '../../../shared/views/view-store-columns-bridge.js';
import { useViewStore } from '../../../shared/views/view-store.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** Подписи серверных пресетов журналов писем (#465). */
export const LETTER_PRESET_LABELS: Record<LetterListPreset, string> = {
  action_required: ui.letters.journals.presetActionRequired,
  unanswered: ui.letters.journals.presetUnanswered,
  awaiting_my_close: ui.letters.journals.presetAwaitingMyClose,
  mine: ui.letters.list.presetMine,
  overdue: ui.letters.list.presetOverdue,
  confidential: ui.letters.journals.presetConfidential,
  closed_unregistered: ui.letters.journals.filterClosedUnregistered,
};

/** Колонка журнала писем → серверное поле списка (#435, #465). */
export const LETTER_COLUMN_ALIASES: Record<string, string> = {
  regNumber: 'regNumber',
  regDate: 'regDate',
  counterparty: 'correspondent',
  subject: 'subject',
  sentAt: 'sentAt',
  responseDeadline: 'deadline',
  addressee: 'assignee',
  executor: 'executor',
  resolver: 'resolver',
  author: 'author',
  signedBy: 'signedBy',
  receiptMethod: 'receiptMethod',
  sendMethod: 'sendMethod',
  assignmentsCount: 'assignmentsCount',
  spentMinutes: 'spentMinutes',
  stage: 'stage',
  project: 'project',
};

/** Преобразует id колонки таблицы писем в серверное поле списка `ListField`. */
export function letterListFieldOfColumn(fieldId: string): string | null {
  const aliased = LETTER_COLUMN_ALIASES[fieldId] ?? fieldId;
  return listFieldOfColumn(aliased, 'letter');
}

/** Обратное преобразование серверного поля сортировки в id колонки таблицы. */
export function columnIdOfServerField(field: string): string {
  const aliased = Object.entries(LETTER_COLUMN_ALIASES).find(([, server]) => server === field);
  return aliased?.[0] ?? field;
}

/** Колонки выгрузки CSV: только известные серверу поля из текущего списка. */
export function visibleLetterColumnsOf(fields: readonly { id: string }[]): ListViewColumn[] {
  return fields.flatMap((field) => {
    const listField = letterListFieldOfColumn(field.id);
    return listField === null ? [] : [{ field: listField as ListViewColumn['field'] }];
  });
}

/** Мост колонок журнала писем для `useFilterWorkspace` (учитывает алиасы `counterparty`→`correspondent` и т.д.). */
export function createLetterColumnsBridge(
  viewKey: string,
  fields: readonly ColumnDefLike[],
): FilterColumnsBridge {
  const base = createViewStoreColumnsBridge(viewKey, 'letter', fields);
  return {
    snapshotColumns: () => {
      const prefs = useViewStore.getState().views[viewKey] ?? {};
      const withOrder = fields.map((f, idx) => ({
        id: f.id,
        visible: prefs[f.id]?.visible ?? f.defaultVisible ?? true,
        order: prefs[f.id]?.order ?? idx,
      }));
      withOrder.sort((a, b) => a.order - b.order);
      return visibleLetterColumnsOf(withOrder.filter((item) => item.visible)).map(
        (col) => col.field,
      );
    },
    applyColumns: (fieldIds) => base.applyColumns(fieldIds.map((id) => columnIdOfServerField(id))),
  };
}

/** Встроенные серверные пресеты журнала по вкладке (#465). */
export function letterJournalPresets(box: LetterBox): FilterPreset[] {
  if (box === 'new') {
    return [
      {
        id: 'closed_unregistered',
        name: LETTER_PRESET_LABELS.closed_unregistered,
        state: { preset: 'closed_unregistered' },
      },
    ];
  }
  if (box === 'outgoing') {
    return [
      {
        id: 'action_required',
        name: LETTER_PRESET_LABELS.action_required,
        state: { preset: 'action_required' },
      },
      { id: 'mine', name: ui.letters.journals.presetMyOutgoing, state: { preset: 'mine' } },
      {
        id: 'confidential',
        name: LETTER_PRESET_LABELS.confidential,
        state: { preset: 'confidential' },
      },
    ];
  }
  return [
    {
      id: 'action_required',
      name: LETTER_PRESET_LABELS.action_required,
      state: { preset: 'action_required' },
    },
    { id: 'unanswered', name: LETTER_PRESET_LABELS.unanswered, state: { preset: 'unanswered' } },
    {
      id: 'awaiting_my_close',
      name: LETTER_PRESET_LABELS.awaiting_my_close,
      state: { preset: 'awaiting_my_close' },
    },
    { id: 'mine', name: LETTER_PRESET_LABELS.mine, state: { preset: 'mine' } },
    { id: 'overdue', name: LETTER_PRESET_LABELS.overdue, state: { preset: 'overdue' } },
    {
      id: 'confidential',
      name: LETTER_PRESET_LABELS.confidential,
      state: { preset: 'confidential' },
    },
  ];
}

const UUID_FILTER_MAP: readonly [string, keyof LettersListFilters][] = [
  ['stage', 'stageId'],
  ['counterparty', 'counterpartyId'],
  ['project', 'projectId'],
  ['portfolio', 'portfolioId'],
  ['addressee', 'addresseeId'],
  ['executor', 'executorId'],
  ['resolver', 'resolverId'],
  ['author', 'authorId'],
  ['receiptMethod', 'receiptMethodId'],
  ['sendMethod', 'sendMethodId'],
];

/** Собирает серверные query-параметры журнала из состояния панели фильтров (#465).
 *  Поддерживает обратную совместимость со старыми сохранёнными фильтрами
 *  (`mine: 'yes'`, `overdue: 'yes'`, не-UUID значения уходят в клиентский fallback). */
export function extractServerLetterFilters(state: FilterState): {
  server: LettersListFilters;
  serverFieldIds: ReadonlySet<string>;
} {
  const server: LettersListFilters = {};
  const serverFieldIds = new Set<string>();

  if (typeof state.preset === 'string' && state.preset in LETTER_PRESET_LABELS) {
    server.preset = state.preset as LetterListPreset;
    serverFieldIds.add('preset');
  } else if (state.mine === 'yes') {
    server.preset = 'mine';
    serverFieldIds.add('mine');
  } else if (state.overdue === 'yes') {
    server.preset = 'overdue';
    serverFieldIds.add('overdue');
  }

  for (const [key, target] of UUID_FILTER_MAP) {
    const val = state[key];
    if (isUuid(val)) {
      (server as Record<string, unknown>)[target] = val;
      serverFieldIds.add(key);
    }
  }

  const regDate = state.regDate;
  if (regDate && typeof regDate === 'object' && !isFilterConditionValue(regDate)) {
    if (typeof regDate.from === 'string' && regDate.from) server.regDateFrom = regDate.from;
    if (typeof regDate.to === 'string' && regDate.to) server.regDateTo = regDate.to;
    if (server.regDateFrom || server.regDateTo) serverFieldIds.add('regDate');
  }
  const deadline = state.responseDeadline;
  if (deadline && typeof deadline === 'object' && !isFilterConditionValue(deadline)) {
    if (typeof deadline.from === 'string' && deadline.from) server.deadlineFrom = deadline.from;
    if (typeof deadline.to === 'string' && deadline.to) server.deadlineTo = deadline.to;
    if (server.deadlineFrom || server.deadlineTo) serverFieldIds.add('responseDeadline');
  }
  if (state.confidential === 'yes') {
    server.confidential = true;
    serverFieldIds.add('confidential');
  }
  return { server, serverFieldIds };
}

/** Извлекает только вне-`filterTree` параметры журнала (`preset`, `mine`, `overdue`, `portfolio`, `confidential`, #1319). */
export function extractLetterJournalExtras(state: FilterState): {
  server: LettersListFilters;
  serverFieldIds: ReadonlySet<string>;
} {
  const server: LettersListFilters = {};
  const serverFieldIds = new Set<string>();
  if (typeof state.preset === 'string' && state.preset in LETTER_PRESET_LABELS) {
    server.preset = state.preset as LetterListPreset;
    serverFieldIds.add('preset');
  } else if (state.mine === 'yes') {
    server.preset = 'mine';
    serverFieldIds.add('mine');
  } else if (state.overdue === 'yes') {
    server.preset = 'overdue';
    serverFieldIds.add('overdue');
  }
  if (isUuid(state.portfolio)) {
    server.portfolioId = state.portfolio;
    serverFieldIds.add('portfolio');
  }
  if (state.confidential === 'yes') {
    server.confidential = true;
    serverFieldIds.add('confidential');
  }
  return { server, serverFieldIds };
}

/** Собирает словарь `id → русское имя` для заголовков группировки журнала писем (#465). */
export function buildLetterGroupNames(
  rows: readonly LetterListItem[],
  types: readonly ProcessType[] | undefined,
): Map<string, string> {
  const names = new Map<string, string>();
  for (const t of types ?? []) names.set(t.id, t.name);
  for (const row of rows) {
    names.set(row.stage.id, row.stage.name);
    if (row.counterparty) names.set(row.counterparty.id, row.counterparty.name);
    if (row.project) names.set(row.project.id, row.project.name);
    if (row.receiptMethod) names.set(row.receiptMethod.id, row.receiptMethod.name);
    if (row.sendMethod) names.set(row.sendMethod.id, row.sendMethod.name);
  }
  return names;
}
