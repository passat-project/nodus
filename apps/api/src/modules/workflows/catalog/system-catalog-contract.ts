import {
  ancestorFieldKey,
  customFieldKey,
  indicatorFieldKey,
  SYSTEM_FIELD_IDS,
  type ProjectTypeForm,
  type TransitionForm,
} from '@nodus/contracts';

import type {
  CatalogProjectTypeDef,
  CatalogProjectWorkflowPatch,
  CatalogSavedViewDef,
} from './catalog-content.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  ASSIGNMENT_SEED_REGISTRY_IDS as R,
  ASSIGNMENT_SEED_VIEW_IDS as V,
  CONTRACT_SCHEME_KEYS as K,
  CONTRACT_SEED_EXISTING_IDS as E,
} from './system-catalog-assignments-ids.js';
import { CONTRACT_SCHEME_TEMPLATE } from './system-catalog-contract-scheme.js';
import { KIT_SEED_FIELD_IDS, KIT_SEED_INDICATOR_IDS as KI } from './system-catalog-kit-ids.js';

/**
 * Системный посев типа проекта «Договор», его маршрута и вкладок «Пульс» / «Выдачи» / «Сметы»
 * (#468, #38, #638, #469, ADR-0021 «засев один раз», ADR-0065):
 * - дерево папок: Стадии (ПД/А/С) → Позиции по генплану → Комплекты АР / КР / ИОС (по маркам СТБ 2255);
 * - широкая трёхстраничная стартовая форма с отдельными узлами дерева (`folder_node`) и шагом «Структура» (`folder_tree_preview`);
 * - 4 именованные роли (Ведущий АР/КР/ИОС, Сметный отдел);
 * - схема работ (`CONTRACT_SCHEME_TEMPLATE`);
 * - закреплённые вкладки «Пульс» (папки «Комплект» по зданиям), «Выдачи» (реестр) и «Сметы» (список);
 * - патч маршрута «Договор»: форма с «Составом проекта» и шаг `create_folders_from_tree`
 *   на кнопке «В проектирование» и действии «Дополнить состав».
 */

export const CONTRACT_PROJECT_TYPE_REVISION = 7;
export const CONTRACT_WORKFLOW_REVISION = 4;

const mark = (code: string) => `@dict_item:set-mark/${code}`;
const stage = (code: string) => `@dict_item:project-stage/${code}`;

/** Дерево папок типа проекта «Договор» (Стадии ПД/А/С → Позиции по генплану → Комплекты АР/КР/ИОС). */
export const CONTRACT_FOLDER_TREE_TEMPLATE = [
  {
    id: K.treeStage,
    parentId: null,
    kindId: E.stageNodeKind,
    name: 'Стадии',
    mode: 'list_values',
    presetFields: {},
    listFieldId: F.stageOption,
    allowedOptionIds: [stage('ПД'), stage('А'), stage('С')],
    defaultOptionIds: [stage('С')],
    sortOrder: 0,
  },
  {
    id: K.treeBuilding,
    parentId: K.treeStage,
    kindId: E.buildingNodeKind,
    name: 'Позиции по генплану',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: K.treeKitsAr,
    parentId: K.treeBuilding,
    kindId: E.kitNodeKind,
    name: 'Комплекты АР',
    mode: 'list_values',
    presetFields: {},
    listFieldId: E.markaField,
    allowedOptionIds: [mark('АР'), mark('АС'), mark('АИ')],
    defaultOptionIds: [mark('АР')],
    sortOrder: 0,
  },
  {
    id: K.treeKitsKr,
    parentId: K.treeBuilding,
    kindId: E.kitNodeKind,
    name: 'Комплекты КР',
    mode: 'list_values',
    presetFields: {},
    listFieldId: E.markaField,
    allowedOptionIds: [mark('КЖ'), mark('КМ'), mark('КД')],
    defaultOptionIds: [mark('КЖ')],
    sortOrder: 1,
  },
  {
    id: K.treeKitsIos,
    parentId: K.treeBuilding,
    kindId: E.kitNodeKind,
    name: 'Комплекты ИОС',
    mode: 'list_values',
    presetFields: {},
    listFieldId: E.markaField,
    allowedOptionIds: [mark('ОВ'), mark('ВК'), mark('ЭО'), mark('ЭМ'), mark('СС')],
    defaultOptionIds: [mark('ОВ')],
    sortOrder: 2,
  },
] as const;

/** Широкая трёхстраничная стартовая форма типа проекта «Договор» (#468):
 *  Шаг 1 «Основное» → Шаг 2 «Состав проекта» (отдельные узлы дерева) → Шаг 3 «Структура» (дерево с правкой). */
export const CONTRACT_TYPE_FORM: ProjectTypeForm = {
  windowWidth: 'wide',
  fields: [
    { fieldId: SYSTEM_FIELD_IDS.projectCode, state: 'required', width: 'half' },
    { fieldId: KIT_SEED_FIELD_IDS.projectInvNo, state: 'optional', width: 'half' },
    { fieldId: SYSTEM_FIELD_IDS.projectClient, state: 'optional', width: 'half' },
    { fieldId: F.hasEstimates, state: 'optional', width: 'half' },
    { kind: 'system', key: 'manager', width: 'half' },
    { kind: 'system', key: 'endDate', width: 'half' },
    { kind: 'system', key: 'assistants', width: 'half' },
    { kind: 'system', key: 'observers', width: 'half' },
    { kind: 'system', key: 'portfolio', width: 'half' },
    { kind: 'system', key: 'visibility', width: 'half' },
    { kind: 'system', key: 'description' },
    { kind: 'heading', id: 'dcontractroles', text: 'Роли проекта' },
    { fieldId: F.roleLeadAr, state: 'optional', width: 'half' },
    { fieldId: F.roleLeadKr, state: 'optional', width: 'half' },
    { fieldId: F.roleLeadIos, state: 'optional', width: 'half' },
    { fieldId: F.roleEstimator, state: 'optional', width: 'half' },
    { kind: 'page_break', id: 'dcontractpage1', text: 'Состав проекта' },
    { kind: 'folder_node', treeNodeId: K.treeStage, width: 'full', display: 'chips' },
    { kind: 'folder_node', treeNodeId: K.treeBuilding, width: 'full' },
    { kind: 'heading', id: 'dcontractkits', text: 'Проектные разделы' },
    { kind: 'folder_node', treeNodeId: K.treeKitsAr, width: 'full', display: 'short_chips' },
    { kind: 'folder_node', treeNodeId: K.treeKitsKr, width: 'full', display: 'short_chips' },
    { kind: 'folder_node', treeNodeId: K.treeKitsIos, width: 'full', display: 'short_chips' },
    { kind: 'page_break', id: 'dcontractpage2', text: 'Структура' },
    { kind: 'folder_tree_preview', id: 'dcontracttree' },
  ],
};

/** Форма окна кнопки «В проектирование» / действия «Дополнить состав» (#468, #38 п.16). */
const COMPOSITION_TRANSITION_FORM: TransitionForm = {
  enabled: true,
  windowWidth: 'wide',
  sections: [
    { kind: 'project_composition', label: 'Состав проекта' },
    { kind: 'page_break', id: 'dcontracttrtree', label: 'Структура' },
    { kind: 'folder_tree_preview', label: 'Дерево структуры' },
    { kind: 'page_break', id: 'dcontracttrworks', label: 'Исполнители' },
    { kind: 'starter_works', label: 'Стартовые работы' },
  ],
};

/** Системные сохранённые списки посева #638 / #469 (вкладки «Сметы» и «Пульс»). */
export const CONTRACT_SAVED_VIEWS: readonly CatalogSavedViewDef[] = [
  {
    id: V.estimates,
    name: 'Сметы',
    entity: 'task',
    typeId: E.contractProjectType,
    filter: [
      {
        kind: 'type_in',
        typeIds: ['@type:estimator_assignment', '@type:estimate'],
      },
    ],
    sort: [{ field: 'createdAt', dir: 'desc' }],
    group: { field: 'folder' },
    totals: [{ fn: 'count' }],
    columns: [
      { field: 'title' },
      { field: 'type' },
      { field: 'stage' },
      { field: 'assignee' },
      { field: 'folder' },
      { field: 'project' },
      { field: 'deadline' },
    ],
  },
  {
    id: V.pulse,
    name: 'Пульс',
    entity: 'folder',
    typeId: E.contractProjectType,
    filter: [{ kind: 'type_is', typeId: E.kitNodeKind }],
    sort: [],
    group: { field: ancestorFieldKey(E.buildingNodeKind) },
    totals: [
      { fn: 'count' },
      { fn: 'filled', field: indicatorFieldKey(KI.issued) },
      { fn: 'sum', field: indicatorFieldKey(KI.totalHours) },
    ],
    columns: [
      { field: 'name' },
      { field: customFieldKey(E.markaField) },
      { field: indicatorFieldKey(KI.mainWork) },
      { field: indicatorFieldKey(KI.issued) },
      { field: indicatorFieldKey(KI.lastWaybill) },
      { field: indicatorFieldKey(KI.currentFile) },
      { field: indicatorFieldKey(KI.totalHours) },
    ],
  },
];

/** Патч маршрута «Договор»: шаг `create_folders_from_tree` и действие «Дополнить состав». */
export const CONTRACT_WORKFLOW_PATCHES: readonly CatalogProjectWorkflowPatch[] = [
  {
    workflowCode: 'project.contract',
    revision: CONTRACT_WORKFLOW_REVISION,
    transitionPatches: [
      {
        code: 'start_design',
        form: COMPOSITION_TRANSITION_FORM,
        steps: [{ kind: 'create_folders_from_tree' }],
      },
    ],
    actions: [
      {
        code: 'add_composition',
        name: 'Дополнить состав',
        stage: 'design',
        display: 'button',
        rules: { conditions: [{ kind: 'role_in', roles: ['manager', 'assistant'] }] },
        form: COMPOSITION_TRANSITION_FORM,
        steps: [{ kind: 'create_folders_from_tree' }],
      },
    ],
  },
];

/** Системный посев типа проекта «Договор» («засев один раз», ADR-0021). */
export const CONTRACT_PROJECT_TYPES: readonly CatalogProjectTypeDef[] = [
  {
    code: 'contract',
    revision: CONTRACT_PROJECT_TYPE_REVISION,
    fieldIds: [
      SYSTEM_FIELD_IDS.projectCode,
      SYSTEM_FIELD_IDS.projectClient,
      KIT_SEED_FIELD_IDS.projectInvNo,
      F.hasEstimates,
      F.roleLeadAr,
      F.roleLeadKr,
      F.roleLeadIos,
      F.roleEstimator,
    ],
    form: CONTRACT_TYPE_FORM,
    kindIds: [E.stageNodeKind, E.buildingNodeKind, E.kitNodeKind],
    folderTree: CONTRACT_FOLDER_TREE_TEMPLATE,
    roles: [
      {
        id: F.roleLeadAr,
        fieldId: F.roleLeadAr,
        name: 'Ведущий АР',
        source: { kind: 'none' },
        showInForm: true,
      },
      {
        id: F.roleLeadKr,
        fieldId: F.roleLeadKr,
        name: 'Ведущий КР',
        source: { kind: 'none' },
        showInForm: true,
      },
      {
        id: F.roleLeadIos,
        fieldId: F.roleLeadIos,
        name: 'Ведущий ИОС',
        source: { kind: 'none' },
        showInForm: true,
      },
      {
        id: F.roleEstimator,
        fieldId: F.roleEstimator,
        name: 'Сметный отдел',
        source: { kind: 'none' },
        showInForm: true,
      },
    ],
    scheme: CONTRACT_SCHEME_TEMPLATE,
    defaultTabs: [
      {
        id: 'contract-pulse',
        title: 'Пульс',
        source: { kind: 'saved_view', viewId: V.pulse, scope: 'project' },
      },
      {
        id: 'contract-assignment-issues',
        title: 'Выдачи',
        source: { kind: 'registry', registryId: R.issues, scope: 'project' },
      },
      {
        id: 'contract-estimates',
        title: 'Сметы',
        source: { kind: 'saved_view', viewId: V.estimates, scope: 'project' },
      },
    ],
  },
];
