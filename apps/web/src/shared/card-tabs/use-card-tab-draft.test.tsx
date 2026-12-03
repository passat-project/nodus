// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ui, type Registry, type SavedView } from '@nodus/contracts';

import { suggestTabTitle, useCardTabDraft } from './use-card-tab-draft.js';

const REG_1 = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'Выдачи',
  archivedAt: null,
} as unknown as Registry;

const VIEW_1 = {
  id: '00000000-0000-4000-8000-000000000020',
  name: 'Открытые задачи',
  entity: 'task',
} as unknown as SavedView;

afterEach(() => {
  cleanup();
});

describe('useCardTabDraft и suggestTabTitle (#637)', () => {
  it('поддерживают все 4 вида источников, переключение цели и ручное название', () => {
    expect(suggestTabTitle('registry', REG_1, VIEW_1, 'relates')).toBe('Выдачи');
    expect(suggestTabTitle('saved_view', REG_1, VIEW_1, 'relates')).toBe('Открытые задачи');
    expect(suggestTabTitle('related_chat', REG_1, VIEW_1, 'blocks')).toContain(
      ui.cardSourceTabs.relationKinds.blocks,
    );
    expect(suggestTabTitle('related_records', REG_1, VIEW_1, 'relates')).toBe(
      ui.cardSourceTabs.sources.related_records,
    );

    let lastDraft!: ReturnType<typeof useCardTabDraft>;
    function DraftProbe() {
      lastDraft = useCardTabDraft({
        hostKind: 'task',
        registries: [REG_1],
        savedViews: [VIEW_1],
      });
      return (
        <div>
          <button type="button" onClick={() => lastDraft.setSourceKind('saved_view')}>
            sv
          </button>
          <button type="button" onClick={() => lastDraft.setViewId(VIEW_1.id)}>
            set-view
          </button>
          <button type="button" onClick={() => lastDraft.setSourceKind('related_chat')}>
            rc
          </button>
          <button type="button" onClick={() => lastDraft.setRelationKind('blocks')}>
            set-rel
          </button>
          <button type="button" onClick={() => lastDraft.setSourceKind('related_records')}>
            rr
          </button>
          <button type="button" onClick={() => lastDraft.setTitle('Моё имя')}>
            set-title
          </button>
          <button type="button" onClick={() => lastDraft.setRegistryId(REG_1.id)}>
            set-reg
          </button>
        </div>
      );
    }

    render(<DraftProbe />);
    fireEvent.click(screen.getByRole('button', { name: 'sv' }));
    fireEvent.click(screen.getByRole('button', { name: 'set-view' }));
    expect(lastDraft.buildTab('my')?.source).toEqual({
      kind: 'saved_view',
      viewId: VIEW_1.id,
      scope: 'folder',
    });

    fireEvent.click(screen.getByRole('button', { name: 'rc' }));
    fireEvent.click(screen.getByRole('button', { name: 'set-rel' }));
    expect(lastDraft.buildTab('tab')?.source).toEqual({
      kind: 'related_chat',
      relationKind: 'blocks',
    });

    fireEvent.click(screen.getByRole('button', { name: 'rr' }));
    fireEvent.click(screen.getByRole('button', { name: 'set-title' }));
    expect(lastDraft.buildTab('my')).toMatchObject({
      title: 'Моё имя',
      source: { kind: 'related_records' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'set-reg' }));
  });

  it('для сохранённых списков letter и folder в задаче ограничивает рамку только проектом (#637)', () => {
    const letterView = {
      id: '00000000-0000-4000-8000-000000000022',
      name: 'Входящие письма',
      entity: 'letter',
    } as unknown as SavedView;
    const folderView = {
      id: '00000000-0000-4000-8000-000000000023',
      name: 'Все папки',
      entity: 'folder',
    } as unknown as SavedView;
    let draft!: ReturnType<typeof useCardTabDraft>;
    function ScopeProbe({ view }: { view: SavedView }) {
      draft = useCardTabDraft({
        hostKind: 'task',
        onlySources: ['saved_view'],
        registries: [],
        savedViews: [view],
      });
      return null;
    }

    const { rerender } = render(<ScopeProbe view={letterView} />);
    expect(draft.validScopes).toEqual(['project']);
    expect(draft.effectiveScope).toBe('project');

    rerender(<ScopeProbe view={folderView} />);
    expect(draft.validScopes).toEqual(['project']);
    expect(draft.effectiveScope).toBe('project');
  });
});
