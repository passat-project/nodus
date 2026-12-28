// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectKanban } from './project-kanban.js';

/**
 * #330: колонка проектного канбана перезапрашивается на загруженную глубину —
 * `feedUrl` обязан прокинуть `limit` из движка доски в URL фида (иначе
 * перезапрос после WS-события снова возьмёт первую страницу и хвост потеряется).
 */

// Заглушка ResizeObserver для jsdom: при пустом списке стадий рендерится BoardScroller.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type FeedUrl = (stageId: string, cursor: string | null, limit: number) => string;

const { useTaskStagesMock, state } = vi.hoisted(() => ({
  useTaskStagesMock: vi.fn(() => ({ data: [] })),
  state: { captured: null as null | { feedUrl: FeedUrl } },
}));

vi.mock('../../../shared/ui/board/use-kanban-board.js', () => ({
  useKanbanBoard: (props: { feedUrl: FeedUrl }) => {
    state.captured = props;
    return { ready: false, items: [] };
  },
}));
vi.mock('../api/projects-api.js', () => ({
  useMoveProjectTask: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../shared/api/task-stages.js', () => ({ useTaskStages: useTaskStagesMock }));
vi.mock('../../../shared/api/process-types-api.js', () => ({
  defaultTaskType: () => undefined,
  useAliveProcessTypes: () => ({ data: [] }),
}));
vi.mock('../../../shared/tasks/quick-create.js', () => ({ useQuickCreate: () => ({}) }));
vi.mock('../../../shared/tasks/quick-create-stages.js', () => ({
  useQuickCreateStagesForTypes: () => new Set<string>(['s-open']),
}));
// Реестр вида грузит определения атрибутов (#632) — тесту фида не нужен.
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('../../../shared/views/use-view-fields.js', () => ({
  useViewFields: () => ({ isVisible: () => true }),
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));

afterEach(cleanup);

describe('ProjectKanban: feedUrl прокидывает глубину колонки и серверный фильтр (#330, #1319)', () => {
  it('limit из движка доски и serverFilter доходят до URL фида и useTaskStages', () => {
    render(
      <ProjectKanban projectId="p1" serverFilter={{ filterTree: null, closedSliceDays: 14 }} />,
    );
    expect(state.captured).not.toBeNull();
    expect(useTaskStagesMock).toHaveBeenCalledWith({
      scope: 'all',
      projectId: 'p1',
      typeId: undefined,
      filterTree: null,
      viewId: undefined,
      recentClosedDays: 14,
    });

    expect(state.captured?.feedUrl('s1', null, 42)).toBe(
      '/tasks?stageId=s1&projectId=p1&scope=all&limit=42&recentClosedDays=14',
    );
    expect(state.captured?.feedUrl('s1', 'c1', 100)).toBe(
      '/tasks?stageId=s1&projectId=p1&scope=all&limit=100&cursor=c1&recentClosedDays=14',
    );
  });

  it('серверный поиск (#956) доходит до URL фида колонки без хардкода 14 дней', () => {
    render(<ProjectKanban projectId="p1" search="Смета" />);

    expect(state.captured?.feedUrl('s1', null, 42)).toBe(
      '/tasks?stageId=s1&projectId=p1&scope=all&limit=42&search=%D0%A1%D0%BC%D0%B5%D1%82%D0%B0',
    );
  });
});
