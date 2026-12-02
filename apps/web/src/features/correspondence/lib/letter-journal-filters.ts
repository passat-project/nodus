import { useMemo } from 'react';
import type { LetterBox, LetterListItem, LetterListPreset } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../shared/api/projects-list.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useCustomFieldFilterDefs } from '../../../shared/custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../../../shared/custom-fields/queries.js';
import type { FilterFieldDef, FilterOption } from '../../../shared/views/list-filters.js';
import { usePortfolioFilterDef } from '../../../shared/views/portfolio-filter-fields.js';
import { useDeliveryMethods, useReceiptMethods } from '../api/letters-queries.js';
import { LETTER_PRESET_LABELS } from './letter-journal-query.js';

const letterProjectIdOf = (letter: LetterListItem) => letter.project?.id ?? null;

/** Собирает уникальные стадии из загруженных строк журнала в порядке маршрута. */
function uniqueStageOptions(rows: readonly LetterListItem[]): FilterOption[] {
  const byId = new Map<string, { name: string; order: number }>();
  for (const row of rows) {
    if (!byId.has(row.stage.id)) {
      byId.set(row.stage.id, { name: row.stage.name, order: row.stage.order });
    }
  }
  return [...byId.entries()]
    .sort((a, b) => a[1].order - b[1].order || a[1].name.localeCompare(b[1].name, 'ru'))
    .map(([id, s]) => ({ value: id, label: s.name }));
}

/** Собирает уникальных контрагентов из загруженных строк журнала по алфавиту. */
function uniqueCounterpartyOptions(rows: readonly LetterListItem[]): FilterOption[] {
  const byId = new Map<string, string>();
  for (const row of rows) {
    if (row.counterparty) byId.set(row.counterparty.id, row.counterparty.name);
  }
  return [...byId.entries()]
    .sort((a, b) => a[1].localeCompare(b[1], 'ru'))
    .map(([id, name]) => ({ value: id, label: name }));
}

/**
 * Реестр серверных фильтров журнала писем (#465): стадии, корреспондент,
 * адресат, исполнитель, расписавший, автор, даты, способы поступления/отправки,
 * проект, портфель, конфиденциальные, скрытый пресет и атрибуты `cf.*`.
 */
export function useLetterJournalFilterDefs(
  box: LetterBox,
  rows: readonly LetterListItem[],
): FilterFieldDef<LetterListItem>[] {
  const { data: users } = useActiveUsersList();
  const { data: projects } = useProjectsList();
  const { data: receiptMethods } = useReceiptMethods();
  const { data: deliveryMethods } = useDeliveryMethods();
  const projectsShown = projectsAvailable('letters');
  const portfolioDef = usePortfolioFilterDef({
    projectIdOf: letterProjectIdOf,
    visible: projectsShown,
  });
  const cfDefs = useCustomFieldFilterDefs('letter', customFieldValuesOf);

  return useMemo(() => {
    const fresh = box === 'new';
    const outgoing = box === 'outgoing';
    const userOptions: FilterOption[] = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
    }));
    const projectOptions: FilterOption[] = (projects?.items ?? []).map((p) => ({
      value: p.id,
      label: p.code ? `${p.code} ${p.name}` : p.name,
    }));
    const yesOption: FilterOption[] = [{ value: 'yes', label: ui.filters.yes }];
    const presetOptions: FilterOption[] = (
      Object.entries(LETTER_PRESET_LABELS) as [LetterListPreset, string][]
    ).map(([value, label]) => ({
      value,
      label: value === 'mine' && outgoing ? ui.letters.journals.presetMyOutgoing : label,
    }));

    const defs: FilterFieldDef<LetterListItem>[] = [];
    if (!fresh) {
      defs.push({
        id: 'stage',
        label: ui.letters.fields.stage,
        type: 'select',
        options: uniqueStageOptions(rows),
        match: (letter, v) => letter.stage.id === v || letter.stage.name === v,
      });
    }
    defs.push({
      id: 'counterparty',
      label: ui.letters.fields.counterparty,
      type: 'select',
      options: uniqueCounterpartyOptions(rows),
      match: (letter, v) => letter.counterparty?.id === v || letter.counterparty?.name === v,
    });
    if (outgoing) {
      defs.push({
        id: 'author',
        label: ui.letters.journals.authorColumn,
        type: 'person',
        options: userOptions,
        match: (letter, v) => letter.author?.id === v,
      });
    } else {
      defs.push({
        id: 'addressee',
        label: ui.letters.fields.addressee,
        type: 'person',
        options: userOptions,
        match: (letter, v) => letter.addressee?.id === v,
      });
      if (!fresh) {
        defs.push(
          {
            id: 'executor',
            label: ui.letters.journals.executorColumn,
            type: 'person',
            options: userOptions,
            match: (letter, v) => letter.executor?.id === v,
          },
          {
            id: 'resolver',
            label: ui.letters.journals.resolverColumn,
            type: 'person',
            options: userOptions,
            match: (letter, v) => letter.resolver?.id === v,
          },
        );
      }
    }
    if (!fresh) {
      defs.push({
        id: 'regDate',
        label: ui.letters.fields.regDate,
        type: 'dateRange',
        match: () => true,
      });
    }
    if (box === 'incoming') {
      defs.push({
        id: 'responseDeadline',
        label: ui.letters.fields.responseDeadline,
        type: 'dateRange',
        match: () => true,
      });
    }
    defs.push(
      outgoing
        ? {
            id: 'sendMethod',
            label: ui.letters.journals.sendMethodColumn,
            type: 'select',
            options: (deliveryMethods ?? []).map((m) => ({ value: m.id, label: m.name })),
            match: (letter, v) => letter.sendMethod?.id === v || letter.sendMethod?.name === v,
          }
        : {
            id: 'receiptMethod',
            label: ui.letters.fields.receiptMethod,
            type: 'select',
            options: (receiptMethods ?? []).map((m) => ({ value: m.id, label: m.name })),
            match: (letter, v) =>
              letter.receiptMethod?.id === v || letter.receiptMethod?.name === v,
          },
    );
    if (projectsShown) {
      defs.push({
        id: 'project',
        label: ui.letters.fields.project,
        type: 'select',
        options: projectOptions,
        match: (letter, v) => letter.project?.id === v,
      });
      if (portfolioDef) defs.push(portfolioDef);
    }
    if (!fresh) {
      defs.push(
        {
          id: 'confidential',
          label: ui.letters.confidential.badge,
          type: 'select',
          options: yesOption,
          match: (letter, v) => v !== 'yes' || letter.confidential,
        },
        {
          id: 'preset',
          label: ui.letters.title,
          type: 'select',
          hidden: true,
          options: presetOptions,
          match: () => true,
        },
      );
    }
    return [...defs, ...cfDefs];
  }, [
    box,
    rows,
    users,
    projects,
    receiptMethods,
    deliveryMethods,
    projectsShown,
    portfolioDef,
    cfDefs,
  ]);
}
