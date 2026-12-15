import type {
  CustomFieldDefinition,
  NodeKind,
  ProjectNode,
  ProjectStructureResponse,
  ProjectType,
  TaskListItem,
} from '@nodus/contracts';

/**
 * Тестовые фикстуры и фабрики для проверки фильтра по атрибутам
 * во вкладке «Структура» проекта (#467, #631).
 */

/** Нулевой роллап показателей узла структуры. */
export const ZERO_ROLLUP = {
  taskCount: 0,
  doneCount: 0,
  plannedMinutes: 0,
  spentMinutes: 0,
  nearestDeadline: null,
  latestDeadline: null,
} as const;

/** Создаёт описание вида папки структуры. */
export function makeNodeKind(
  id: string,
  name: string,
  icon: NodeKind['icon'],
  color: NodeKind['color'],
): NodeKind {
  return { id, name, icon, color, archivedAt: null, form: { fields: [] } };
}

/** Вид корневой папки «Здание по генплану». */
export const BUILDING_KIND = makeNodeKind(
  '44000000-0000-4000-8000-000000000004',
  'Здание по генплану',
  'building',
  'sky',
);

/** Вид вложенной папки «Раздел». */
export const SECTION_KIND = makeNodeKind(
  '44000000-0000-4000-8000-000000000005',
  'Раздел',
  'listTree',
  'pink',
);

/** Полный список видов папок для тестов. */
export const TEST_NODE_KINDS = [BUILDING_KIND, SECTION_KIND];

/** Создаёт узел дерева структуры проекта. */
export function makeProjectNode(
  id: string,
  parentId: string | null,
  name: string,
  customFields: ProjectNode['customFields'],
): ProjectNode {
  return {
    id,
    parentId,
    kindId: parentId ? SECTION_KIND.id : BUILDING_KIND.id,
    name,
    code: null,
    customFields,
    rollup: ZERO_ROLLUP,
    createdAt: '2026-10-01T00:00:00.000Z',
  };
}

const TEST_TASK_TYPE = {
  id: '31000000-0000-4000-8000-000000000001',
  code: 'std',
  name: 'Стандартный',
  category: 'task',
  icon: 'square-check',
  color: 'teal',
} as const;

const TEST_TASK_STAGE = {
  id: '32000000-0000-4000-8000-000000000001',
  name: 'В работе',
  order: 0,
  systemState: 'active',
  color: 'info',
  outcome: null,
} as const;

/** Создаёт элемент списка задач для тестов структуры проекта. */
export function makeStructureTask(
  id: string,
  number: number,
  title: string,
  nodeId: string | null,
  projectId: string,
  meId: string,
): TaskListItem {
  const user = { id: meId, displayName: 'Клевантович А.', avatarUrl: null };
  return {
    id,
    number,
    title,
    type: TEST_TASK_TYPE,
    stage: TEST_TASK_STAGE,
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: user,
    assignee: user,
    participants: [],
    project: { id: projectId, code: '22-01', name: 'Главный корпус', color: 'blue' },
    parentId: null,
    nodeId,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-11-01T09:00:00.000Z',
  };
}

/** Создаёт структуру дерева: «Здание 1» (с примечанием «Фасад — навесной») → «Раздел АР». */
export function makeTreeStructure(
  b1Id: string,
  arId: string,
  noteId: string,
): ProjectStructureResponse {
  return {
    nodes: [
      makeProjectNode(b1Id, null, 'Здание 1', { [noteId]: 'Фасад — навесной' }),
      makeProjectNode(arId, b1Id, 'Раздел АР', {}),
    ],
    kinds: TEST_NODE_KINDS,
    customFieldRefs: [],
  };
}

/** Создаёт массив типов проектов для тестов. */
export function makeTestProjectTypes(typeId: string): ProjectType[] {
  return [
    {
      id: typeId,
      name: 'Договор',
      workflowId: '51000000-0000-4000-8000-000000000001',
      icon: 'file-text',
      color: 'blue',
      kindIds: null,
      archivedAt: null,
      form: { fields: [] },
    },
  ];
}

/** Создаёт текстовый атрибут, привязанный ко всем тестовым видам папок. */
export function makeNodeFieldDefinition(id: string, name: string): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type: 'text',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: TEST_NODE_KINDS.map((k) => k.id),
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}
