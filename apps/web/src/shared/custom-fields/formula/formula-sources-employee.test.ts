import type { CustomFieldDefinition, NodeKind } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { formulaSourceGroups } from './formula-sources.js';

/** Тесты режимов `typeDefault` и источников сотрудника (`employeeCard`, `current_user`, `ref user`, #632, #814, #1808). */

const STAMP = '2026-11-01T00:00:00.000Z';
const TASK_HOST_ID = '21000000-0000-4000-8000-0000000000t1';
const NODE_HOST_ID = '44000000-0000-4000-8000-0000000000n1';
const KIND_BUILDING = '44000000-0000-4000-8000-0000000000b1';
const KIND_SECTION = '44000000-0000-4000-8000-0000000000b2';

let seq = 0;
/** Фабрика тестового определения пользовательского атрибута. */
function def(
  id: string,
  name: string,
  extra: Partial<Pick<CustomFieldDefinition, 'type' | 'isCompany'>> & {
    processTypeIds?: string[];
    projectTypeIds?: string[];
    nodeKindIds?: string[];
    employeeCard?: boolean;
  } = {},
): CustomFieldDefinition {
  seq += 1;
  return {
    id,
    number: seq,
    type: extra.type ?? 'number',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: extra.isCompany ?? false,
    companyValue: null,
    bindings: {
      processTypeIds: extra.processTypeIds ?? [],
      projectTypeIds: extra.projectTypeIds ?? [],
      nodeKindIds: extra.nodeKindIds ?? [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: extra.employeeCard ?? false,
    },
    sortOrder: seq,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** Фабрика тестового вида папки структуры проекта. */
const kind = (id: string, name: string): NodeKind => ({
  id,
  name,
  icon: 'layers',
  color: 'amber',
  archivedAt: null,
  form: { fields: [] },
});

const KINDS = [kind(KIND_BUILDING, 'Здание по генплану'), kind(KIND_SECTION, 'Раздел')];
const SELF_A = def('a0000000-0000-4000-8000-000000000001', 'Номер комплекта');
const SELF_REF = def('a0000000-0000-4000-8000-000000000002', 'Задача-источник', { type: 'task' });
const PROJECT_FIELD = def('a0000000-0000-4000-8000-000000000003', 'Шифр', {
  projectTypeIds: ['41000000-0000-4000-8000-0000000000p2'],
});
const FOLDER_FIELD = def('a0000000-0000-4000-8000-000000000004', '№ по ГП', {
  nodeKindIds: [KIND_BUILDING],
});
const ALL = [SELF_A, SELF_REF, PROJECT_FIELD, FOLDER_FIELD];

type Groups = ReturnType<typeof formulaSourceGroups>;
type GroupsArgs = Parameters<typeof formulaSourceGroups>[0];

/** Дефолтный вызов для задачи (родитель и проект есть) + переопределения. */
const taskGroups = (overrides: Partial<GroupsArgs> = {}): Groups =>
  formulaSourceGroups({
    host: { kind: 'task', id: TASK_HOST_ID },
    ownDefinitions: [SELF_A],
    allDefinitions: ALL,
    kinds: KINDS,
    hasParent: true,
    hasProject: true,
    ...overrides,
  });

/** Находит группу источников по ключу. */
const group = (groups: Groups, key: string) => groups.find((entry) => entry.key === key);

/** Приводит элемент узла к листу с типом источника. */
const leafOf = (item: { leaf?: unknown }) =>
  item.leaf as {
    definition?: CustomFieldDefinition;
    source: { kind: string };
    system?: { entity: string; key: string };
  };

/** Выбирает только листовые элементы из списка узлов. */
const leavesOf = (items: readonly { leaf?: unknown }[]) =>
  items.filter((item) => item.leaf).map(leafOf);

describe('formulaSourceGroups: типовое умолчание без выборок (#632, Р6)', () => {
  it('typeDefault: связанные записи исчезают, «цепочка папок» вырезается из видов', () => {
    const groups = taskGroups({ typeDefault: true });
    expect(group(groups, 'related')).toBeUndefined();
    const building = group(groups, 'folders')!.items[0]!;
    expect(building.children!.some((child) => child.key === `folder-chain:${KIND_BUILDING}`)).toBe(
      false,
    );
    expect(
      building.children!.some(
        (child) => child.leaf && leafOf(child).definition?.id === FOLDER_FIELD.id,
      ),
    ).toBe(true);
  });

  it('typeDefault: вид без своих атрибутов жив — системные поля папки остаются', () => {
    const groups = taskGroups({ kinds: [kind(KIND_SECTION, 'Раздел')], typeDefault: true });
    const section = group(groups, 'folders')!.items[0]!;
    expect(section.label).toBe('Раздел');
    expect(
      section.children!.some((child) => child.leaf && leafOf(child).system?.entity === 'node'),
    ).toBe(true);
  });
});

describe('formulaSourceGroups: сотрудник и employeeCard-атрибуты (#814, #1808 Р1/Р2)', () => {
  it('employee-only атрибут попадает в группу «Сотрудник», но НЕ в группы записи (self/parent/project/ref)', () => {
    const employee = def('a0000000-0000-4000-8000-00000000000e', 'Юридическая должность', {
      employeeCard: true,
    });
    const groups = taskGroups({ allDefinitions: [...ALL, employee] });
    const nonEmployee = groups.filter((entry) => entry.key !== 'employee');
    expect(JSON.stringify(nonEmployee)).not.toContain(employee.id);
    const empGroup = group(groups, 'employee')!;
    expect(empGroup.items.map((item) => item.key)).toEqual([
      'employee:record_user:creator',
      'employee:record_user:assignee',
    ]);
    const creatorLeaves = leavesOf(empGroup.items[0]!.children!);
    expect(creatorLeaves.find((leaf) => leaf.definition?.id === employee.id)?.source).toEqual({
      kind: 'record_user',
      role: 'creator',
    });
    expect(creatorLeaves.find((leaf) => leaf.system?.key === 'workRate')?.source).toEqual({
      kind: 'record_user',
      role: 'creator',
    });
  });

  it('allowCurrentUser добавляет «Текущий пользователь» в группу «Сотрудник» (даже для папки)', () => {
    const taskWithCur = taskGroups({ allowCurrentUser: true });
    const empItems = group(taskWithCur, 'employee')!.items;
    expect(empItems[0]!.key).toBe('employee:current_user');
    const curLeaves = leavesOf(empItems[0]!.children!);
    expect(curLeaves.find((leaf) => leaf.system?.key === 'roles')?.source).toEqual({
      kind: 'current_user',
    });

    const nodeWithCur = formulaSourceGroups({
      host: { kind: 'node', id: NODE_HOST_ID },
      ownDefinitions: [FOLDER_FIELD],
      allDefinitions: ALL,
      kinds: KINDS,
      hasParent: false,
      hasProject: true,
      allowCurrentUser: true,
    });
    expect(group(nodeWithCur, 'employee')!.items.map((item) => item.key)).toEqual([
      'employee:current_user',
    ]);
  });

  it('ссылочный атрибут типа user раскрывает профиль сотрудника и employeeCard-атрибуты', () => {
    const userRef = def('a0000000-0000-4000-8000-000000000011', 'Проверяющий', { type: 'user' });
    const employeeField = def('a0000000-0000-4000-8000-000000000012', 'Табельный номер', {
      employeeCard: true,
    });
    const groups = taskGroups({
      ownDefinitions: [SELF_A, userRef],
      allDefinitions: [...ALL, userRef, employeeField],
    });
    const refUser = group(groups, 'ref')!.items.find(
      (item) => item.key === `ref:${userRef.number}`,
    );
    expect(refUser).toBeTruthy();
    const leaves = leavesOf(refUser!.children!);
    expect(
      leaves.find((leaf) => leaf.system?.entity === 'employee' && leaf.system?.key === 'workRate'),
    ).toBeTruthy();
    expect(leaves.find((leaf) => leaf.definition?.id === employeeField.id)?.source).toEqual({
      kind: 'ref_field',
      field: userRef.number,
    });
    // Обычные не-employeeCard атрибуты в user-ссылке не показываются.
    expect(leaves.find((leaf) => leaf.definition?.id === SELF_A.id)).toBeUndefined();
  });

  it('карточка сотрудника + тип задачи — атрибут доступен и в «Сотруднике», и в формулах записи', () => {
    const combined = def('a0000000-0000-4000-8000-00000000000f', 'Договор и карточка', {
      employeeCard: true,
      processTypeIds: ['t-1'],
    });
    const groups = taskGroups({ allDefinitions: [...ALL, combined] });
    expect(JSON.stringify(group(groups, 'employee'))).toContain(combined.id);
    expect(JSON.stringify(group(groups, 'parent'))).toContain(combined.id);
  });

  it('множественное ссылочное поле (multiple: true) не попадает в ветку «По ссылке» (#1808 Р3)', () => {
    const multiProject: CustomFieldDefinition = {
      ...def('a0000000-0000-4000-8000-000000000010', 'Проекты переработки', { type: 'project' }),
      settings: { multiple: true },
    };
    const groups = taskGroups({
      ownDefinitions: [SELF_A, SELF_REF, multiProject],
      allDefinitions: [...ALL, multiProject],
    });
    const refItems = group(groups, 'ref')!.items;
    expect(refItems.some((item) => item.key === `ref:${SELF_REF.number}`)).toBe(true);
    expect(refItems.some((item) => item.key === `ref:${multiProject.number}`)).toBe(false);
  });
});
