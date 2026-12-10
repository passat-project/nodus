import { customFieldKey, indicatorFieldKey, SYSTEM_FIELD_IDS } from '@nodus/contracts';

import { catalogUuid } from './catalog-ids.js';
import type { CatalogNodeKindDef } from './catalog-content.js';
import {
  KIT_SEED_ACTION_IDS,
  KIT_SEED_EXISTING_IDS,
  KIT_SEED_FIELD_IDS,
  KIT_SEED_INDICATOR_IDS,
  KIT_SEED_REGISTRY_IDS,
} from './system-catalog-kit-ids.js';

/**
 * Конфигурация посева вида папки «Комплект» (#557, ADR-0021 «засев один раз», ADR-0042 §11):
 * - подпись папки: `{name}[ · Изм. {ind.<Действующее изм.>}]` («ОВ1.1» → «ОВ1.1 · Изм. 2»);
 * - 7 показателей: Главная работа (в дереве), В работе, Действует, Действующее изм.,
 *   Актуальный файл, Последняя накладная, Часы по работам;
 * - 2 действия: «Внести изменения» и «Передать по накладной».
 * Плейсхолдеры `@type:kit`, `@type:chg` и `@template:chg/create` резолвятся при посеве в CatalogBootstrap.
 */
export const KIT_NODE_KIND_CATALOG: CatalogNodeKindDef = {
  code: 'kit',
  revision: 4,
  // «Марка» обязательна (заполняется выбором в дереве состава), «Код» — опционален,
  // чтобы массовое создание комплектов галочками не падало на ручном вводе кода (#468).
  form: {
    fields: [
      { fieldId: KIT_SEED_EXISTING_IDS.markaField, state: 'required' },
      { fieldId: SYSTEM_FIELD_IDS.nodeCode, state: 'optional' },
    ],
  },
  titleFormula: `{name}[ · Изм. {ind.${KIT_SEED_INDICATOR_IDS.issuedRevision}}]`,
  indicators: [
    {
      id: KIT_SEED_INDICATOR_IDS.mainWork,
      kind: 'pointer',
      name: 'Главная работа',
      showInTree: true,
      source: {
        kind: 'folder_tasks',
        // Только выпуски комплекта («Разработка комплекта» и «Изменение»), чтобы
        // задания смежникам и сметчикам не подменяли статус комплекта в «Пульсе» (#469, §11).
        typeIds: ['@type:kit', '@type:chg'],
        mode: 'active_or_issued',
        order: 'newest',
        issuedOrder: 'latest_issued',
        extract: { kind: 'stage' },
      },
      where: [],
    },
    {
      id: KIT_SEED_INDICATOR_IDS.inWork,
      kind: 'pointer',
      name: 'В работе',
      showInTree: false,
      source: {
        kind: 'folder_tasks',
        typeIds: ['@type:kit', '@type:chg'],
        mode: 'active_only',
        order: 'newest',
        extract: { kind: 'stage' },
      },
      where: [],
    },
    {
      id: KIT_SEED_INDICATOR_IDS.issued,
      kind: 'pointer',
      name: 'Действует',
      showInTree: false,
      source: {
        kind: 'folder_tasks',
        typeIds: ['@type:kit', '@type:chg'],
        mode: 'issued_only',
        order: 'latest_issued',
        extract: { kind: 'stage' },
      },
      where: [],
    },
    {
      id: KIT_SEED_INDICATOR_IDS.issuedRevision,
      kind: 'pointer',
      name: 'Действующее изм.',
      showInTree: false,
      source: {
        kind: 'folder_tasks',
        typeIds: ['@type:chg'],
        mode: 'issued_only',
        order: 'latest_issued',
        extract: { kind: 'field', fieldId: KIT_SEED_FIELD_IDS.revision },
      },
      where: [],
    },
    {
      id: KIT_SEED_INDICATOR_IDS.currentFile,
      kind: 'pointer',
      name: 'Актуальный файл',
      showInTree: false,
      source: {
        kind: 'folder_tasks',
        typeIds: ['@type:kit', '@type:chg'],
        mode: 'issued_only',
        order: 'latest_issued',
        extract: { kind: 'field', fieldId: KIT_SEED_FIELD_IDS.file },
      },
      where: [],
    },
    {
      id: KIT_SEED_INDICATOR_IDS.lastWaybill,
      kind: 'pointer',
      name: 'Последняя накладная',
      showInTree: false,
      source: {
        kind: 'registry_rows',
        registryId: KIT_SEED_REGISTRY_IDS.waybills,
        order: 'newest',
        extract: { kind: 'row_number' },
      },
      where: [],
    },
    {
      id: KIT_SEED_INDICATOR_IDS.totalHours,
      kind: 'summary',
      name: 'Часы по работам',
      showInTree: false,
      source: { kind: 'folder_tasks', typeIds: [] },
      where: [],
      aggregate: { fn: 'sum', field: 'spentMinutes' },
    },
  ],
  actions: [
    {
      id: KIT_SEED_ACTION_IDS.createChange,
      name: 'Внести изменения',
      display: 'primary',
      sortOrder: 0,
      form: {
        enabled: true,
        title: 'Внести изменения',
        submitLabel: 'Создать изменение',
        fields: [],
        comment: 'hidden',
      },
      rules: {
        deciders: [{ kind: 'project_viewers' }],
        conditions: [],
        validators: [],
        steps: [
          {
            id: catalogUuid('node_kind.kit', 'step', 'create_change_task'),
            kind: 'create_tasks',
            templateId: '@template:chg/create',
            mode: { kind: 'single' },
            place: { kind: 'same_folder' },
            form: true,
            untilClosed: false,
          },
          {
            id: catalogUuid('node_kind.kit', 'step', 'add_change_book_row'),
            kind: 'add_registry_row',
            registryId: KIT_SEED_REGISTRY_IDS.changeBook,
            writes: [
              {
                field: customFieldKey(KIT_SEED_FIELD_IDS.workRef),
                value: { kind: 'previous_step_record' },
              },
              {
                field: customFieldKey(KIT_SEED_FIELD_IDS.takenBy),
                value: { kind: 'actor' },
              },
              {
                field: customFieldKey(KIT_SEED_FIELD_IDS.issuedDate),
                value: { kind: 'today' },
              },
            ],
            saveToField: customFieldKey(KIT_SEED_FIELD_IDS.bookRow),
            saveTarget: 'last_created_task',
          },
        ],
      },
    },
    {
      id: KIT_SEED_ACTION_IDS.transferWaybill,
      name: 'Передать по накладной',
      display: 'button',
      sortOrder: 1,
      form: {
        enabled: true,
        title: 'Передать по накладной',
        submitLabel: 'Оформить накладную',
        fields: [],
        comment: 'hidden',
      },
      rules: {
        deciders: [{ kind: 'project_viewers' }],
        conditions: [
          {
            kind: 'records',
            query: {
              subject: { kind: 'self' },
              where: [
                {
                  kind: 'field',
                  field: indicatorFieldKey(KIT_SEED_INDICATOR_IDS.issued),
                  op: 'filled',
                },
              ],
              quantifier: 'all',
            },
          },
        ],
        validators: [],
        steps: [
          {
            id: catalogUuid('node_kind.kit', 'step', 'add_waybill_row'),
            kind: 'add_registry_row',
            registryId: KIT_SEED_REGISTRY_IDS.waybills,
            form: true,
            writes: [
              {
                field: customFieldKey(KIT_SEED_FIELD_IDS.waybillKit),
                value: { kind: 'self_ref' },
              },
            ],
          },
        ],
      },
    },
  ],
};
