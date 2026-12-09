import { customFieldKey } from '@nodus/contracts';

import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  CONTRACT_SCHEME_KEYS as K,
  CONTRACT_SEED_EXISTING_IDS as E,
} from './system-catalog-assignments-ids.js';

/**
 * Схема работ системного посева типа проекта «Договор» (#38, #638, ADR-0065):
 * - 3 области папок по группам марок комплектов (АР, КР, ИОС);
 * - при переходе проекта в статус «Проектирование» (и при добавлении комплектов в этом статусе)
 *   автоматически создаётся «Разработка комплекта» в каждой области;
 * - в каждой области: «Разработка комплекта», ручное «Изменение»,
 *   «Задание смежнику» (по кнопке «Передать задания смежникам» с предвыбором других областей),
 *   «Задание сметчикам» (связь «сама» после «Выдано в печать» с условием «Сметная документация = да»);
 * - веха «На экспертизу» (`autoApply: true`) со связями от основных работ комплектов.
 * Все плейсхолдеры (`@type:`, `@stage:`, `@action:`) резолвятся при посеве в `CatalogBootstrap`.
 */

const HAS_ESTIMATES_CONDITION = {
  kind: 'records',
  query: {
    subject: { kind: 'self' },
    where: [{ kind: 'field', field: customFieldKey(F.hasEstimates), op: 'eq', value: true }],
    quantifier: 'all',
  },
} as const;

const FOLDER_NAME_NODE = {
  kind: 'system',
  source: { kind: 'folder_nearest', kindId: E.kitNodeKind },
  entity: 'node',
  key: 'name',
  name: 'Комплект',
} as const;

/** Конфигурация одной дисциплинарной области комплектов в схеме «Договора». */
interface DisciplineAreaSpec {
  areaId: string;
  treeNodeId: string;
  kitCardId: string;
  chgCardId: string;
  adjCardId: string;
  estCardId: string;
  leadRoleFieldId: string;
  otherAreaIds: readonly string[];
  x: number;
  suffix: string;
  /** Порт снизу статуса «Проектирование» и «Экспертиза» для аккуратного разноса стрелок. */
  stageHandle: 'b1' | 'b2' | 'b3';
}

const DISCIPLINES: readonly DisciplineAreaSpec[] = [
  {
    areaId: K.areaAr,
    treeNodeId: K.treeKitsAr,
    kitCardId: K.cardKitAr,
    chgCardId: K.cardChgAr,
    adjCardId: K.cardAdjAr,
    estCardId: K.cardEstAr,
    leadRoleFieldId: F.roleLeadAr,
    otherAreaIds: [K.areaKr, K.areaIos],
    x: 40,
    suffix: 'АР',
    stageHandle: 'b1',
  },
  {
    areaId: K.areaKr,
    treeNodeId: K.treeKitsKr,
    kitCardId: K.cardKitKr,
    chgCardId: K.cardChgKr,
    adjCardId: K.cardAdjKr,
    estCardId: K.cardEstKr,
    leadRoleFieldId: F.roleLeadKr,
    otherAreaIds: [K.areaAr, K.areaIos],
    x: 420,
    suffix: 'КР',
    stageHandle: 'b2',
  },
  {
    areaId: K.areaIos,
    treeNodeId: K.treeKitsIos,
    kitCardId: K.cardKitIos,
    chgCardId: K.cardChgIos,
    adjCardId: K.cardAdjIos,
    estCardId: K.cardEstIos,
    leadRoleFieldId: F.roleLeadIos,
    otherAreaIds: [K.areaAr, K.areaKr],
    x: 800,
    suffix: 'ИОС',
    stageHandle: 'b3',
  },
];

/** Собирает полный документ схемы «Договора» с плейсхолдерами для резолва в `CatalogBootstrap`. */
export const CONTRACT_SCHEME_TEMPLATE = {
  areas: DISCIPLINES.map((d) => ({
    id: d.areaId,
    treeNodeId: d.treeNodeId,
    condition: null,
    collapsed: false,
    position: { x: d.x, y: 220 },
    width: 288,
    height: 610,
  })),
  cards: DISCIPLINES.flatMap((d) => [
    {
      id: d.kitCardId,
      areaId: d.areaId,
      typeId: '@type:kit',
      name: `Разработка комплекта ${d.suffix}`,
      title: {
        kind: 'op',
        op: 'concat',
        args: [{ kind: 'literal', value: 'Разработка ' }, FOLDER_NAME_NODE],
      },
      description: null,
      fields: [],
      deadline: { kind: 'none' },
      assignee: { kind: 'project_type_role', fieldId: d.leadRoleFieldId },
      createdBy: 'scheme',
      quantity: { kind: 'single' },
      place: 'area_folder',
      joinMode: 'all',
      condition: null,
      enabled: true,
      portsCollapsed: true,
      position: { x: 24, y: 60 },
    },
    {
      id: d.chgCardId,
      areaId: d.areaId,
      typeId: '@type:chg',
      name: `Изменение ${d.suffix}`,
      title: {
        kind: 'op',
        op: 'concat',
        args: [{ kind: 'literal', value: 'Изменение ' }, FOLDER_NAME_NODE],
      },
      description: null,
      fields: [],
      deadline: { kind: 'none' },
      assignee: { kind: 'ask' },
      createdBy: 'human',
      quantity: { kind: 'single' },
      place: 'area_folder',
      joinMode: 'all',
      condition: null,
      enabled: true,
      portsCollapsed: true,
      position: { x: 24, y: 196 },
    },
    {
      id: d.adjCardId,
      areaId: d.areaId,
      typeId: '@type:adjacent_assignment',
      name: `Задание смежнику (${d.suffix})`,
      title: {
        kind: 'op',
        op: 'concat',
        args: [{ kind: 'literal', value: 'Задание от ' }, FOLDER_NAME_NODE],
      },
      description: null,
      fields: [],
      deadline: { kind: 'none' },
      assignee: { kind: 'ask' },
      createdBy: 'scheme',
      quantity: {
        kind: 'per_pick',
        source: 'scheme_areas',
        // Разрешаем выдачу как в другие дисциплинарные области, так и соседям своей группы
        // в том же корпусе (например, ОВ1 → ВК1/ЭО1 внутри ИОС); по умолчанию отмечены другие области.
        areaIds: [...d.otherAreaIds, d.areaId],
        defaultAreaIds: [...d.otherAreaIds],
        reusePreviousOnRepeat: true,
        untilClosed: true,
        targetFolderField: customFieldKey(F.targetKit),
        recipientField: customFieldKey(F.recipient),
        assignToPicked: true,
      },
      place: 'source_subtask',
      joinMode: 'each',
      condition: null,
      enabled: true,
      portsCollapsed: true,
      position: { x: 24, y: 332 },
    },
    {
      id: d.estCardId,
      areaId: d.areaId,
      typeId: '@type:estimator_assignment',
      name: `Задание сметчикам (${d.suffix})`,
      title: {
        kind: 'op',
        op: 'concat',
        args: [{ kind: 'literal', value: 'Задание сметчикам — ' }, FOLDER_NAME_NODE],
      },
      description: null,
      fields: [],
      deadline: { kind: 'none' },
      assignee: { kind: 'project_type_role', fieldId: F.roleEstimator },
      createdBy: 'scheme',
      quantity: { kind: 'single' },
      place: 'area_folder',
      joinMode: 'each',
      condition: HAS_ESTIMATES_CONDITION,
      enabled: true,
      portsCollapsed: true,
      position: { x: 24, y: 468 },
    },
  ]),
  edges: [
    ...DISCIPLINES.flatMap((d) => [
      {
        id: `edge_design_kit_${d.areaId}`,
        mode: 'auto',
        source: {
          kind: 'project_stage',
          stageId: '@stage:project.contract/design',
        },
        target: { kind: 'card', cardId: d.kitCardId },
        sourceHandle: d.stageHandle,
        enabled: true,
      },
      {
        id: `edge_kit_adj_${d.areaId}`,
        mode: 'by_button',
        source: {
          kind: 'card',
          cardId: d.kitCardId,
          trigger: 'action',
          actionId: '@action:task.kit/send_adjacent_assignments',
        },
        target: { kind: 'card', cardId: d.adjCardId },
        enabled: true,
      },
      {
        id: `edge_chg_adj_${d.areaId}`,
        mode: 'by_button',
        source: {
          kind: 'card',
          cardId: d.chgCardId,
          trigger: 'action',
          actionId: '@action:task.chg/send_adjacent_assignments',
        },
        target: { kind: 'card', cardId: d.adjCardId },
        enabled: true,
      },
      {
        id: `edge_kit_est_${d.areaId}`,
        mode: 'auto',
        source: {
          kind: 'card',
          cardId: d.kitCardId,
          trigger: 'stage_reached',
          stageId: '@stage:task.kit/sent_to_print',
        },
        target: { kind: 'card', cardId: d.estCardId },
        enabled: true,
      },
      {
        id: `edge_chg_est_${d.areaId}`,
        mode: 'auto',
        source: {
          kind: 'card',
          cardId: d.chgCardId,
          trigger: 'stage_reached',
          stageId: '@stage:task.chg/sent_to_print',
        },
        target: { kind: 'card', cardId: d.estCardId },
        enabled: true,
      },
      {
        id: `edge_kit_exp_${d.areaId}`,
        mode: 'auto',
        source: {
          kind: 'card',
          cardId: d.kitCardId,
          trigger: 'stage_at_least',
          stageId: '@stage:task.kit/sent_to_print',
        },
        target: {
          kind: 'project_transition',
          transitionId: '@transition:project.contract/to_expertise',
        },
        targetHandle: d.stageHandle,
        enabled: true,
      },
    ]),
  ],
  milestones: [
    {
      transitionId: '@transition:project.contract/to_expertise',
      autoApply: true,
    },
  ],
} as const;
