// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, type TaskDetail } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { PanelExpandedContext } from '../../../shared/lib/panel-expanded.js';
import { TaskCard } from './task-card.js';

const task = {
  id: 'task-1',
  title: 'Задача',
  chain: [],
  source: 'manual',
  stage: { name: 'В работе', systemState: 'active', color: 'neutral' },
  access: { canEdit: true },
} as unknown as TaskDetail;

const h = vi.hoisted(() => ({
  compact: false,
  error: null as unknown,
  isMobile: false,
  branchW: 0,
  dataMin: 320,
  minWidth: 320,
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));
vi.mock('../api/tasks-api.js', () => ({
  useTaskDetail: () => ({ data: task, isLoading: false, error: h.error }),
  useTaskRelations: () => ({ data: { items: [], nextCursor: null } }),
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useTaskConversation: () => ({ data: { id: 'conv-1', unreadCount: 1 } }),
}));
vi.mock('../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: () => undefined,
}));
vi.mock('../api/mark-task-viewed.js', () => ({
  useMarkTaskViewed: () => undefined,
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useReplaceTopCard: () => vi.fn(),
}));
vi.mock('../lib/use-branch-width.js', () => ({
  useBranchWidth: () => ({
    branchW: h.branchW,
    dragging: false,
    onDividerDown: vi.fn(),
    onDividerReset: vi.fn(),
  }),
}));
vi.mock('../lib/task-card-type-layout.js', () => ({
  useTaskCardLayout: () => ({
    blockVisible: () => true,
    isRequired: () => false,
    roleLabel: (key: string) => key,
  }),
}));
vi.mock('../../../shared/ui/entity-card/use-action-bar-width.js', () => ({
  useCardActionBarWidth: () => ({
    actionBarRef: vi.fn(),
    dataPref: Math.max(340, h.dataMin),
    dataMin: h.dataMin,
    minWidth: h.minWidth,
    compact: h.compact,
  }),
}));
vi.mock('./task-card-data-panel.js', () => ({
  TaskCardDataPanel: ({
    onToggleBranch,
    compact,
    branchRendered,
  }: {
    onToggleBranch: () => void;
    compact?: boolean;
    branchRendered?: boolean;
  }) => (
    <>
      <output data-testid="task-panel-compact">{String(Boolean(compact))}</output>
      <output data-testid="task-branch-rendered">{String(Boolean(branchRendered))}</output>
      <button type="button" onClick={onToggleBranch}>
        ветка
      </button>
    </>
  ),
}));
vi.mock('./task-card-side-tabs.js', () => ({
  TaskCardSideTabs: ({
    onToggleAbout,
    onOpenSearch,
    hintText,
  }: {
    onToggleAbout: () => void;
    onOpenSearch?: () => void;
    hintText?: string;
  }) => (
    <>
      <output data-testid="task-side-hint">{hintText ?? ''}</output>
      <button type="button" onClick={onToggleAbout}>
        о задаче
      </button>
      {onOpenSearch ? (
        <button type="button" onClick={onOpenSearch}>
          поиск в чате
        </button>
      ) : null}
    </>
  ),
  useTaskCardSourceTabs: () => ({
    relatedTasks: [],
    tabHost: { hostKind: 'task', recordId: 'task-1', projectId: null, nodeId: null },
    sourceTabs: { runtimeIds: [], tabDefs: [], renderTab: () => null },
    stableTabs: ['chat'],
  }),
}));
vi.mock('./task-branch-drawer.js', () => ({ TaskBranchDrawer: () => <div>ветка</div> }));
vi.mock('./task-about-drawer.js', () => ({ TaskAboutDrawer: () => <div>о задаче</div> }));
vi.mock('../../../shared/chat/chat-search-panel.js', () => ({
  ChatSearchPanel: ({
    active,
    onBack,
    onClose,
  }: {
    active: boolean;
    onBack: () => void;
    onClose: () => void;
  }) => (
    <div data-testid="task-chat-search" data-active={String(active)}>
      <button type="button" onClick={onBack}>
        назад из поиска
      </button>
      <button type="button" onClick={onClose}>
        закрыть поиск
      </button>
    </div>
  ),
}));
vi.mock('./task-card-skeleton.js', () => ({ TaskCardSkeleton: () => <div>скелетон</div> }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  h.compact = false;
  h.error = null;
  h.isMobile = false;
  h.branchW = 0;
  h.dataMin = 320;
  h.minWidth = 320;
});

describe('карточка задачи', () => {
  it('рендерит данные/вкладки и переключает ветку и «О задаче» с плавным переходом ширины (#1266)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { container } = render(<TaskCard taskId="task-1" />);
      const animated = [...container.querySelectorAll<HTMLElement>('[aria-hidden]')];
      // Обёртки ветки и «О задаче» смонтированы с первого кадра в покое (0px) с единым transition.
      expect(animated.length).toBeGreaterThanOrEqual(2);
      for (const el of animated) {
        expect(el.className).toContain('duration-[240ms]');
        expect(el.className).toContain('ease-[cubic-bezier(0.32,0.72,0,1)]');
        expect(el.style.width).toBe('0px');
      }

      expect(screen.getByRole('button', { name: 'ветка' })).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
      expect(screen.getByRole('button', { name: 'о задаче' })).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'о задаче' }));
      expect(screen.getByText('о задаче', { selector: 'div' })).not.toBeNull();
      // Возвращаем панель «О задаче» в закрытое состояние, чтобы не протекала в следующие тесты через prefs.
      fireEvent.click(screen.getByRole('button', { name: 'о задаче' }));
    } finally {
      spy.mockRestore();
    }
  });

  it('передаёт компактный режим бара из useCardActionBarWidth в панель данных (#1539)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { rerender } = render(<TaskCard taskId="task-1" />);
      expect(screen.getByTestId('task-panel-compact').textContent).toBe('false');
      h.compact = true;
      rerender(<TaskCard taskId="task-1" />);
      expect(screen.getByTestId('task-panel-compact').textContent).toBe('true');
    } finally {
      spy.mockRestore();
    }
  });

  it('не включает transition ширины во время FLIP-раскрытия слайдера (PanelExpandedContext=false)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { container, rerender } = render(
        <PanelExpandedContext.Provider value={false}>
          <TaskCard taskId="task-1" />
        </PanelExpandedContext.Provider>,
      );
      expect(container.querySelectorAll('[class*="duration-[240ms]"]').length).toBe(0);

      rerender(
        <PanelExpandedContext.Provider value={true}>
          <TaskCard taskId="task-1" />
        </PanelExpandedContext.Provider>,
      );
      expect(
        container.querySelectorAll('[class*="duration-[240ms]"]').length,
      ).toBeGreaterThanOrEqual(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('скрывает кэшированную карточку при 404/403 от фонового рефетча, сохраняя панель ветки (#1910, #1879)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { rerender } = render(<TaskCard taskId="task-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
      expect(screen.getByTestId('task-panel-compact')).not.toBeNull();
      expect(screen.getByText('ветка', { selector: 'div' })).not.toBeNull();

      // При рефетче после потери доступа React Query оставляет прежний `data`, но выставляет `error`.
      h.error = new ApiError(ErrorCode.NOT_FOUND, 'Task not found', 404);
      rerender(<TaskCard taskId="task-1" />);
      expect(screen.getByText(errorMessages[ErrorCode.NOT_FOUND])).not.toBeNull();
      expect(screen.queryByTestId('task-panel-compact')).toBeNull();
      // Панель ветки остаётся смонтированной для навигации «Назад» (#1879).
      expect(screen.getByText('ветка', { selector: 'div' })).not.toBeNull();

      // То же самое на мобильном при 403.
      h.isMobile = true;
      h.error = new ApiError(ErrorCode.FORBIDDEN, 'Forbidden', 403);
      rerender(<TaskCard taskId="task-1" />);
      expect(screen.getByText(errorMessages[ErrorCode.NOT_FOUND])).not.toBeNull();
      expect(screen.queryByTestId('task-panel-compact')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('открывает поиск по сообщениям чата в правой колонке и закрывает его (#1964)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      render(<TaskCard taskId="task-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'поиск в чате' }));
      expect(screen.getByTestId('task-chat-search').dataset.active).toBe('true');

      fireEvent.click(screen.getByRole('button', { name: 'закрыть поиск' }));
      expect(screen.getByTestId('task-chat-search').dataset.active).toBe('false');
    } finally {
      spy.mockRestore();
    }
  });

  it('на 1024px сжимает левую колонку до floor ради ветки, а при крайней узости показывает подсказку (#1968)', async () => {
    const { ui } = await import('@nodus/contracts');
    h.branchW = 375;
    h.dataMin = 480;
    h.minWidth = 320;
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(960);
    try {
      render(<TaskCard taskId="task-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
      // На 960px доступно 960 - 320 (floor) - 280 (chatMin) = 360px >= 300px: ветка открывается!
      expect(screen.getByTestId('task-branch-rendered').textContent).toBe('true');
      expect(screen.getByTestId('task-side-hint').textContent).toBe('');
    } finally {
      spy.mockRestore();
    }

    cleanup();
    // При 800px свободно 800 - 320 - 280 = 200px < 300px: ветка не влезает → подсказка.
    const narrowSpy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
    try {
      render(<TaskCard taskId="task-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
      expect(screen.getByTestId('task-branch-rendered').textContent).toBe('false');
      expect(screen.getByTestId('task-side-hint').textContent).toBe(ui.tasks.branchHidden);
    } finally {
      narrowSpy.mockRestore();
    }
  });
});
