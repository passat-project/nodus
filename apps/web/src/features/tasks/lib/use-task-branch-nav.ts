import { useCallback, useRef, useState } from 'react';

import { useReplaceTopCard } from '../../../app/shell/use-card-stack.js';

/**
 * Навигация по ветке подзадач и связей внутри одной карточки задачи:
 * хранит корень, стек переходов назад и состояние открытия панели ветки.
 * Побочный эффект `replaceTopCard` вынесен наружу из updater'а `setState`
 * (чистота StrictMode + защита от двойного быстрого клика «Назад», #1879).
 */
export function useTaskBranchNav(taskId: string) {
  const replaceTopCard = useReplaceTopCard();
  const [rootId] = useState(taskId);
  const [history, setHistory] = useState<string[]>([]);
  const historyRef = useRef<string[]>([]);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchMounted, setBranchMounted] = useState(false);

  const navigateInCard = useCallback(
    (id: string) => {
      if (id === taskId) return;
      const next = [...historyRef.current, taskId];
      historyRef.current = next;
      setHistory(next);
      setBranchMounted(true);
      setBranchOpen(true);
      replaceTopCard({ kind: 'task', id });
    },
    [taskId, replaceTopCard],
  );

  const navigateBack = useCallback(() => {
    const current = historyRef.current;
    const target = current[current.length - 1];
    if (!target) return;
    const next = current.slice(0, -1);
    historyRef.current = next;
    setHistory(next);
    replaceTopCard({ kind: 'task', id: target });
  }, [replaceTopCard]);

  const closeBranch = useCallback(() => setBranchOpen(false), []);

  const toggleBranch = useCallback(() => {
    setBranchMounted(true);
    setBranchOpen((prev) => !prev);
  }, []);

  return {
    rootId,
    history,
    branchOpen,
    branchMounted,
    navigateInCard,
    navigateBack,
    closeBranch,
    toggleBranch,
  };
}
