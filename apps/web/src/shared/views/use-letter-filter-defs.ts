import { useMemo } from 'react';
import {
  DELIVERY_METHOD_DICTIONARY_CODE,
  SystemDictionary,
  listSystemFieldLabel,
  ui,
  type LetterBox,
  type LetterListItem,
  type LetterListPreset,
} from '@nodus/contracts';

import { useLetterStages } from '../api/letter-stages.js';
import { useLiveProcessTypes } from '../api/process-types-api.js';
import { projectsAvailable } from '../api/projects-available.js';
import { useProjectsList } from '../api/projects-list.js';
import { useActiveUsersList } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../custom-fields/queries.js';
import { useDictionaryItems } from '../dictionaries/queries.js';
import { localIsoDay } from '../lib/local-day.js';
import {
  LETTER_DEFAULT_VISIBLE_FIELDS,
  LETTER_EXCLUDE_FROM_SERVER_TREE,
  LETTER_PRESET_LABELS,
  letterBuiltinPresets,
  letterSearchText,
  matchLetterDay,
  matchLetterNumber,
  matchLetterPerson,
  matchLetterSelect,
  matchLetterText,
} from './letter-filter-matchers.js';
import { isResponseOverdue } from './letter-table-fields.js';
import type { FilterFieldDef, FilterOption } from './list-filters.js';
import { usePortfolioFilterDef } from './portfolio-filter-fields.js';

export {
  LETTER_DEFAULT_VISIBLE_FIELDS,
  LETTER_EXCLUDE_FROM_SERVER_TREE,
  letterBuiltinPresets,
  letterSearchText,
};

const letterProjectIdOf = (letter: LetterListItem) => letter.project?.id ?? null;

export interface UseLetterFilterDefsOptions {
  counterpartyVisible?: boolean;
  projectVisible?: boolean;
  box?: LetterBox;
  /** Отключает загрузку справочников и построение полей, когда вкладка показывает другую сущность. */
  enabled?: boolean;
}

/**
 * Единый серверный реестр фильтруемых полей писем (#1319):
 * стадии (`GET /letters/stages` с группировкой по типу), корреспондент
 * (`entityRef` контрагента), участники (`person`), даты, тексты, справочники,
 * агрегаты и кастомные поля `cf.*`. Ключи полей совпадают 1:1 с `letterFilterSqlSpec`.
 */
export function useLetterFilterDefs({
  counterpartyVisible = true,
  projectVisible = projectsAvailable('letters'),
  box,
  enabled = true,
}: UseLetterFilterDefsOptions = {}): FilterFieldDef<LetterListItem>[] {
  const { data: stages } = useLetterStages({ enabled });
  const { data: users } = useActiveUsersList({ enabled });
  const { data: projects } = useProjectsList({ enabled: enabled && projectVisible });
  const { data: letterTypes } = useLiveProcessTypes('letter', { enabled });
  const { data: receiptMethods } = useDictionaryItems(SystemDictionary.RECEIPT_METHOD, { enabled });
  const { data: deliveryMethods } = useDictionaryItems(DELIVERY_METHOD_DICTIONARY_CODE, {
    enabled,
  });
  const meId = useAuthStore((s) => s.user?.id);
  const portfolioDef = usePortfolioFilterDef({
    projectIdOf: letterProjectIdOf,
    visible: enabled && projectVisible,
  });
  const customDefs = useCustomFieldFilterDefs('letter', customFieldValuesOf, { enabled });

  return useMemo(() => {
    if (!enabled) return [];
    const people: FilterOption[] = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
    }));
    const outgoing = box === 'outgoing';
    const fresh = box === 'new';
    const yesOption: FilterOption[] = [{ value: 'yes', label: ui.filters.yes }];
    const presetOptions: FilterOption[] = (
      Object.entries(LETTER_PRESET_LABELS) as [LetterListPreset, string][]
    ).map(([value, label]) => ({
      value,
      label: value === 'mine' && outgoing ? ui.letters.journals.presetMyOutgoing : label,
    }));

    const defs: FilterFieldDef<LetterListItem>[] = [
      {
        id: 'stage',
        label: listSystemFieldLabel('letter', 'stage'),
        type: 'select',
        defaultVisible: true,
        options: (stages ?? []).map((s) => ({
          value: s.id,
          label: s.typeName && s.typeId ? `${s.typeName} · ${s.name}` : s.name,
          ...(s.typeName && s.typeId ? { group: s.typeName, shortLabel: s.name } : {}),
        })),
        match: (letter, v) => matchLetterSelect(letter.stage.id, v, letter.stage.name),
      },
      ...(counterpartyVisible
        ? [
            {
              id: 'correspondent',
              label: listSystemFieldLabel('letter', 'correspondent'),
              type: 'entityRef' as const,
              refKind: 'counterparty' as const,
              defaultVisible: true,
              match: (letter: LetterListItem, v: Parameters<typeof matchLetterSelect>[1]) =>
                matchLetterSelect(letter.counterparty?.id, v, letter.counterparty?.name),
            },
          ]
        : []),
      {
        id: 'assignee',
        label: listSystemFieldLabel('letter', 'assignee'),
        type: 'person',
        defaultVisible: true,
        options: people,
        match: (letter, v) => matchLetterPerson(letter.addressee?.id, v, meId),
      },
      {
        id: 'executor',
        label: listSystemFieldLabel('letter', 'executor'),
        type: 'person',
        options: people,
        match: (letter, v) => matchLetterPerson(letter.executor?.id, v, meId),
      },
      {
        id: 'resolver',
        label: listSystemFieldLabel('letter', 'resolver'),
        type: 'person',
        options: people,
        match: (letter, v) => matchLetterPerson(letter.resolver?.id, v, meId),
      },
      {
        id: 'author',
        label: listSystemFieldLabel('letter', 'author'),
        type: 'person',
        options: people,
        match: (letter, v) => matchLetterPerson(letter.author?.id, v, meId),
      },
      {
        id: 'signedBy',
        label: listSystemFieldLabel('letter', 'signedBy'),
        type: 'person',
        options: people,
        match: (letter, v) => matchLetterPerson(letter.signedBy?.id, v, meId),
      },
      {
        id: 'deadline',
        label: listSystemFieldLabel('letter', 'deadline'),
        type: 'dateRange',
        defaultVisible: true,
        match: (letter, v) => matchLetterDay(letter.responseDeadline, v),
      },
      {
        id: 'regDate',
        label: listSystemFieldLabel('letter', 'regDate'),
        type: 'dateRange',
        defaultVisible: true,
        match: (letter, v) => matchLetterDay(letter.regDate, v),
      },
      {
        id: 'sentAt',
        label: listSystemFieldLabel('letter', 'sentAt'),
        type: 'dateRange',
        match: (letter, v) =>
          matchLetterDay(
            letter.sentAt ? (localIsoDay(letter.sentAt) ?? letter.sentAt.slice(0, 10)) : null,
            v,
          ),
      },
      {
        id: 'createdAt',
        label: listSystemFieldLabel('letter', 'createdAt'),
        type: 'dateRange',
        match: () => true,
      },
      {
        id: 'regNumber',
        label: listSystemFieldLabel('letter', 'regNumber'),
        type: 'text',
        match: (letter, v) => matchLetterText(letter.regNumber, v),
      },
      {
        id: 'subject',
        label: listSystemFieldLabel('letter', 'subject'),
        type: 'text',
        match: (letter, v) => matchLetterText(letter.subject, v),
      },
      {
        id: 'type',
        label: listSystemFieldLabel('letter', 'type'),
        type: 'select',
        options: (letterTypes ?? []).map((t) => ({ value: t.id, label: t.name })),
        match: (letter, v) => matchLetterSelect(letter.typeId, v),
      },
      ...(projectVisible
        ? [
            {
              id: 'project',
              label: listSystemFieldLabel('letter', 'project'),
              type: 'select' as const,
              options: (projects?.items ?? []).map((p) => ({
                value: p.id,
                label: p.code ? `${p.code} ${p.name}` : p.name,
              })),
              match: (letter: LetterListItem, v: Parameters<typeof matchLetterSelect>[1]) =>
                matchLetterSelect(letter.project?.id, v),
            },
            ...(portfolioDef ? [portfolioDef] : []),
          ]
        : []),
      {
        id: 'receiptMethod',
        label: listSystemFieldLabel('letter', 'receiptMethod'),
        type: 'select',
        options: (receiptMethods ?? []).map((m) => ({ value: m.id, label: m.name })),
        match: (letter, v) =>
          matchLetterSelect(letter.receiptMethod?.id, v, letter.receiptMethod?.name),
      },
      {
        id: 'sendMethod',
        label: listSystemFieldLabel('letter', 'sendMethod'),
        type: 'select',
        options: (deliveryMethods ?? []).map((m) => ({ value: m.id, label: m.name })),
        match: (letter, v) => matchLetterSelect(letter.sendMethod?.id, v, letter.sendMethod?.name),
      },
      {
        id: 'assignmentsCount',
        label: listSystemFieldLabel('letter', 'assignmentsCount'),
        type: 'numberRange',
        match: (letter, v) => matchLetterNumber(letter.assignmentsTotal ?? 0, v),
      },
      {
        id: 'spentMinutes',
        label: listSystemFieldLabel('letter', 'spentMinutes'),
        type: 'numberRange',
        match: (letter, v) => matchLetterNumber(letter.spentMinutes ?? 0, v),
      },
      ...(!fresh
        ? [
            {
              id: 'confidential',
              label: ui.letters.confidential.badge,
              type: 'select',
              simpleOnly: true,
              options: yesOption,
              match: (letter, v) => v !== 'yes' || letter.confidential,
            } satisfies FilterFieldDef<LetterListItem>,
            {
              id: 'mine',
              label: ui.letters.list.presetMine,
              type: 'select',
              hidden: true,
              options: yesOption,
              match: (letter, v) =>
                v !== 'yes' || (meId !== undefined && letter.addressee?.id === meId),
            } satisfies FilterFieldDef<LetterListItem>,
            {
              id: 'overdue',
              label: ui.letters.list.presetOverdue,
              type: 'select',
              hidden: true,
              options: yesOption,
              match: (letter, v) => v !== 'yes' || isResponseOverdue(letter),
            } satisfies FilterFieldDef<LetterListItem>,
          ]
        : []),
      {
        id: 'preset',
        label: ui.letters.title,
        type: 'select',
        hidden: true,
        options: presetOptions,
        match: () => true,
      },
    ];
    return [...defs, ...customDefs];
  }, [
    enabled,
    stages,
    users,
    projects,
    letterTypes,
    receiptMethods,
    deliveryMethods,
    meId,
    counterpartyVisible,
    projectVisible,
    box,
    portfolioDef,
    customDefs,
  ]);
}
