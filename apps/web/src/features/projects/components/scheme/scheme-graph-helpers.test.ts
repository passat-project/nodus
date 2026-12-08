import { describe, expect, it } from 'vitest';
import type {
  FolderTreeNode,
  ProcessType,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
  ProjectTypeRole,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  defaultCardForType,
  schemeAssigneeLabel,
  schemeDeadlineLabel,
  schemeEdgeLabel,
  syncAreasFromFolderTree,
} from './scheme-graph-helpers.js';

const taskType = { id: 'tt-1', name: 'Разработка комплекта' } as ProcessType;

describe('scheme-graph-helpers (#38)', () => {
  it('syncAreasFromFolderTree использует id узла <= 64 символов и сохраняет защищённые области', () => {
    const longId = 'a'.repeat(64);
    const tree: FolderTreeNode[] = [
      {
        id: longId,
        parentId: null,
        kindId: 'k-1',
        name: 'Стадия',
        mode: 'always',
        presetFields: {},
        sortOrder: 0,
      },
    ];
    const base: ProjectSchemeDocument = {
      areas: [
        {
          id: 'fired-area',
          treeNodeId: 'old-node',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
          width: 260,
          height: 180,
        },
      ],
      cards: [],
      edges: [],
      milestones: [],
    };
    const next = syncAreasFromFolderTree(base, tree, new Set(['fired-area']));
    expect(next.areas).toHaveLength(2);
    expect(next.areas[0]!.id).toBe(longId);
    expect(next.areas[0]!.id.length).toBeLessThanOrEqual(64);
    expect(next.areas[1]!.id).toBe('fired-area');
  });

  it('возвращает локализованные подписи срока, исполнителя и связей без хардкода', () => {
    const card: ProjectSchemeCard = defaultCardForType({
      areaId: null,
      taskType,
      existingCount: 0,
    });
    expect(schemeDeadlineLabel(card)).toBeNull();
    expect(schemeDeadlineLabel({ ...card, deadline: { kind: 'workdays', days: 7 } })).toBe(
      ui.projectScheme.scheme.deadlineWorkdaysShort.replace('{days}', '7'),
    );
    expect(schemeDeadlineLabel({ ...card, deadline: { kind: 'ask' } })).toBe(
      ui.projectScheme.scheme.deadlineAsk,
    );

    const roles: ProjectTypeRole[] = [
      { id: 'r-1', fieldId: 'f-1', name: 'ГИП', source: { kind: 'none' }, showInForm: true },
    ];
    expect(schemeAssigneeLabel(card, roles)).toBe(ui.projectScheme.roles.builtinManager);
    expect(
      schemeAssigneeLabel(
        { ...card, assignee: { kind: 'project_type_role', fieldId: 'f-1' } },
        roles,
      ),
    ).toBe('ГИП');
    expect(schemeAssigneeLabel({ ...card, assignee: { kind: 'ask' } }, roles)).toBe(
      ui.projectScheme.scheme.assigneeAsk,
    );

    const edge: ProjectSchemeEdge = {
      id: 'e-1',
      mode: 'by_button',
      source: { kind: 'folder_action', areaId: 'a1', actionId: 'act1' },
      target: { kind: 'card', cardId: card.id },
      enabled: true,
    };
    expect(schemeEdgeLabel(edge, null)).toBe(ui.projectScheme.scheme.edgeSourceFolderAction);
  });
});
