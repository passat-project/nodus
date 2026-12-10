// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type FolderTreeNode,
  type ProcessType,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import { SchemeContextMenuHost } from './scheme-context-menu.js';
import { defaultCardForType } from './scheme-graph-helpers.js';

const s = ui.projectScheme.scheme;

const tree: FolderTreeNode[] = [
  {
    id: 'tn-1',
    parentId: null,
    kindId: 'k1',
    name: 'Конструкции',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
];

const schemeWithCards = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 100, y: 100 },
      width: 288,
      height: 180,
    },
  ],
  cards: [
    {
      ...defaultCardForType({
        areaId: 'a1',
        taskType: { id: 'tt-1', name: 'КЖ' } as ProcessType,
        existingCount: 0,
      }),
      id: 'c-in',
    },
    {
      ...defaultCardForType({
        areaId: null,
        taskType: { id: 'tt-1', name: 'КЖ' } as ProcessType,
        existingCount: 0,
      }),
      id: 'c-out',
    },
  ],
  edges: [],
  milestones: [],
});

afterEach(cleanup);

describe('SchemeContextMenuHost: перенос карточки в папку и из папки (#1377)', () => {
  it('для карточки внутри папки показывает «Убрать из папки» и переносит её на уровень проекта', () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    render(
      <SchemeContextMenuHost
        menu={{ kind: 'card', id: 'c-in', x: 50, y: 50 }}
        scheme={schemeWithCards()}
        folderTree={tree}
        editingAreaId="a1"
        readOnly={false}
        canManageWorkflow
        onChange={onChange}
        onToggleCollapseArea={vi.fn()}
        onToggleEditArea={vi.fn()}
        onOpenTaskType={vi.fn()}
        onCloseSelection={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('menuitem', { name: s.removeCardFromArea }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]![0] as ProjectSchemeDocument;
    expect(next.cards.find((c) => c.id === 'c-in')?.areaId).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it('для свободной карточки открывает подменю «Добавить в папку» справа со скроллом и помещает карточку внутрь', () => {
    const onChange = vi.fn();
    render(
      <SchemeContextMenuHost
        menu={{ kind: 'card', id: 'c-out', x: 50, y: 50 }}
        scheme={schemeWithCards()}
        folderTree={tree}
        editingAreaId={null}
        readOnly={false}
        canManageWorkflow={false}
        onChange={onChange}
        onToggleCollapseArea={vi.fn()}
        onToggleEditArea={vi.fn()}
        onOpenTaskType={vi.fn()}
        onCloseSelection={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // В основном меню нет плоского списка папок — есть один пункт подменю «Добавить в папку».
    expect(screen.queryByRole('menuitem', { name: 'Конструкции' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: s.addCardToAreaMenu }));
    // После раскрытия подменю появляется скроллируемый список папок.
    const folderItem = screen.getByRole('menuitem', { name: 'Конструкции' });
    fireEvent.click(folderItem);
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]![0] as ProjectSchemeDocument;
    expect(next.cards.find((c) => c.id === 'c-out')?.areaId).toBe('a1');
  });

  it('для сработавшей карточки (firedCardIds) скрывает перенос и блокирует удаление', () => {
    render(
      <SchemeContextMenuHost
        menu={{ kind: 'card', id: 'c-in', x: 50, y: 50 }}
        scheme={schemeWithCards()}
        folderTree={tree}
        editingAreaId="a1"
        firedCardIds={['c-in']}
        readOnly={false}
        canManageWorkflow={false}
        onChange={vi.fn()}
        onToggleCollapseArea={vi.fn()}
        onToggleEditArea={vi.fn()}
        onOpenTaskType={vi.fn()}
        onCloseSelection={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByRole('menuitem', { name: s.removeCardFromArea })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: s.deleteCard })).toBeNull();
  });
});
