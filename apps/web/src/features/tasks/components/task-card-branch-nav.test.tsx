// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { TaskCard } from './task-card.js';

/**
 * Регрессионные тесты сохранения левой панели ветки («Подзадачи / Связи»)
 * и сброса состояния тела задачи (W16-06) при быстром переключении подзадач (#1879).
 */

const h = vi.hoisted(() => ({
  replaceTopCard: vi.fn(),
  tasks: {} as Record<string, TaskDetail | undefined>,
  loadingIds: new Set<string>(),
  errors: {} as Record<string, unknown>,
  isMobile: false,
}));

/** Создаёт минимальный объект задачи для моков `useTaskDetail`. */
function makeTask(id: string, title: string): TaskDetail {
  return {
    id,
    title,
    chain: [],
    source: 'manual',
    stage: { name: 'В работе', systemState: 'active', color: 'neutral' },
    access: { canEdit: true },
  } as unknown as TaskDetail;
}

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));
vi.mock('../api/tasks-api.js', () => ({
  useTaskDetail: (id: string) => ({
    data: h.loadingIds.has(id) ? undefined : h.tasks[id],
    isLoading: h.loadingIds.has(id),
    error: h.errors[id] ?? null,
  }),
  useTaskRelations: () => ({ data: { items: [], nextCursor: null } }),
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useTaskConversation: () => ({ data: { id: 'conv-1', unreadCount: 0 } }),
}));
vi.mock('../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: () => undefined,
}));
vi.mock('../api/mark-task-viewed.js', () => ({ useMarkTaskViewed: () => undefined }));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useReplaceTopCard: () => h.replaceTopCard,
}));
vi.mock('../lib/use-branch-width.js', () => ({
  useBranchWidth: () => ({
    branchW: 280,
    dragging: false,
    onDividerDown: vi.fn(),
    onDividerReset: vi.fn(),
  }),
}));
vi.mock('../lib/task-card-type-layout.js', () => ({
  useTaskCardLayout: () => ({
    blockVisible: () => true,
    isRequired: () => false,
    roleLabel: (k: string) => k,
  }),
}));
vi.mock('../../../shared/ui/entity-card/use-action-bar-width.js', () => ({
  useCardActionBarWidth: () => ({
    actionBarRef: vi.fn(),
    dataPref: 340,
    dataMin: 320,
    minWidth: 320,
    compact: false,
  }),
}));
vi.mock('./task-card-data-panel.js', () => ({
  TaskCardDataPanel: ({
    task,
    branchOpen,
    onToggleBranch,
    onOpenSubtask,
  }: {
    task: TaskDetail;
    branchOpen: boolean;
    onToggleBranch: () => void;
    onOpenSubtask: (id: string) => void;
  }) => {
    const [draft, setDraft] = useState('');
    return (
      <div data-testid="data-panel" data-task-id={task.id} data-branch-open={String(branchOpen)}>
        <input
          aria-label="Черновик данных"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="button" onClick={onToggleBranch}>
          ветка
        </button>
        <button type="button" onClick={() => onOpenSubtask('task-2')}>
          открыть-подзадачу-из-тела
        </button>
      </div>
    );
  },
}));
vi.mock('./task-card-side-tabs.js', () => ({
  TaskCardSideTabs: ({
    task,
    groupMin,
    layoutButton,
  }: {
    task: TaskDetail;
    groupMin?: (group: { id: string; tabs: string[] }) => number;
    layoutButton?: React.ReactNode;
  }) => {
    const [chatDraft, setChatDraft] = useState('');
    const chatMin = groupMin?.({ id: 'g1', tabs: ['chat'] });
    const otherMin = groupMin?.({ id: 'g2', tabs: ['file:1'] });
    return (
      <div
        data-testid="side-tabs"
        data-task-id={task.id}
        data-chat-min={String(chatMin)}
        data-other-min={String(otherMin)}
      >
        <input
          aria-label="Черновик чата"
          value={chatDraft}
          onChange={(e) => setChatDraft(e.target.value)}
        />
        {layoutButton}
      </div>
    );
  },
  useTaskCardSourceTabs: ({ taskId }: { taskId: string }) => ({
    relatedTasks: [],
    tabHost: { hostKind: 'task', recordId: taskId, projectId: null, nodeId: null },
    sourceTabs: { runtimeIds: [], tabDefs: [], renderTab: () => null },
    stableTabs: ['chat'],
  }),
}));
vi.mock('./mobile-task-card.js', () => ({
  MobileTaskCard: ({ taskId }: { taskId: string }) => (
    <div data-testid="mobile-task-card" data-task-id={taskId} />
  ),
}));
vi.mock('./task-branch-drawer.js', () => ({
  TaskBranchDrawer: ({
    rootId,
    currentId,
    canBack,
    onBack,
    onNavigate,
  }: {
    rootId: string;
    currentId: string;
    canBack: boolean;
    onBack: () => void;
    onNavigate: (id: string) => void;
  }) => {
    const [treeState, setTreeState] = useState('expanded');
    return (
      <div
        data-testid="branch-drawer"
        data-root-id={rootId}
        data-current-id={currentId}
        data-tree-state={treeState}
      >
        <button type="button" onClick={() => setTreeState('collapsed')}>
          свернуть-узел
        </button>
        <button type="button" disabled={!canBack} onClick={onBack}>
          назад
        </button>
        <button type="button" onClick={() => onNavigate('task-2')}>
          подзадача-2
        </button>
        <button type="button" onClick={() => onNavigate('task-3')}>
          подзадача-3
        </button>
      </div>
    );
  },
}));
vi.mock('./task-about-drawer.js', () => ({ TaskAboutDrawer: () => <div>о задаче</div> }));
vi.mock('./task-card-skeleton.js', () => ({
  TaskCardSkeleton: () => <div data-testid="task-skeleton">скелетон</div>,
}));

beforeEach(() => {
  h.replaceTopCard.mockReset();
  h.loadingIds.clear();
  h.errors = {};
  h.isMobile = false;
  h.tasks = {
    'task-1': makeTask('task-1', 'Родитель'),
    'task-2': makeTask('task-2', 'Подзадача A'),
    'task-3': makeTask('task-3', 'Подзадача B'),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TaskCard — левая панель подзадач не закрывается при переходах (#1879)', () => {
  it('сохраняет открытую панель ветки, дерево и историю «Назад» даже через промежуточную загрузку подзадачи', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { rerender } = render(<TaskCard taskId="task-1" />);

      // 1. Открываем панель ветки и меняем локальное состояние дерева (свёрнутость узла).
      fireEvent.click(screen.getByRole('button', { name: 'ветка' }));
      const drawer = screen.getByTestId('branch-drawer');
      expect(drawer.getAttribute('data-root-id')).toBe('task-1');
      expect(drawer.getAttribute('data-current-id')).toBe('task-1');
      expect((screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      fireEvent.click(screen.getByRole('button', { name: 'свернуть-узел' }));
      expect(drawer.getAttribute('data-tree-state')).toBe('collapsed');

      // 2. Переход к подзадаче 2, пока её данные ещё грузятся (isLoading=true).
      h.loadingIds.add('task-2');
      fireEvent.click(screen.getByRole('button', { name: 'подзадача-2' }));
      expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'task', id: 'task-2' });

      rerender(<TaskCard taskId="task-2" />);
      // Справа — скелетон, слева — та же живая открытая панель без ремаунта!
      expect(screen.getByTestId('task-skeleton')).not.toBeNull();
      const drawerWhileLoading = screen.getByTestId('branch-drawer');
      expect(drawerWhileLoading.getAttribute('data-root-id')).toBe('task-1');
      expect(drawerWhileLoading.getAttribute('data-current-id')).toBe('task-2');
      expect(drawerWhileLoading.getAttribute('data-tree-state')).toBe('collapsed');
      const slotWhileLoading = drawerWhileLoading.closest('[aria-hidden]');
      expect(slotWhileLoading?.getAttribute('aria-hidden')).toBe('false');

      // 3. Данные подзадачи 2 пришли — панель осталась открытой, «Назад» активна.
      h.loadingIds.delete('task-2');
      rerender(<TaskCard taskId="task-2" />);
      expect(screen.getByTestId('data-panel').getAttribute('data-branch-open')).toBe('true');
      const backBtn = screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement;
      expect(backBtn.disabled).toBe(false);

      // 4. Клик «Назад» возвращает на task-1 и сохраняет панель открытой.
      fireEvent.click(backBtn);
      expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'task', id: 'task-1' });
      rerender(<TaskCard taskId="task-1" />);
      expect(screen.getByTestId('branch-drawer').getAttribute('data-current-id')).toBe('task-1');
      expect((screen.getByRole('button', { name: 'назад' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('сбрасывает локальные черновики панели данных и вкладок (W16-06) при смене задачи, не трогая панель ветки', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { rerender } = render(<TaskCard taskId="task-1" />);

      const dataInput = screen.getByLabelText('Черновик данных') as HTMLInputElement;
      const chatInput = screen.getByLabelText('Черновик чата') as HTMLInputElement;
      fireEvent.change(dataInput, { target: { value: 'несохранённое поле' } });
      fireEvent.change(chatInput, { target: { value: 'черновик сообщения' } });
      expect(dataInput.value).toBe('несохранённое поле');
      expect(chatInput.value).toBe('черновик сообщения');

      // Переход к подзадаче из блока «Подзадачи» в теле карточки открывает панель ветки.
      fireEvent.click(screen.getByRole('button', { name: 'открыть-подзадачу-из-тела' }));
      expect(h.replaceTopCard).toHaveBeenLastCalledWith({ kind: 'task', id: 'task-2' });

      // Имитация keepPreviousData: taskId уже 'task-2', но useTaskDetail ещё отдаёт старый task-1.
      const prevTask2 = h.tasks['task-2'];
      h.tasks['task-2'] = h.tasks['task-1'];
      rerender(<TaskCard taskId="task-2" />);
      // На старых данных панели не перемонтируются преждевременно; черновик сбрасывается ровно по приходу task-2.
      expect((screen.getByLabelText('Черновик данных') as HTMLInputElement).value).toBe(
        'несохранённое поле',
      );

      h.tasks['task-2'] = prevTask2;
      rerender(<TaskCard taskId="task-2" />);

      // Черновики тела/чата сброшены, а панель ветки открыта и хранит корень task-1.
      expect((screen.getByLabelText('Черновик данных') as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText('Черновик чата') as HTMLInputElement).value).toBe('');
      expect(screen.getByTestId('branch-drawer').getAttribute('data-root-id')).toBe('task-1');
      expect(screen.getByTestId('data-panel').getAttribute('data-branch-open')).toBe('true');

      // Разделители ресайза ветки/данных и кнопка раскладки работают на десктопе.
      const separators = screen.getAllByRole('separator');
      fireEvent.pointerDown(separators[0]!);
      fireEvent.doubleClick(separators[separators.length - 1]!);
    } finally {
      spy.mockRestore();
    }
  });

  it('при 404 подзадачи оставляет левую панель ветки живой для возврата, а на мобильном рендерит 404/скелетон/карточку', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { rerender } = render(<TaskCard taskId="task-1" />);
      fireEvent.click(screen.getByRole('button', { name: 'ветка' }));

      // Десктоп: переход на удалённую задачу (404) сохраняет ветку открытой.
      h.tasks['task-404'] = undefined;
      h.errors['task-404'] = new ApiError('NOT_FOUND', 'Не найдено', 404);
      rerender(<TaskCard taskId="task-404" />);
      expect(screen.getByTestId('branch-drawer').getAttribute('data-current-id')).toBe('task-404');

      // Мобильный режим: 404, скелетон и сама мобильная карточка.
      h.isMobile = true;
      rerender(<TaskCard taskId="task-404" />);
      expect(screen.queryByTestId('branch-drawer')).toBeNull();

      h.loadingIds.add('task-2');
      rerender(<TaskCard taskId="task-2" />);
      expect(screen.getByTestId('task-skeleton')).not.toBeNull();

      h.loadingIds.delete('task-2');
      rerender(<TaskCard taskId="task-2" />);
      expect(screen.getByTestId('mobile-task-card').getAttribute('data-task-id')).toBe('task-2');
    } finally {
      spy.mockRestore();
    }
  });
});
