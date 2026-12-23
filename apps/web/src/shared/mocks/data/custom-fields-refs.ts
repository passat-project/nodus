import type { CustomFieldRef, CustomFieldValues } from '@nodus/contracts';
import { isCustomFieldValueFilled } from '@nodus/contracts';

import { demoCounterpartyById } from './counterparties.js';
import { demoFieldById } from './custom-fields.js';
import { itemById } from './dictionaries.js';
import { demoDepartments } from './departments.js';
import { demoLetters } from './letters.js';
import { demoNodeRows } from './project-nodes.js';
import { demoProjectRows } from './projects.js';
import { demoTasks } from './task-items.js';
import { demoUserListItems } from './users.js';

/** Ссылки для показа значений (Р6, #1748): сотрудники, подразделения, элементы
 *  справочников (включая валюту денег), проекты, контрагенты, задачи, письма,
 *  папки. Единообразно поддерживают как одиночный UUID, так и массив UUID. */
export function demoRefsForValues(values: CustomFieldValues): CustomFieldRef[] {
  const refs = new Map<string, CustomFieldRef>();
  const add = (ref: CustomFieldRef) => refs.set(`${ref.kind}:${ref.id}`, ref);
  const idsOf = (raw: unknown): string[] =>
    Array.isArray(raw) ? raw.map((x) => String(x)) : [String(raw)];

  for (const [fieldId, value] of Object.entries(values)) {
    const definition = demoFieldById(fieldId);
    if (!definition || !isCustomFieldValueFilled(value)) continue;
    switch (definition.type) {
      case 'user': {
        for (const id of idsOf(value)) {
          const user = demoUserListItems.find((entry) => entry.id === id);
          if (user) {
            add({
              kind: 'user',
              id,
              name: user.displayName,
              avatarUrl: user.avatarUrl,
              archived: user.status !== 'active',
            });
          }
        }
        break;
      }
      case 'department': {
        for (const id of idsOf(value)) {
          const department = demoDepartments.find((entry) => entry.id === id);
          if (department) {
            add({
              kind: 'department',
              id: department.id,
              name: department.name,
              avatarUrl: null,
              archived: !department.isActive,
            });
          }
        }
        break;
      }
      case 'enum': {
        for (const id of idsOf(value)) {
          const entry = itemById(id);
          if (entry) {
            add({
              kind: 'dictionary_item',
              id: entry.id,
              name: entry.name,
              avatarUrl: null,
              archived: !entry.isActive,
              color: entry.color,
            });
          }
        }
        break;
      }
      case 'money': {
        const money = value as { currencyId?: string };
        const currency = money.currencyId ? itemById(money.currencyId) : undefined;
        if (currency) {
          add({
            kind: 'dictionary_item',
            id: currency.id,
            name: currency.name,
            avatarUrl: null,
            archived: !currency.isActive,
            color: currency.color,
          });
        }
        break;
      }
      case 'project': {
        for (const id of idsOf(value)) {
          const project = demoProjectRows.find((entry) => entry.id === id);
          if (project) {
            add({
              kind: 'project',
              id: project.id,
              name: project.name,
              avatarUrl: null,
              archived: project.archivedAt !== null,
              hint: project.code ?? null,
            });
          }
        }
        break;
      }
      case 'counterparty': {
        for (const id of idsOf(value)) {
          const counterparty = demoCounterpartyById(id);
          if (counterparty) {
            add({
              kind: 'counterparty',
              id: counterparty.id,
              name: counterparty.shortName,
              avatarUrl: null,
              archived: counterparty.archivedAt !== null,
              hint: counterparty.unp ?? null,
            });
          }
        }
        break;
      }
      case 'task': {
        for (const id of idsOf(value)) {
          const task = demoTasks.find((entry) => entry.id === id);
          if (task) {
            add({
              kind: 'task',
              id: task.id,
              name: task.title,
              avatarUrl: null,
              archived: false,
              hint: `№ ${task.number}`,
            });
          }
        }
        break;
      }
      case 'letter': {
        for (const id of idsOf(value)) {
          const letter = demoLetters.find((entry) => entry.id === id);
          if (letter) {
            add({
              kind: 'letter',
              id: letter.id,
              name: [letter.regNumber ?? '—', letter.counterparty?.name ?? '']
                .filter((part) => part !== '')
                .join(' · '),
              avatarUrl: null,
              archived: false,
              hint: letter.regNumber ?? null,
            });
          }
        }
        break;
      }
      case 'node': {
        for (const id of idsOf(value)) {
          const node = demoNodeRows.find((entry) => entry.id === id);
          if (node) {
            add({
              kind: 'node',
              id: node.id,
              name: node.name,
              avatarUrl: null,
              archived: false,
            });
          }
        }
        break;
      }
      default:
        break;
    }
  }
  return [...refs.values()];
}
