import { useCallback, useEffect, useRef, useState } from 'react';

import { useReplaceTopCard } from '../../../app/shell/use-card-stack.js';

export type TaskBranchTab = 'subtasks' | 'relations';

/**
 * Навигация по ветке подзадач и связей внутри одной карточки задачи:
 * хранит корень, стек переходов назад, активную вкладку и состояние открытия панели.
 * Побочный эффект `replaceTopCard` вынесен наружу из updater'а `setState`
 * (чистота StrictMode), а синхронные `historyRef` + `currentIdRef` защищают
 * историю от дублей и гонок при быстрых двойных кликах до коммита роутера (#1879).
 * `resetRoot` обновляет корень ветки после смены/открепления родителя (#1965),
 * чтобы открытая задача не пропадала из левой панели.
 */
export function useTaskBranchNav(taskId: string) {
  const replaceTopCard = useReplaceTopCard();
  const [rootId, setRootId] = useState(taskId);
  const [history, setHistory] = useState<string[]>([]);
  const historyRef = useRef<string[]>([]);
  const currentIdRef = useRef<string>(taskId);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchMounted, setBranchMounted] = useState(false);
  const [activeTab, setActiveTab] = useState<TaskBranchTab>('subtasks');

  useEffect(() => {
    currentIdRef.current = taskId;
  }, [taskId]);

  const navigateInCard = useCallback(
    (id: string, opts?: { tab?: TaskBranchTab }) => {
      const current = currentIdRef.current;
      if (id === current) return;
      const next = [...historyRef.current, current];
      historyRef.current = next;
      currentIdRef.current = id;
      setHistory(next);
      if (opts?.tab) setActiveTab(opts.tab);
      setBranchMounted(true);
      setBranchOpen(true);
      replaceTopCard({ kind: 'task', id });
    },
    [replaceTopCard],
  );

  const navigateBack = useCallback(() => {
    const current = historyRef.current;
    const target = current[current.length - 1];
    if (!target) return;
    const next = current.slice(0, -1);
    historyRef.current = next;
    currentIdRef.current = target;
    setHistory(next);
    replaceTopCard({ kind: 'task', id: target });
  }, [replaceTopCard]);

  const resetRoot = useCallback((nextRootId: string) => {
    setRootId(nextRootId);
  }, []);

  const closeBranch = useCallback(() => setBranchOpen(false), []);

  const toggleBranch = useCallback(() => {
    setBranchMounted(true);
    setBranchOpen((prev) => !prev);
  }, []);

  return {
    rootId,
    history,
    activeTab,
    setActiveTab,
    branchOpen,
    branchMounted,
    navigateInCard,
    navigateBack,
    resetRoot,
    closeBranch,
    toggleBranch,
  };
}
