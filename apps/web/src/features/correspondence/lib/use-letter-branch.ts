import { useCallback, useEffect, useRef, useState } from 'react';

import { useReplaceTopCard } from '../../../app/shell/use-card-stack.js';

/**
 * Сессия навигации «ёлочки» карточки письма (#461, В1/В6): панель
 * монтируется раз и живёт при переходах (состояние раскрытий и история не
 * теряются); корень — СТАРТОВОЕ письмо карточки (карта дерева стабильна),
 * переходы — заменой верхней карточки стека (ADR-0009: стек не растёт,
 * один Escape закрывает всё). Синхронные `historyRef`/`currentIdRef` защищают
 * историю от дублей и гонок при быстрых двойных кликах до коммита роутера
 * (#1879, #1887).
 */
export function useLetterBranch(letterId: string) {
  const replaceTopCard = useReplaceTopCard();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [rootId] = useState(letterId);
  const [history, setHistory] = useState<string[]>([]);
  const historyRef = useRef<string[]>([]);
  const currentIdRef = useRef<string>(letterId);

  useEffect(() => {
    currentIdRef.current = letterId;
  }, [letterId]);

  const navigate = useCallback(
    (id: string) => {
      const current = currentIdRef.current;
      if (id === current) return;
      const next = [...historyRef.current, current];
      historyRef.current = next;
      currentIdRef.current = id;
      setHistory(next);
      setMounted(true);
      setOpen(true);
      replaceTopCard({ kind: 'letter', id });
    },
    [replaceTopCard],
  );

  // Переход — вне updater'а состояния: updater обязан быть чистым (StrictMode
  // зовёт его дважды — двойная замена карточки).
  const back = useCallback(() => {
    const current = historyRef.current;
    const previous = current[current.length - 1];
    if (!previous) return;
    const next = current.slice(0, -1);
    historyRef.current = next;
    currentIdRef.current = previous;
    setHistory(next);
    replaceTopCard({ kind: 'letter', id: previous });
  }, [replaceTopCard]);

  const toggle = useCallback(() => {
    setMounted(true);
    setOpen((current) => !current);
  }, []);

  const close = useCallback(() => setOpen(false), []);

  return { open, mounted, rootId, canBack: history.length > 0, navigate, back, toggle, close };
}
