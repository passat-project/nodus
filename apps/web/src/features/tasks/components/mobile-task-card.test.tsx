// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail } from '@nodus/contracts';

import { useViewerHost } from '../../../shared/files/viewer-host.js';
import type { MobileTaskCardProps } from './mobile-task-card.js';
import { MobileTaskCard } from './mobile-task-card.js';

vi.mock('./task-card-data-panel.js', () => ({
  TaskCardDataPanel: ({ onOpenTime }: { onOpenTime?: () => void }) => {
    const host = useViewerHost();
    return (
      <>
        <button
          type="button"
          onClick={() =>
            host.open({
              fileId: 'f1',
              name: 'doc.pdf',
              mime: 'application/pdf',
              size: 10,
              url: null,
            })
          }
        >
          open-file
        </button>
        {onOpenTime ? (
          <button type="button" onClick={onOpenTime}>
            open-time
          </button>
        ) : null}
      </>
    );
  },
}));
vi.mock('./task-branch-drawer.js', () => ({
  TaskBranchDrawer: () => <div data-testid="branch" />,
}));
vi.mock('./task-about-drawer.js', () => ({
  TaskAboutDrawer: ({ onClose }: { onClose?: () => void }) => (
    <div data-testid="about" data-closable={onClose ? 'yes' : 'no'} />
  ),
}));
vi.mock('./task-discussion.js', () => ({ TaskDiscussion: () => <div data-testid="chat" /> }));
vi.mock('../../../shared/chat/chat-search-panel.js', () => ({
  ChatSearchPanel: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="mobile-task-chat-search">
      <button type="button" onClick={onClose}>
        close-search
      </button>
    </div>
  ),
}));
vi.mock('./mobile-task-timer.js', () => ({ MobileTaskTimer: () => <div data-testid="timer" /> }));
vi.mock('../../../shared/card-tabs/card-source-tab-body.js', () => ({
  CardSourceTabBody: ({ tab }: { tab: { id: string } }) => <div data-testid={`source-${tab.id}`} />,
}));
vi.mock('../../../shared/files/file-viewer-body.js', () => ({
  FileViewerBody: ({ target }: { target: { name: string } }) => (
    <div data-testid="file">{target.name}</div>
  ),
  useViewerRoute: () => null,
}));
vi.mock('../../../shared/files/api.js', () => ({
  useOfficeSession: () => ({ data: null }),
  useOfficeVersions: () => ({ data: null }),
}));

/** Мобильная карточка задачи (#1283): одна полоса вкладок без вложенных областей. */
describe('MobileTaskCard', () => {
  afterEach(cleanup);

  function makeProps(overrides: Partial<MobileTaskCardProps> = {}): MobileTaskCardProps {
    const subtasks = { id: 'subtasks' };
    return {
      task: { id: 't-1', title: 'Задача 1', subtasks: [] } as unknown as TaskDetail,
      taskId: 't-1',
      rootId: 't-1',
      layout: { blockVisible: () => true } as unknown as MobileTaskCardProps['layout'],
      showChat: true,
      showBranch: true,
      canBack: false,
      onNavigateInCard: vi.fn(),
      onNavigateBack: vi.fn(),
      tabHost: {} as MobileTaskCardProps['tabHost'],
      sourceTabs: {
        tabDefs: [{ id: 'src-1', label: 'Подзадачи' }],
        byRuntimeId: new Map([['src-1', { tab: subtasks }]]),
      } as unknown as MobileTaskCardProps['sourceTabs'],
      relatedTasks: [],
      tabs: {
        files: [{ fileId: 'f1', name: 'doc.pdf', mime: 'application/pdf' }],
      } as unknown as MobileTaskCardProps['tabs'],
      onOpenFile: vi.fn(),
      ...overrides,
    } as MobileTaskCardProps;
  }

  it('показывает чат, вкладки источников, файлы, таймер и «О задаче» в одной полосе', () => {
    render(<MobileTaskCard {...makeProps()} />);
    const names = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(names).toEqual([
      ui.mobile.card.taskTabDetails,
      ui.mobile.card.taskTabChat,
      ui.mobile.card.taskTabTimer,
      'Подзадачи',
      'doc.pdf',
      ui.mobile.card.taskTabAbout,
    ]);
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.taskTabChat }));
    expect(screen.getByTestId('chat')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Подзадачи' }));
    expect(screen.getByTestId('source-subtasks')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.taskTabTimer }));
    expect(screen.getByTestId('timer')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.taskTabAbout }));
    expect(screen.getByTestId('about').dataset.closable).toBe('no');
  });

  it('файл из поля открывается своей вкладкой; без источников остаётся ветка подзадач', () => {
    const onOpenFile = vi.fn();
    render(
      <MobileTaskCard
        {...makeProps({
          onOpenFile,
          sourceTabs: undefined,
          layout: { blockVisible: () => false } as unknown as MobileTaskCardProps['layout'],
        })}
      />,
    );
    fireEvent.click(screen.getByText('open-file'));
    expect(onOpenFile).toHaveBeenCalled();
    expect(screen.getByTestId('file').textContent).toBe('doc.pdf');
    expect(screen.queryByRole('tab', { name: ui.mobile.card.taskTabTimer })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: ui.tasks.branchRelations }));
    expect(screen.getByTestId('branch')).toBeTruthy();
  });

  it('показывает кнопку-лупу на вкладке «Чат» и открывает полноэкранный поиск (#1964)', () => {
    render(
      <MobileTaskCard
        {...makeProps({
          conversation: { id: 'conv-1', unreadCount: 0 } as never,
        })}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.chat.searchMessages })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.taskTabChat }));
    const searchBtn = screen.getByRole('button', { name: ui.chat.searchMessages });
    fireEvent.click(searchBtn);
    expect(screen.getByTestId('mobile-task-chat-search')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'close-search' }));
    expect(screen.queryByTestId('mobile-task-chat-search')).toBeNull();
  });

  it('клик по «Затрачено времени» на вкладке «Задача» переключает мобильную карточку на вкладку «Таймер» (#1967)', () => {
    render(<MobileTaskCard {...makeProps()} />);
    expect(screen.queryByTestId('timer')).toBeNull();
    fireEvent.click(screen.getByText('open-time'));
    expect(screen.getByTestId('timer')).toBeTruthy();
  });
});
