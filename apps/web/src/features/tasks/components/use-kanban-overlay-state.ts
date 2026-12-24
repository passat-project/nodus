import { useCallback, useRef, useState } from 'react';

import type { TransitionWindowError } from '../../../shared/workflow/transition-window/transition-window.js';
import type {
  BlockedDialogState,
  MoveCallbacks,
  PendingWindowState,
  TargetPickerState,
} from './kanban-action-overlays.js';

/** Безопасный откат DnD-переноса, чей оверлей был закрыт или перезаписан. */
function rollbackDnd(dnd: MoveCallbacks | undefined): void {
  if (!dnd) return;
  dnd.onError();
  dnd.onSettled();
}

/**
 * Управляет тремя взаимоисключающими оверлеями быстрых действий канбана
 * (`windowState`, `blockedDialog`, `targetPicker`). Перед перезаписью любого
 * активного оверлея синхронно откатывает `dnd` предыдущего, чтобы замок доски
 * никогда не терял `onSettled()`.
 */
export function useKanbanOverlayState() {
  const [windowState, setWindowState] = useState<PendingWindowState | null>(null);
  const [windowError, setWindowError] = useState<TransitionWindowError | null>(null);
  const [blockedDialog, setBlockedDialog] = useState<BlockedDialogState | null>(null);
  const [targetPicker, setTargetPicker] = useState<TargetPickerState | null>(null);
  const activeRef = useRef<{
    window: PendingWindowState | null;
    blocked: BlockedDialogState | null;
    picker: TargetPickerState | null;
  }>({ window: null, blocked: null, picker: null });

  /** Откатывает `dnd` и закрывает все активные оверлеи, кроме переданного `keepDnd`. */
  const clearConflicting = useCallback((keepDnd?: MoveCallbacks) => {
    const active = activeRef.current;
    if (active.window) {
      const prevDnd = active.window.kind === 'transition' ? active.window.dnd : undefined;
      active.window = null;
      setWindowState(null);
      setWindowError(null);
      if (prevDnd && prevDnd !== keepDnd) rollbackDnd(prevDnd);
    }
    if (active.blocked) {
      const prevDnd = active.blocked.dnd;
      active.blocked = null;
      setBlockedDialog(null);
      if (prevDnd && prevDnd !== keepDnd) rollbackDnd(prevDnd);
    }
    if (active.picker) {
      const prevDnd = active.picker.dnd;
      active.picker = null;
      setTargetPicker(null);
      if (prevDnd !== keepDnd) rollbackDnd(prevDnd);
    }
  }, []);

  const openWindow = useCallback(
    (state: PendingWindowState) => {
      const incomingDnd = state.kind === 'transition' ? state.dnd : undefined;
      clearConflicting(incomingDnd);
      activeRef.current.window = state;
      setWindowError(null);
      setWindowState(state);
    },
    [clearConflicting],
  );

  const openBlockedDialog = useCallback(
    (state: BlockedDialogState) => {
      clearConflicting(state.dnd);
      activeRef.current.blocked = state;
      setBlockedDialog(state);
    },
    [clearConflicting],
  );

  const openTargetPicker = useCallback(
    (state: TargetPickerState) => {
      clearConflicting(state.dnd);
      activeRef.current.picker = state;
      setTargetPicker(state);
    },
    [clearConflicting],
  );

  const closeWindow = useCallback(() => {
    const current = activeRef.current.window;
    activeRef.current.window = null;
    if (current?.kind === 'transition') rollbackDnd(current.dnd);
    setWindowState(null);
    setWindowError(null);
  }, []);

  const clearWindow = useCallback(() => {
    activeRef.current.window = null;
    setWindowState(null);
  }, []);

  const closeBlockedDialog = useCallback(() => {
    const current = activeRef.current.blocked;
    activeRef.current.blocked = null;
    rollbackDnd(current?.dnd);
    setBlockedDialog(null);
  }, []);

  const clearBlockedDialog = useCallback(() => {
    activeRef.current.blocked = null;
    setBlockedDialog(null);
  }, []);

  const cancelTargetPicker = useCallback(() => {
    const current = activeRef.current.picker;
    if (!current) return;
    activeRef.current.picker = null;
    rollbackDnd(current.dnd);
    setTargetPicker(null);
  }, []);

  const clearTargetPicker = useCallback(() => {
    activeRef.current.picker = null;
    setTargetPicker(null);
  }, []);

  const hasActiveOverlay = windowState !== null || blockedDialog !== null || targetPicker !== null;

  return {
    windowState,
    windowError,
    setWindowError,
    blockedDialog,
    targetPicker,
    hasActiveOverlay,
    openWindow,
    openBlockedDialog,
    openTargetPicker,
    closeWindow,
    clearWindow,
    closeBlockedDialog,
    clearBlockedDialog,
    cancelTargetPicker,
    clearTargetPicker,
  };
}
