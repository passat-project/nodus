import { useEffect, useMemo, useRef } from 'react';
import type { FilterGroup, SavedViewTaskScope, TaskListMode } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import type { FilterState } from '../../../shared/views/list-filters.js';
import {
  buildFilterScopeSig,
  buildQueueToggleFilters,
  resolveJournalEffectiveMode,
} from './task-journal-helpers.js';

/** Запись ручного переопределения охвата, привязанная к сигнатуре фильтра (#1962). */
export interface ManualJournalScope {
  sig: string;
  mode: 'all_mine' | 'all';
}

/** Колбэк явного применения охвата задач из расширенного фильтра (#1962). */
export type ApplyTaskScopeHandler = (
  scope: SavedViewTaskScope,
  target?: {
    activeViewId: string | null;
    taskScope?: SavedViewTaskScope;
    tree: FilterGroup | null;
  },
) => void;

/** Вычисляет ручной (`manualTaskScope`) и базовый (`defaultTaskScope`) охваты для `useFilterWorkspace` (#1962). */
export function resolveWorkspaceTaskScopes(
  manualScope: ManualJournalScope | null,
  baseMode: TaskListMode,
  narrowRole?: string,
): { manualTaskScope?: SavedViewTaskScope; defaultTaskScope?: SavedViewTaskScope } {
  return {
    manualTaskScope: manualScope
      ? manualScope.mode === 'all'
        ? 'all'
        : 'mine'
      : narrowRole
        ? 'mine'
        : undefined,
    defaultTaskScope: baseMode === 'all' ? 'all' : undefined,
  };
}

/**
 * Управляет эффективным охватом журнала задач («Все мои» ↔ «Все доступные», #1962)
 * и быстрыми переключателями «Требует действия» / «Просрочено» с отложенным сбросом типа.
 */
export function useTaskJournalScope(params: {
  baseMode: TaskListMode;
  role: string | undefined;
  deciderActive: boolean;
  selectedTypeId: string | undefined;
  filters: FilterState;
  activeViewId: string | null;
  activeBuiltinId: string | null;
  activeViewTaskScope: SavedViewTaskScope | undefined;
  fullTree: FilterGroup | null;
  manualScope: ManualJournalScope | null;
  setManualScope: (next: ManualJournalScope | null) => void;
  onChangeMode: (next: TaskListMode) => void;
  onChangeRole: (next: undefined) => void;
  onChangeTypeId: (next: undefined) => void;
  setFilter: (id: string, value: FilterState[string]) => void;
  setFilters: (next: FilterState) => void;
}) {
  const {
    baseMode,
    role,
    deciderActive,
    selectedTypeId,
    filters,
    activeViewId,
    activeBuiltinId,
    activeViewTaskScope,
    fullTree,
    manualScope,
    setManualScope,
    onChangeMode,
    onChangeRole,
    onChangeTypeId,
    setFilter,
    setFilters,
  } = params;
  const currentUserId = useAuthStore((s) => s.user?.id);
  const pendingScopeRef = useRef<'my_unread' | 'my_overdue' | null>(null);
  const syncedViewScopeKeyRef = useRef<string | null>(null);
  // Признак того, что `baseMode === 'all'` был включён от `SavedView.taskScope`, а не вручную.
  const modeFromViewRef = useRef(false);
  const onChangeModeRef = useRef(onChangeMode);

  useEffect(() => {
    onChangeModeRef.current = onChangeMode;
  }, [onChangeMode]);

  useEffect(() => {
    if (!selectedTypeId && pendingScopeRef.current) {
      const scope = pendingScopeRef.current;
      pendingScopeRef.current = null;
      setFilters({ scope });
    }
  }, [selectedTypeId, setFilters]);

  // При размонтировании (переключение Список ↔ Канбан) откатываем `all`, пришедший от вида.
  useEffect(
    () => () => {
      if (modeFromViewRef.current) onChangeModeRef.current('all_mine');
    },
    [],
  );

  // Синхронизируем `baseMode` с `SavedView.taskScope` и откатываем его при сбросе/пресете/смене вида (#1962).
  useEffect(() => {
    const viewKey = activeViewId ? `${activeViewId}|${activeViewTaskScope ?? ''}` : null;
    if (viewKey) {
      if (viewKey !== syncedViewScopeKeyRef.current) {
        syncedViewScopeKeyRef.current = viewKey;
        if (activeViewTaskScope === 'all') {
          modeFromViewRef.current = true;
          setManualScope(null);
          onChangeRole(undefined);
          onChangeMode('all');
        } else if (activeViewTaskScope === 'mine') {
          modeFromViewRef.current = false;
          setManualScope(null);
          onChangeMode('all_mine');
        } else if (modeFromViewRef.current) {
          modeFromViewRef.current = false;
          onChangeMode('all_mine');
        }
      }
      return;
    }

    syncedViewScopeKeyRef.current = null;
    const isNonAllBuiltin = activeBuiltinId !== null && filters.scope !== 'all';
    const isCleared = !fullTree && Object.keys(filters).length === 0;
    if (modeFromViewRef.current && (isNonAllBuiltin || isCleared)) {
      modeFromViewRef.current = false;
      onChangeMode('all_mine');
    }
  }, [
    activeBuiltinId,
    activeViewId,
    activeViewTaskScope,
    filters,
    fullTree,
    onChangeMode,
    onChangeRole,
    setManualScope,
  ]);

  const filterScopeSig = useMemo(
    () => buildFilterScopeSig(activeViewId, activeViewTaskScope, fullTree),
    [activeViewId, activeViewTaskScope, fullTree],
  );
  // Очищаем устаревший `manualScope` при смене фильтра, чтобы `resolveDefaultTaskScope` не возвращал старый выбор (#1962).
  useEffect(() => {
    if (manualScope && manualScope.sig !== filterScopeSig) {
      setManualScope(null);
    }
  }, [filterScopeSig, manualScope, setManualScope]);
  const manualModeOverride = manualScope?.sig === filterScopeSig ? manualScope.mode : null;
  const attentionActive = filters.scope === 'my_unread';
  const overdueActive = filters.scope === 'my_overdue';

  const effectiveMode = resolveJournalEffectiveMode(filters.scope, baseMode, {
    role: deciderActive ? undefined : role,
    activeViewTaskScope,
    fullTree,
    currentUserId,
    manualModeOverride,
  });

  /** Переключение охвата в шапке сбрасывает взаимоисключающие чипы без сброса сохранённого фильтра. */
  const handleChangeMode = (next: TaskListMode) => {
    if (next === 'my_actions') {
      modeFromViewRef.current = false;
      setManualScope(null);
      onChangeRole(undefined);
      setFilter('scope', 'my_actions');
      onChangeMode('all_mine');
      return;
    }
    if (
      attentionActive ||
      overdueActive ||
      filters.scope === 'my_actions' ||
      (next === 'all_mine' && filters.scope === 'all')
    ) {
      setFilter('scope', undefined);
    }
    modeFromViewRef.current = false;
    if (next === 'all' || next === 'all_mine') {
      setManualScope({ sig: filterScopeSig, mode: next });
    }
    onChangeMode(next);
  };

  /** Явное применение охвата из окна «Расширенный фильтр» с привязкой к новой сигнатуре (#1962). */
  const applyExplicitTaskScope = (
    nextScope: SavedViewTaskScope,
    target?: {
      activeViewId: string | null;
      taskScope?: SavedViewTaskScope;
      tree: FilterGroup | null;
    },
  ) => {
    const nextMode = nextScope === 'all' ? 'all' : 'all_mine';
    const hasFilterTarget = Boolean(
      target?.activeViewId || (target?.tree && target.tree.items.length > 0),
    );
    // Привязанный к виду или правилам охват «Все доступные» должен откатываться при сбросе/смене вида (#1962).
    modeFromViewRef.current = nextScope === 'all' && hasFilterTarget;
    const targetSig = target
      ? buildFilterScopeSig(target.activeViewId, target.taskScope, target.tree)
      : filterScopeSig;
    setManualScope({ sig: targetSig, mode: nextMode });
    onChangeMode(nextMode);
    onChangeRole(undefined);
  };

  /** Переключатель очереди «Требует внимания» (непрочитанные сообщения) со сбросом типа при необходимости (#2028). */
  const toggleAttention = () => {
    if (attentionActive) return setFilter('scope', undefined);
    onChangeRole(undefined);
    if (selectedTypeId) {
      pendingScopeRef.current = 'my_unread';
      onChangeTypeId(undefined);
      return;
    }
    setFilters(buildQueueToggleFilters(filters, 'my_unread'));
  };

  /** Переключатель очереди «Просрочено» со сбросом роли и типа при необходимости. */
  const toggleOverdue = () => {
    if (overdueActive) return setFilter('scope', undefined);
    onChangeRole(undefined);
    if (selectedTypeId) {
      pendingScopeRef.current = 'my_overdue';
      onChangeTypeId(undefined);
      return;
    }
    setFilters(buildQueueToggleFilters(filters, 'my_overdue'));
  };

  return {
    effectiveMode,
    attentionActive,
    overdueActive,
    handleChangeMode,
    applyExplicitTaskScope,
    toggleAttention,
    toggleOverdue,
  };
}
