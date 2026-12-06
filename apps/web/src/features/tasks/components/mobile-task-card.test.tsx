// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail } from '@nodus/contracts';

import { useViewerHost } from '../../../shared/files/viewer-host.js';
import type { MobileTaskCardProps } from './mobile-task-card.js';
import { MobileTaskCard } from './mobile-task-card.js';

vi.mock('./task-card-data-panel.js', () => ({
  TaskCardDataPanel: ({
    onToggleBranch,
    onOpenChat,
  }: {
    onToggleBranch: () => void;
    onOpenChat?: () => void;
  }) => {
    const host = useViewerHost();
    return (
      <div data-testid="task-data">
        <button type="button" onClick={onToggleBranch}>
          open-branch
        </button>
        {onOpenChat ? (
          <button type="button" onClick={onOpenChat}>
            open-chat
          </button>
        ) : null}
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
      </div>
    );
  },
}));
vi.mock('./task-branch-drawer.js', () => ({
  TaskBranchDrawer: ({
    onNavigate,
    onClose,
  }: {
    onNavigate: (id: string) => void;
    onClose: () => void;
  }) => (
    <div data-testid="task-branch">
      <button type="button" onClick={() => onNavigate('t-next')}>
        nav-next
      </button>
      <button type="button" onClick={onClose}>
        close-branch
      </button>
    </div>
  ),
}));
vi.mock('./task-about-drawer.js', () => ({
  TaskAboutDrawer: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="task-about">
      <button type="button" onClick={onClose}>
        close-about
      </button>
    </div>
  ),
}));
vi.mock('./task-card-side-tabs.js', () => ({
  TaskCardSideTabs: ({
    groupMin,
    collapsedGroupId,
    onToggleAbout,
  }: {
    groupMin: () => number;
    collapsedGroupId: string | null;
    onToggleAbout: () => void;
  }) => (
    <div data-testid="task-chat" data-min={groupMin()} data-collapsed={collapsedGroupId ?? ''}>
      <button type="button" onClick={onToggleAbout}>
        toggle-about
      </button>
    </div>
  ),
}));

/** Тесты мобильной раскладки карточки задачи (#1283). */
describe('MobileTaskCard', () => {
  afterEach(cleanup);

  function makeProps(overrides: Partial<MobileTaskCardProps> = {}): MobileTaskCardProps {
    return {
      task: { id: 't-1', title: 'Задача 1' } as unknown as TaskDetail,
      taskId: 't-1',
      rootId: 't-1',
      layout: {} as MobileTaskCardProps['layout'],
      showChat: true,
      showBranch: true,
      canBack: false,
      onNavigateInCard: vi.fn(),
      onNavigateBack: vi.fn(),
      tabHost: {} as MobileTaskCardProps['tabHost'],
      sourceTabs: {} as MobileTaskCardProps['sourceTabs'],
      relatedTasks: [],
      tabs: {} as MobileTaskCardProps['tabs'],
      cardTabsState: {} as MobileTaskCardProps['cardTabsState'],
      collapsedGroupId: null,
      rowWidth: 390,
      onCardTabsStateChange: vi.fn(),
      onSplitTab: vi.fn(),
      onGroupWidthsChange: vi.fn(),
      onActivateTab: vi.fn(),
      onOpenFile: vi.fn(),
      onCloseFile: vi.fn(),
      onAddCustomTab: vi.fn(),
      onRemoveCustomTab: vi.fn(),
      ...overrides,
    };
  }

  it('переключает вкладки Задача / Чат / Ветка / О задаче и открывает файл во вкладке чата', () => {
    const props = makeProps();
    render(<MobileTaskCard {...props} />);

    expect(screen.getByTestId('task-data')).toBeTruthy();

    // Открытие файла через ViewerHost переводит на вкладку «Чат»
    fireEvent.click(screen.getByRole('button', { name: 'open-file' }));
    expect(props.onOpenFile).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('task-chat').getAttribute('data-min')).toBe('280');

    // Переход в «О задаче» и закрытие обратно в «Задача»
    fireEvent.click(screen.getByRole('button', { name: 'toggle-about' }));
    expect(screen.getByTestId('task-about')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'close-about' }));
    expect(screen.getByTestId('task-data')).toBeTruthy();

    // Открытие «Чат» из панели данных
    fireEvent.click(screen.getByRole('button', { name: 'open-chat' }));
    expect(screen.getByTestId('task-chat')).toBeTruthy();

    // Вкладка «Ветка»: навигация и закрытие
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.taskTabBranch }));
    expect(screen.getByTestId('task-branch')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'nav-next' }));
    expect(props.onNavigateInCard).toHaveBeenCalledWith('t-next');
    expect(screen.getByTestId('task-data')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'open-branch' }));
    fireEvent.click(screen.getByRole('button', { name: 'close-branch' }));
    expect(screen.getByTestId('task-data')).toBeTruthy();
  });

  it('скрывает недоступные вкладки, когда showChat=false и showBranch=false', () => {
    render(<MobileTaskCard {...makeProps({ showChat: false, showBranch: false })} />);
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'open-chat' })).toBeNull();
  });

  it('принудительно схлопывает вторую группу вкладок при сохранённом десктопном сплите (#1283)', () => {
    const splitState = {
      groups: [
        { id: 'g-left', tabs: ['chat'], active: 'chat' },
        { id: 'g-right', tabs: ['file:1'], active: 'file:1' },
      ],
      focusedGroupId: 'g-left',
    } as unknown as MobileTaskCardProps['cardTabsState'];
    render(
      <MobileTaskCard
        {...makeProps({ cardTabsState: splitState, collapsedGroupId: null, rowWidth: 0 })}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.taskTabChat }));
    expect(screen.getByTestId('task-chat').getAttribute('data-collapsed')).toBe('g-right');
  });
});
