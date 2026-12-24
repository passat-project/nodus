import { useEffect, useRef, useState } from 'react';

/** Страховка замка переносов: потребитель, не ответивший ни onError, ни
 *  onSettled (зависший запрос), не должен оставить доску без обновлений. */
const MOVE_LOCK_SAFETY_MS = 15_000;

/**
 * Замок фидов канбана на время перетаскивания и летящих переносов (#1051).
 * Для каждого переноса ведётся собственный `moveId` и независимый таймер
 * страховки: завершение одного переноса очищает только его таймер, а пока
 * открыт диалог перехода/выбора цели (`hasActiveOverlay`), страховка не
 * снимает замок преждевременно.
 */
export function useBoardMoveLock(hasActiveOverlay: boolean) {
  const lockRef = useRef(false);
  const draggingRef = useRef(false);
  const moveSeqRef = useRef(0);
  const moveTimers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const hasActiveOverlayRef = useRef(hasActiveOverlay);
  hasActiveOverlayRef.current = hasActiveOverlay;
  const [lockTick, setLockTick] = useState(0);

  const syncLock = () => {
    const next = draggingRef.current || moveTimers.current.size > 0;
    if (lockRef.current === next) return;
    lockRef.current = next;
    setLockTick((tick) => tick + 1);
  };

  useEffect(
    () => () => {
      for (const timer of moveTimers.current.values()) clearTimeout(timer);
      moveTimers.current.clear();
    },
    [],
  );

  /** Переключает флаг активного перетаскивания и синхронизирует замок. */
  const setDragging = (dragging: boolean) => {
    draggingRef.current = dragging;
    syncLock();
  };

  /** Регистрирует новый перенос с собственным таймером страховки и возвращает
   *  идемпотентную функцию снятия замка именно для этого `moveId`. */
  const beginMove = (onFirstSettle: () => void): (() => void) => {
    const moveId = ++moveSeqRef.current;
    const scheduleSafety = () => {
      const timer = setTimeout(() => {
        if (!moveTimers.current.has(moveId)) return;
        // Пока пользователь заполняет окно перехода или выбирает стадию, замок не снимаем.
        if (hasActiveOverlayRef.current) {
          scheduleSafety();
          return;
        }
        moveTimers.current.delete(moveId);
        syncLock();
      }, MOVE_LOCK_SAFETY_MS);
      moveTimers.current.set(moveId, timer);
    };
    scheduleSafety();
    syncLock();
    let settledOnce = false;
    return () => {
      if (settledOnce) return;
      settledOnce = true;
      const timer = moveTimers.current.get(moveId);
      if (timer !== undefined) {
        clearTimeout(timer);
        moveTimers.current.delete(moveId);
      }
      onFirstSettle();
      syncLock();
    };
  };

  return { lockRef, lockTick, setDragging, beginMove };
}
