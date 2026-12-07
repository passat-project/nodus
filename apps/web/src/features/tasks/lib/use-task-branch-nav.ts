import { useCallback, useState } from 'react';

import { useReplaceTopCard } from '../../../app/shell/use-card-stack.js';

/**
 * Навигация по ветке подзадач и связей внутри одной карточки задачи:
 * хранит корень, стек переходов назад и состояние открытия панели ветки.
 */
export function useTaskBranchNav(taskId: string) {
  const replaceTopCard = useReplaceTopCard();
  const [rootId] = useState(taskId);
  const [history, setHistory] = useState<string[]>([]);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchMounted, setBranchMounted] = useState(false);

  const navigateInCard = useCallback(
    (id: string) => {
      if (id === taskId) return;
      setHistory((prev) => [...prev, taskId]);
      setBranchMounted(true);
      setBranchOpen(true);
      replaceTopCard({ kind: 'task', id });
    },
    [taskId, replaceTopCard],
  );

  const navigateBack = useCallback(() => {
    setHistory((prev) => {
      const target = prev[prev.length - 1];
      if (!target) return prev;
      replaceTopCard({ kind: 'task', id: target });
      return prev.slice(0, -1);
    });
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
