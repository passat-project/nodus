// @vitest-environment jsdom

import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type ConversationListItem,
  type TaskDetail,
  type TaskRelation,
} from '@nodus/contracts';

import { useViewerStore, type ViewerTarget } from '../../../shared/files/viewer-store.js';
import { TaskCardSideTabs, useTaskCardSourceTabs } from './task-card-side-tabs.js';
import { initialTaskTabs, openTaskFileTab } from '../lib/task-tabs.js';
import { createCardTabsState } from '../../../shared/ui/entity-card/card-tabs-model.js';

vi.mock('./task-discussion.js', () => ({ TaskDiscussion: () => <div>лента</div> }));
vi.mock('./task-card-menu.js', () => ({ TaskCardMenu: () => <div>меню</div> }));
vi.mock('../../../shared/card-tabs/use-card-source-tabs.js', () => ({
  useCardSourceTabs: () => ({
    runtimeIds: ['src:1'],
    tabDefs: [],
    renderTab: () => null,
  }),
}));
vi.mock('../../../shared/files/file-viewer-body.js', () => ({
  FileViewerBody: ({ onFullscreen }: { onFullscreen?: () => void }) => (
    <button type="button" onClick={onFullscreen}>
      фулскрин
    </button>
  ),
  useViewerRoute: () => null,
}));
vi.mock('../../../shared/files/api.js', () => ({
  useOfficeSession: () => ({ data: null }),
  useOfficeVersions: () => ({ data: null }),
}));

const task = { id: 'task-1' } as unknown as TaskDetail;
const conversation = { id: 'conv-1', unreadCount: 2 } as unknown as ConversationListItem;
const file: ViewerTarget = {
  fileId: 'f1',
  name: 'a.pdf',
  mime: 'application/pdf',
  size: 10,
  url: '/files/f1',
};
const tabs = openTaskFileTab(initialTaskTabs(), file);
const state = createCardTabsState(
  [{ id: 'area-1', tabs: ['chat', 'file:f1'], active: 'file:f1' }],
  { visited: ['chat', 'file:f1'] },
);

afterEach(cleanup);
beforeEach(() => useViewerStore.getState().close());

describe('правая зона карточки задачи', () => {
  it('вкладки «Чат»/файл, закрытие, «О задаче» и фулскрин', () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    const onToggleAbout = vi.fn();
    render(
      <TaskCardSideTabs
        task={task}
        tabs={tabs}
        conversation={conversation}
        aboutOpen={false}
        showAbout
        state={state}
        groupW={[600]}
        collapsedGroupId={null}
        onStateChange={vi.fn()}
        onGroupWidthsChange={vi.fn()}
        onActivate={onActivate}
        onClose={onClose}
        onToggleAbout={onToggleAbout}
      />,
    );
    expect(screen.getByRole('tab', { name: /Чат/ })).not.toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'a.pdf' }));
    expect(onActivate).toHaveBeenCalledWith('file:f1');
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть вкладку: a.pdf' }));
    expect(onClose).toHaveBeenCalledWith('f1');
    fireEvent.click(screen.getByRole('button', { name: 'О задаче' }));
    expect(onToggleAbout).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'фулскрин' }));
    expect(useViewerStore.getState().target).toEqual(file);
  });

  it('показывает кнопку-лупу поиска на активной вкладке «Чат» и скрывает на файловой вкладке (#1964)', () => {
    const onOpenSearch = vi.fn();
    const chatState = createCardTabsState(
      [{ id: 'area-1', tabs: ['chat', 'file:f1'], active: 'chat' }],
      { visited: ['chat', 'file:f1'] },
    );
    const { rerender } = render(
      <TaskCardSideTabs
        task={task}
        tabs={tabs}
        conversation={conversation}
        aboutOpen={false}
        showAbout
        state={chatState}
        groupW={[600]}
        collapsedGroupId={null}
        onStateChange={vi.fn()}
        onGroupWidthsChange={vi.fn()}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onToggleAbout={vi.fn()}
        onOpenSearch={onOpenSearch}
      />,
    );
    const searchBtn = screen.getByRole('button', { name: ui.chat.searchMessages });
    fireEvent.click(searchBtn);
    expect(onOpenSearch).toHaveBeenCalledTimes(1);

    rerender(
      <TaskCardSideTabs
        task={task}
        tabs={tabs}
        conversation={conversation}
        aboutOpen={false}
        showAbout
        state={state}
        groupW={[600]}
        collapsedGroupId={null}
        onStateChange={vi.fn()}
        onGroupWidthsChange={vi.fn()}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onToggleAbout={vi.fn()}
        onOpenSearch={onOpenSearch}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.chat.searchMessages })).toBeNull();
  });

  it('useTaskCardSourceTabs собирает relatedTasks, tabHost и stableTabs', () => {
    const relations = [
      {
        kind: 'blocks',
        direction: 'out',
        task: { id: 't2', number: 42, title: 'Смежная' },
      },
    ] as unknown as TaskRelation[];
    const { result } = renderHook(() =>
      useTaskCardSourceTabs({
        taskId: 'task-1',
        task: { id: 'task-1', project: { id: 'p1' }, nodeId: 'n1' } as unknown as TaskDetail,
        relations,
      }),
    );
    expect(result.current.tabHost).toEqual({
      hostKind: 'task',
      recordId: 'task-1',
      projectId: 'p1',
      nodeId: 'n1',
    });
    expect(result.current.relatedTasks).toEqual([
      {
        id: 't2',
        number: 42,
        title: 'Смежная',
        relationKind: 'blocks',
        direction: 'outgoing',
      },
    ]);
    expect(result.current.stableTabs).toEqual(['chat', 'src:1']);
  });
});
