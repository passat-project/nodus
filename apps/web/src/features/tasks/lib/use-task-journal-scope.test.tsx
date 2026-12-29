// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { FilterGroup, SavedViewTaskScope } from '@nodus/contracts';

import {
  resolveWorkspaceTaskScopes,
  useTaskJournalScope,
  type ManualJournalScope,
} from './use-task-journal-scope.js';

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user?: { id: string } }) => unknown) =>
    selector({ user: { id: ME } }),
}));

describe('useTaskJournalScope (#1962)', () => {
  it('управляет ручным переключением охвата, applyExplicitTaskScope и очередями', () => {
    const onChangeMode = vi.fn();
    const onChangeRole = vi.fn();
    const onChangeTypeId = vi.fn();
    const setFilter = vi.fn();
    const setFilters = vi.fn();

    const otherTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'rule',
          field: 'assignee',
          op: 'in',
          value: [{ kind: 'user', id: OTHER }],
        },
      ],
    };

    const { result, rerender } = renderHook(
      (props: { selectedTypeId?: string; filters: Record<string, unknown> }) => {
        const [manualScope, setManualScope] = useState<ManualJournalScope | null>(null);
        return useTaskJournalScope({
          baseMode: 'all_mine',
          role: undefined,
          deciderActive: false,
          selectedTypeId: props.selectedTypeId,
          filters: props.filters as never,
          activeViewId: 'v1',
          activeBuiltinId: null,
          activeViewTaskScope: undefined,
          fullTree: otherTree,
          manualScope,
          setManualScope,
          onChangeMode,
          onChangeRole,
          onChangeTypeId,
          setFilter,
          setFilters,
        });
      },
      {
        initialProps: { selectedTypeId: 'type-1', filters: { scope: 'all' } } as {
          selectedTypeId?: string;
          filters: Record<string, unknown>;
        },
      },
    );

    expect(result.current.effectiveMode).toBe('all');
    act(() => result.current.handleChangeMode('all_mine'));
    expect(setFilter).toHaveBeenCalledWith('scope', undefined);
    expect(onChangeMode).toHaveBeenCalledWith('all_mine');

    rerender({ selectedTypeId: 'type-1', filters: {} });
    expect(result.current.effectiveMode).toBe('all_mine');

    // applyExplicitTaskScope('mine') при чужом акторе удерживает all_mine, а 'all' переключает в all.
    act(() =>
      result.current.applyExplicitTaskScope('all', {
        activeViewId: 'v1',
        taskScope: undefined,
        tree: otherTree,
      }),
    );
    expect(result.current.effectiveMode).toBe('all');
    act(() =>
      result.current.applyExplicitTaskScope('mine', {
        activeViewId: 'v1',
        taskScope: undefined,
        tree: otherTree,
      }),
    );
    expect(result.current.effectiveMode).toBe('all_mine');

    act(() => result.current.toggleAttention());
    expect(onChangeTypeId).toHaveBeenCalledWith(undefined);
    rerender({ selectedTypeId: undefined, filters: {} });
    expect(setFilters).toHaveBeenCalledWith({ scope: 'my_unread' });

    act(() => result.current.toggleOverdue());
    expect(onChangeRole).toHaveBeenCalledWith(undefined);
    expect(setFilters).toHaveBeenLastCalledWith({ scope: 'my_overdue' });

    rerender({ selectedTypeId: undefined, filters: { scope: 'my_overdue' } });
    act(() => result.current.toggleOverdue());
    expect(setFilter).toHaveBeenLastCalledWith('scope', undefined);

    rerender({ selectedTypeId: undefined, filters: { scope: 'my_unread' } });
    act(() => result.current.toggleAttention());
    expect(setFilter).toHaveBeenLastCalledWith('scope', undefined);

    // Переключение на «Требует действия» и возврат в «Требует внимания» (#2028).
    act(() => result.current.handleChangeMode('my_actions'));
    expect(setFilter).toHaveBeenLastCalledWith('scope', 'my_actions');
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');
    rerender({ selectedTypeId: undefined, filters: {} });
    act(() => result.current.toggleAttention());
    expect(setFilters).toHaveBeenLastCalledWith({ scope: 'my_unread' });
    rerender({ selectedTypeId: 'type-2', filters: {} });
    act(() => result.current.toggleOverdue());
    expect(onChangeTypeId).toHaveBeenCalledTimes(2);
    rerender({ selectedTypeId: undefined, filters: {} });
    expect(setFilters).toHaveBeenLastCalledWith({ scope: 'my_overdue' });
  });

  it('синхронизирует baseMode с taskScope вида, сбрасывает узкую роль и откатывает при сбросе/размонтировании', () => {
    const onChangeMode = vi.fn();
    const onChangeRole = vi.fn();
    type Props = {
      activeViewId: string | null;
      activeBuiltinId: string | null;
      activeViewTaskScope?: SavedViewTaskScope;
      filters: Record<string, unknown>;
      fullTree: FilterGroup | null;
    };

    const { rerender, unmount } = renderHook(
      (props: Props) => {
        const [manualScope, setManualScope] = useState<ManualJournalScope | null>(null);
        return useTaskJournalScope({
          baseMode: 'all_mine',
          role: 'creator',
          deciderActive: false,
          selectedTypeId: undefined,
          filters: props.filters as never,
          activeViewId: props.activeViewId,
          activeBuiltinId: props.activeBuiltinId,
          activeViewTaskScope: props.activeViewTaskScope,
          fullTree: props.fullTree,
          manualScope,
          setManualScope,
          onChangeMode,
          onChangeRole,
          onChangeTypeId: vi.fn(),
          setFilter: vi.fn(),
          setFilters: vi.fn(),
        });
      },
      {
        initialProps: {
          activeViewId: null,
          activeBuiltinId: null,
          activeViewTaskScope: undefined,
          filters: {},
          fullTree: null,
        } as Props,
      },
    );

    // Активация вида с taskScope='all' сбрасывает узкую роль и включает mode='all'.
    rerender({
      activeViewId: 'v-all',
      activeBuiltinId: null,
      activeViewTaskScope: 'all',
      filters: { stage: 's1' },
      fullTree: null,
    });
    expect(onChangeRole).toHaveBeenCalledWith(undefined);
    expect(onChangeMode).toHaveBeenLastCalledWith('all');

    // Полный сброс фильтров откатывает baseMode обратно в all_mine.
    rerender({
      activeViewId: null,
      activeBuiltinId: null,
      activeViewTaskScope: undefined,
      filters: {},
      fullTree: null,
    });
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');

    // Повторное включение вида + переключение на другой вид без taskScope откатывает в all_mine.
    rerender({
      activeViewId: 'v-all-2',
      activeBuiltinId: null,
      activeViewTaskScope: 'all',
      filters: { stage: 's1' },
      fullTree: null,
    });
    expect(onChangeMode).toHaveBeenLastCalledWith('all');
    rerender({
      activeViewId: 'v-plain',
      activeBuiltinId: null,
      activeViewTaskScope: undefined,
      filters: { stage: 's2' },
      fullTree: null,
    });
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');

    // При размонтировании (смена Список ↔ Канбан) активный modeFromView откатывается в all_mine.
    rerender({
      activeViewId: 'v-all-3',
      activeBuiltinId: null,
      activeViewTaskScope: 'all',
      filters: { stage: 's1' },
      fullTree: null,
    });
    expect(onChangeMode).toHaveBeenLastCalledWith('all');
    unmount();
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');
  });

  it('очищает устаревший manualScope при смене fullTree и откатывает applyExplicitTaskScope при сбросе вида', () => {
    const onChangeMode = vi.fn();
    const otherTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'assignee', op: 'in', value: [{ kind: 'user', id: OTHER }] }],
    };
    const { result, rerender } = renderHook(
      (props: { activeViewId: string | null; fullTree: FilterGroup | null }) => {
        const [manualScope, setManualScope] = useState<ManualJournalScope | null>(null);
        const scope = useTaskJournalScope({
          baseMode: 'all_mine',
          role: undefined,
          deciderActive: false,
          selectedTypeId: undefined,
          filters: {},
          activeViewId: props.activeViewId,
          activeBuiltinId: null,
          activeViewTaskScope: undefined,
          fullTree: props.fullTree,
          manualScope,
          setManualScope,
          onChangeMode,
          onChangeRole: vi.fn(),
          onChangeTypeId: vi.fn(),
          setFilter: vi.fn(),
          setFilters: vi.fn(),
        });
        return {
          ...scope,
          manualScope,
          scopes: resolveWorkspaceTaskScopes(manualScope, 'all_mine'),
        };
      },
      {
        initialProps: { activeViewId: null, fullTree: null } as {
          activeViewId: string | null;
          fullTree: FilterGroup | null;
        },
      },
    );

    act(() => result.current.handleChangeMode('all_mine'));
    expect(result.current.scopes.manualTaskScope).toBe('mine');
    expect(result.current.scopes.defaultTaskScope).toBeUndefined();
    expect(resolveWorkspaceTaskScopes(null, 'all_mine', 'creator').manualTaskScope).toBe('mine');

    rerender({ activeViewId: null, fullTree: otherTree });
    expect(result.current.manualScope).toBeNull();
    expect(result.current.scopes.manualTaskScope).toBeUndefined();
    expect(result.current.effectiveMode).toBe('all');

    // Применение расширенного фильтра с правилами и taskScope='all' откатывается в all_mine после полного сброса.
    act(() =>
      result.current.applyExplicitTaskScope('all', {
        activeViewId: null,
        taskScope: undefined,
        tree: otherTree,
      }),
    );
    expect(onChangeMode).toHaveBeenLastCalledWith('all');
    rerender({ activeViewId: null, fullTree: null });
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');

    // Явное применение 'all' с пустым деревом НЕ должно откатываться эффектом isCleared.
    onChangeMode.mockClear();
    act(() =>
      result.current.applyExplicitTaskScope('all', {
        activeViewId: null,
        taskScope: undefined,
        tree: { kind: 'group', logic: 'and', items: [] },
      }),
    );
    expect(onChangeMode).toHaveBeenLastCalledWith('all');
    expect(onChangeMode).not.toHaveBeenCalledWith('all_mine');
  });
});
