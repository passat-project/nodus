import { customFieldKey, type CreationForm } from '@nodus/contracts';

import type { CatalogRule } from './catalog-content.js';
import { KIT_SEED_EXISTING_IDS, KIT_SEED_FIELD_IDS } from './system-catalog-kit-ids.js';

const fieldNum = (id: string) => `@field_number:${id}` as unknown as number;

/** Форма создания «Разработка комплекта»: стандартные поля + атрибут «Файл». */
export const KIT_CREATION_FORM: CreationForm = {
  fields: [
    { key: 'description', label: null, required: false, preset: null },
    { key: 'assignee', label: null, required: false, preset: null },
    { key: 'deadline', label: null, required: false, preset: null },
    { key: 'project', label: null, required: true, preset: null },
    { key: customFieldKey(KIT_SEED_FIELD_IDS.file), label: null, required: false, preset: null },
  ],
  chips: [],
};

/**
 * Форма создания «Изменение» (#557): скрытое автоназвание «Изм. N — Папка»,
 * обязательный «Код причины», основание (письмо + текст), листы, «Что меняем», исполнитель, срок.
 */
export const CHG_CREATION_FORM: CreationForm = {
  hideTitle: true,
  titleFormula: {
    kind: 'op',
    op: 'concat',
    args: [
      { kind: 'literal', value: 'Изм. ' },
      {
        kind: 'field',
        source: { kind: 'self' },
        number: fieldNum(KIT_SEED_FIELD_IDS.revision),
        name: 'Изм.',
      },
      { kind: 'literal', value: ' — ' },
      {
        kind: 'system',
        source: { kind: 'folder_nearest', kindId: KIT_SEED_EXISTING_IDS.kitNodeKind },
        entity: 'node',
        key: 'name',
        name: 'Комплект',
      },
    ],
  },
  fields: [
    {
      key: customFieldKey(KIT_SEED_FIELD_IDS.reasonCode),
      label: null,
      required: true,
      preset: null,
    },
    {
      key: customFieldKey(KIT_SEED_FIELD_IDS.basisLetter),
      label: null,
      required: false,
      preset: null,
    },
    {
      key: customFieldKey(KIT_SEED_FIELD_IDS.basisText),
      label: null,
      required: false,
      preset: null,
    },
    { key: customFieldKey(KIT_SEED_FIELD_IDS.sheets), label: null, required: false, preset: null },
    { key: 'description', label: 'Что меняем', required: false, preset: null },
    { key: 'assignee', label: null, required: false, preset: null },
    { key: 'deadline', label: null, required: false, preset: null },
    { key: customFieldKey(KIT_SEED_FIELD_IDS.file), label: null, required: false, preset: null },
  ],
  chips: [],
};

/** Формула привязки «Номер в книге» на «Изменении»: лениво читает номер из ссылки «Строка книги». */
export const CHG_BOOK_NUMBER_FORMULA = {
  kind: 'call',
  fn: 'if',
  args: [
    {
      kind: 'op',
      op: 'gt',
      args: [
        {
          kind: 'call',
          fn: 'len',
          args: [
            {
              kind: 'op',
              op: 'concat',
              args: [
                {
                  kind: 'field',
                  source: { kind: 'self' },
                  number: fieldNum(KIT_SEED_FIELD_IDS.bookRow),
                  name: 'Строка книги',
                },
                { kind: 'literal', value: '' },
              ],
            },
          ],
        },
        { kind: 'literal', value: 0 },
      ],
    },
    {
      kind: 'field',
      source: { kind: 'ref_field', field: fieldNum(KIT_SEED_FIELD_IDS.bookRow) },
      number: fieldNum(KIT_SEED_FIELD_IDS.changeNumber),
      name: 'Номер изменения',
    },
    { kind: 'literal', value: '' },
  ],
};

/**
 * Правило «Заменена» (#448, #557): когда изменение получает отметку «результат выдан»,
 * прежние выданные незакрытые работы папки без открытых подзадач закрываются с итогом «Заменена Изм. N».
 */
export const CHG_REPLACED_RULE: CatalogRule = {
  code: 'replaced',
  name: 'Заменена',
  event: { kind: 'result_issued' },
  onAutomation: true,
  enabled: true,
  requiresFields: [KIT_SEED_FIELD_IDS.revision],
  conditions: [],
  steps: [
    {
      kind: 'for_each',
      target: {
        subject: { kind: 'folder_tasks' },
        where: [{ kind: 'result_issued' }, { kind: 'system_state', state: 'active' }],
        excludeHost: true,
      },
      steps: [
        {
          kind: 'transition',
          condition: {
            kind: 'records',
            query: {
              subject: { kind: 'subtasks' },
              where: [{ kind: 'system_state', state: 'closed' }],
              quantifier: 'all',
            },
          },
          target: { subject: { kind: 'self' }, where: [] },
          to: { kind: 'outcome', outcome: 'success' },
          result: {
            kind: 'formula',
            source: 'trigger',
            formula: {
              kind: 'op',
              op: 'concat',
              args: [
                { kind: 'literal', value: 'Заменена Изм. ' },
                {
                  kind: 'field',
                  source: { kind: 'self' },
                  number: fieldNum(KIT_SEED_FIELD_IDS.revision),
                  name: 'Изм.',
                },
              ],
            },
          },
          runTargetSteps: false,
          writes: [],
        },
      ],
    },
  ],
};
