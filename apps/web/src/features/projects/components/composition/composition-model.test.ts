import { describe, expect, it } from 'vitest';
import {
  projectCompositionInputSchema,
  type ProjectFolderTree,
  type ProjectNode,
} from '@nodus/contracts';

import {
  buildCompositionPreview,
  initCompositionSelection,
  previewToCompositionInput,
} from './composition-model.js';

const K_STAGE = '00000000-0000-4000-8000-000000000001';
const K_GROUP = '00000000-0000-4000-8000-000000000002';
const K_LEAF = '00000000-0000-4000-8000-000000000003';
const F_LIST = '00000000-0000-4000-8000-000000000010';
const OPT_A = '00000000-0000-4000-8000-000000000021';
const OPT_B = '00000000-0000-4000-8000-000000000022';

const TREE: ProjectFolderTree = [
  {
    id: 't_always',
    parentId: null,
    kindId: K_STAGE,
    name: 'Общее',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 't_stage',
    parentId: null,
    kindId: K_STAGE,
    name: 'Этап 1',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 1,
  },
  {
    id: 't_group',
    parentId: 't_stage',
    kindId: K_GROUP,
    name: 'Разделы',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 't_leaf',
    parentId: 't_group',
    kindId: K_LEAF,
    name: 'Элементы',
    mode: 'list_values',
    listFieldId: F_LIST,
    defaultOptionIds: [OPT_A],
    presetFields: {},
    sortOrder: 0,
  },
];

const LABELS = new Map<string, string>([
  [OPT_A, 'Элемент А'],
  [OPT_B, 'Элемент Б'],
]);

function makeExisting(overrides: Partial<ProjectNode> & { id: string; name: string }): ProjectNode {
  return {
    parentId: null,
    kindId: K_STAGE,
    treeNodeId: null,
    code: null,
    customFields: {},
    rollup: {
      taskCount: 0,
      doneCount: 0,
      plannedMinutes: 0,
      spentMinutes: 0,
      nearestDeadline: null,
      latestDeadline: null,
    },
    createdAt: '2026-12-08T10:00:00.000Z',
    ...overrides,
  };
}

describe('composition-model', () => {
  it('инициализирует defaultOptionIds и разворачивает 4 режима в предпросмотр', () => {
    const selection = initCompositionSelection(TREE);
    expect(selection.listValues['t_leaf']).toEqual([OPT_A]);

    const preview = buildCompositionPreview({
      folderTree: TREE,
      selection: {
        ...selection,
        checked: { t_stage: true },
        rows: {
          t_group: [
            { id: 'r1', name: 'Блок 1', customFields: {} },
            { id: 'r2', name: 'Блок 2', customFields: {} },
          ],
        },
        listValues: { t_leaf: [OPT_A, OPT_B] },
      },
      existingNodes: [],
      optionLabels: LABELS,
    });

    // Общее (always) + Этап 1 + 2 блока + по 2 листа в каждом блоке = 8 папок
    expect(preview).toHaveLength(8);
    expect(preview.map((p) => [p.name, p.depth, p.isAlways])).toEqual([
      ['Общее', 0, true],
      ['Этап 1', 0, false],
      ['Блок 1', 1, false],
      ['Элемент А', 2, false],
      ['Элемент Б', 2, false],
      ['Блок 2', 1, false],
      ['Элемент А', 2, false],
      ['Элемент Б', 2, false],
    ]);

    const input = previewToCompositionInput(preview);
    expect(input.folders).toHaveLength(8);
    expect(input.folders[3]?.customFields?.[F_LIST]).toBe(OPT_A);
    expect(input.folders[3]?.optionId).toBe(OPT_A);
    // Все tempId и parentTempId укладываются в контрактный лимит max(64) даже на 3 уровнях с UUID.
    expect(projectCompositionInputSchema.safeParse(input).success).toBe(true);
    expect(input.folders.every((f) => f.tempId.length <= 16)).toBe(true);
  });

  it('помечает существующие папки «уже есть», сохраняет extra под db-родителем и проходит контрактную схему', () => {
    const EXISTING_ALWAYS_ID = '00000000-0000-4000-8000-000000000101';
    const EXISTING_STAGE_ID = '00000000-0000-4000-8000-000000000102';
    const EXISTING_B1_ID = '00000000-0000-4000-8000-000000000103';
    const EXISTING_OPT_A_ID = '00000000-0000-4000-8000-000000000104';
    const existing: ProjectNode[] = [
      makeExisting({ id: EXISTING_ALWAYS_ID, name: 'Общее', treeNodeId: 't_always' }),
      makeExisting({ id: EXISTING_STAGE_ID, name: 'Этап 1', treeNodeId: 't_stage' }),
      makeExisting({
        id: EXISTING_B1_ID,
        parentId: EXISTING_STAGE_ID,
        kindId: K_GROUP,
        name: 'Блок 1',
        treeNodeId: 't_group',
      }),
      makeExisting({
        id: EXISTING_OPT_A_ID,
        parentId: EXISTING_B1_ID,
        kindId: K_LEAF,
        name: 'Элемент А',
        treeNodeId: 't_leaf',
        customFields: { [F_LIST]: OPT_A },
      }),
    ];

    const base = initCompositionSelection(TREE);
    const preview = buildCompositionPreview({
      folderTree: TREE,
      selection: {
        ...base,
        checked: { t_stage: true },
        rows: { t_group: [{ id: 'r1', name: 'Блок 1', customFields: {} }] },
        listValues: { t_leaf: [OPT_A, OPT_B] },
        // Точечно убираем Элемент Б и добавляем папку прямо в существующий Блок 1 (через parentNodeId)
        removedTempIds: [`n:${EXISTING_B1_ID}/t_leaf:${OPT_B}`],
        extraFolders: [
          {
            tempId: 'extra_1',
            parentTempId: null,
            parentNodeId: EXISTING_B1_ID,
            treeNodeId: 't_leaf',
            kindId: K_LEAF,
            name: 'Особая папка',
            optionId: OPT_B,
            customFields: { [F_LIST]: OPT_B },
          },
        ],
      },
      existingNodes: existing,
      optionLabels: LABELS,
    });

    const byName = new Map(preview.map((p) => [p.name, p]));
    expect(byName.get('Общее')?.alreadyExists).toBe(true);
    expect(byName.get('Этап 1')?.alreadyExists).toBe(true);
    expect(byName.get('Блок 1')?.alreadyExists).toBe(true);
    expect(byName.get('Элемент А')?.alreadyExists).toBe(true);
    expect(byName.has('Элемент Б')).toBe(false);
    expect(byName.get('Особая папка')?.alreadyExists).toBe(false);
    expect(byName.get('Особая папка')?.parentNodeId).toBe(EXISTING_B1_ID);

    const input = previewToCompositionInput(preview);
    expect(projectCompositionInputSchema.safeParse(input).success).toBe(true);
  });

  it('разворачивает вложенные точечные extraFolders под другой extra-папкой (CODE-2.2)', () => {
    const base = initCompositionSelection(TREE);
    const preview = buildCompositionPreview({
      folderTree: TREE,
      selection: {
        ...base,
        checked: { t_stage: true },
        extraFolders: [
          {
            tempId: 'extra_grp',
            parentTempId: 'root/t_stage',
            parentNodeId: null,
            treeNodeId: 't_group',
            kindId: K_GROUP,
            name: 'Точечный блок',
            optionId: null,
            customFields: {},
          },
          {
            tempId: 'extra_leaf',
            parentTempId: 'extra_grp',
            parentNodeId: null,
            treeNodeId: 't_leaf',
            kindId: K_LEAF,
            name: 'Элемент Б',
            optionId: OPT_B,
            customFields: { [F_LIST]: OPT_B },
          },
        ],
      },
      existingNodes: [],
      optionLabels: LABELS,
    });
    const names = preview.map((p) => p.name);
    expect(names).toContain('Точечный блок');
    expect(names).toContain('Элемент Б');
    const leaf = preview.find((p) => p.tempId === 'extra_leaf');
    expect(leaf?.parentTempId).toBe('extra_grp');
    expect(leaf?.depth).toBe(2);
    const input = previewToCompositionInput(preview);
    expect(projectCompositionInputSchema.safeParse(input).success).toBe(true);
  });

  it('разворачивает корневые точечные extraFolders (`parentTempId: null, parentNodeId: null`) (#468)', () => {
    const base = initCompositionSelection(TREE);
    const preview = buildCompositionPreview({
      folderTree: TREE,
      selection: {
        ...base,
        extraFolders: [
          {
            tempId: 'extra_root_1',
            parentTempId: null,
            parentNodeId: null,
            treeNodeId: 't_stage',
            kindId: K_STAGE,
            name: 'Корневая ветка',
            optionId: null,
            customFields: {},
          },
          {
            tempId: 'extra_root_removed',
            parentTempId: null,
            parentNodeId: null,
            treeNodeId: 't_stage',
            kindId: K_STAGE,
            name: 'Удалённая ветка',
            optionId: null,
            customFields: {},
          },
        ],
        removedTempIds: ['extra_root_removed'],
      },
      existingNodes: [],
      optionLabels: LABELS,
    });
    const added = preview.find((p) => p.tempId === 'extra_root_1');
    expect(added).toMatchObject({
      depth: 0,
      parentTempId: null,
      parentNodeId: null,
      name: 'Корневая ветка',
    });
    expect(preview.some((p) => p.tempId === 'extra_root_removed')).toBe(false);
    expect(
      projectCompositionInputSchema.safeParse(previewToCompositionInput(preview)).success,
    ).toBe(true);
  });
});
