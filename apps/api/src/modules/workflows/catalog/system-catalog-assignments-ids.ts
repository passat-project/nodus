/**
 * Детерминированные UUID системного посева #638 «Задания смежникам и сметчикам»
 * и полного посева типа проекта «Договор» (ADR-0021 «засев один раз», ADR-0065).
 * Используются ТОЛЬКО в файлах системного каталога посева, сидах и тестах посева —
 * код ядра на эти идентификаторы НЕ ссылается (I15).
 */

/** Существующие системные UUID видов папок, типов проектов и переходов из предыдущих миграций. */
export const CONTRACT_SEED_EXISTING_IDS = {
  /** Тип проекта «Договор». */
  contractProjectType: '11111111-1111-4111-8111-111111111111',
  /** Тип проекта «Тема». */
  topicProjectType: '22222222-2222-4222-8222-222222222222',
  /** Вид папки «Стадия» (`20261108000000_project_structure`). */
  stageNodeKind: '33333333-3333-4333-8333-333333333301',
  /** Вид папки «Здание по генплану» (`20261108000000_project_structure`). */
  buildingNodeKind: '33333333-3333-4333-8333-333333333304',
  /** Вид папки «Комплект» (`20261109120000_node_kinds_config`). */
  kitNodeKind: '33333333-3333-4333-8333-333333333307',
  /** Атрибут папки «Марка» (`20261109120000_node_kinds_config`). */
  markaField: '35560000-0000-4000-8000-000000000001',
  /** Переход маршрута «Договор» «На экспертизу» (`20261213100000_project_workflows`). */
  contractToExpertiseTransition: '51000000-0000-4000-8200-000000000002',
} as const;

/** Реестры посева #638. */
export const ASSIGNMENT_SEED_REGISTRY_IDS = {
  /** Реестр «Выдачи заданий». */
  issues: '63800000-0000-4000-8200-000000000001',
} as const;

/** Справочники посева #638. */
export const ASSIGNMENT_SEED_DICT_IDS = {
  issueKind: '63800000-0000-4000-8400-000000000001',
  issueState: '63800000-0000-4000-8400-000000000002',
} as const;

/** Детерминированные UUID сохранённых списков (`saved_views`) посева #638. */
export const ASSIGNMENT_SEED_VIEW_IDS = {
  /** Закреплённая вкладка-список «Сметы» (задачи «Задание сметчикам» и «Смета»). */
  estimates: '63800000-0000-4000-8700-000000000001',
} as const;

/** Портальные атрибуты посева #638 (синхронизированы с миграцией `20261217100000_seed_assignments_and_contract`). */
export const ASSIGNMENT_SEED_FIELD_IDS = {
  // Атрибуты и роли типа проекта «Договор»
  hasEstimates: '63800000-0000-4000-8000-000000000001',
  roleLeadAr: '63800000-0000-4000-8000-000000000002',
  roleLeadKr: '63800000-0000-4000-8000-000000000003',
  roleLeadIos: '63800000-0000-4000-8000-000000000004',
  roleEstimator: '63800000-0000-4000-8000-000000000005',
  // Атрибуты типов задач «Задание смежнику» и «Задание сметчикам»
  targetKit: '63800000-0000-4000-8000-000000000010',
  recipient: '63800000-0000-4000-8000-000000000011',
  filePaths: '63800000-0000-4000-8000-000000000012',
  whatChanged: '63800000-0000-4000-8000-000000000013',
  issueKind: '63800000-0000-4000-8000-000000000014',
  version: '63800000-0000-4000-8000-000000000015',
  lastIssueRow: '63800000-0000-4000-8000-000000000016',
  rejectReason: '63800000-0000-4000-8000-000000000017',
  // Колонки реестра «Выдачи заданий»
  rowTask: '63800000-0000-4000-8000-000000000020',
  rowVersion: '63800000-0000-4000-8000-000000000021',
  rowState: '63800000-0000-4000-8000-000000000022',
  rowDecidedBy: '63800000-0000-4000-8000-000000000023',
  rowDecidedAt: '63800000-0000-4000-8000-000000000024',
  rowRejectReason: '63800000-0000-4000-8000-000000000025',
  rowIssueKind: '63800000-0000-4000-8000-000000000026',
  rowWhatChanged: '63800000-0000-4000-8000-000000000027',
} as const;

/** Стабильные ключи узлов дерева папок и областей схемы «Договора». */
export const CONTRACT_SCHEME_KEYS = {
  treeStage: 'contract_stage',
  treeBuilding: 'contract_building',
  treeKitsAr: 'contract_kits_ar',
  treeKitsKr: 'contract_kits_kr',
  treeKitsIos: 'contract_kits_ios',
  areaAr: 'area_ar',
  areaKr: 'area_kr',
  areaIos: 'area_ios',
  cardKitAr: 'card_kit_ar',
  cardKitKr: 'card_kit_kr',
  cardKitIos: 'card_kit_ios',
  cardChgAr: 'card_chg_ar',
  cardChgKr: 'card_chg_kr',
  cardChgIos: 'card_chg_ios',
  cardAdjAr: 'card_adj_ar',
  cardAdjKr: 'card_adj_kr',
  cardAdjIos: 'card_adj_ios',
  cardEstAr: 'card_est_ar',
  cardEstKr: 'card_est_kr',
  cardEstIos: 'card_est_ios',
} as const;
