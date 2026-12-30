import { Suspense, useEffect, useMemo, useRef, useState } from 'react';

import {
  TaskDraftGuardProvider,
  type TaskDraftGuardApi,
} from '../../shared/tasks/task-draft-guard.js';
import { UnsavedDraftDialog } from '../../shared/ui/unsaved-draft-dialog.js';
import { TaskFolderBreadcrumbs } from '../../features/tasks/components/task-folder-breadcrumbs.js';
import { TaskTitle } from '../../features/tasks/components/task-title.js';
import { LazyTaskCard } from './card-stack-lazy.js';
import { SliderPanel, type SliderPanelHandle, type SourceRect } from './slider-panel.js';

/** Запись карточки задачи в стеке слайдеров со стражем несохранённых черновиков
 *  описания, названия и результата (#1968). Вынесена из `card-stack-host.tsx` (I5). */
export function TaskCardEntry({
  id,
  source,
  onClose,
  dormant,
}: {
  id: string;
  source: SourceRect | undefined;
  onClose: () => void;
  dormant: boolean;
}) {
  const panelRef = useRef<SliderPanelHandle>(null);
  const dirtyKeysRef = useRef(new Set<string>());
  const leavingRef = useRef(false);
  const prevIdRef = useRef(id);
  const [askLeave, setAskLeave] = useState(false);

  // Смена задачи внутри того же слота стека (`replaceTopCard`) сбрасывает
  // реестр черновиков предыдущей задачи (не на первом маунте, чтобы не затереть
  // регистрацию дочерних `useTaskDraftDirty`, которые отрабатывают раньше родителя).
  useEffect(() => {
    if (prevIdRef.current === id) return;
    prevIdRef.current = id;
    dirtyKeysRef.current.clear();
    leavingRef.current = false;
    setAskLeave(false);
  }, [id]);

  const draftGuard = useMemo<TaskDraftGuardApi>(
    () => ({
      setDirty: (key, dirty) => {
        if (dirty) dirtyKeysRef.current.add(key);
        else dirtyKeysRef.current.delete(key);
      },
    }),
    [],
  );

  const closeGuard = (): boolean => {
    if (leavingRef.current || dormant || dirtyKeysRef.current.size === 0) return true;
    setAskLeave(true);
    return false;
  };

  return (
    <TaskDraftGuardProvider value={draftGuard}>
      <SliderPanel
        ref={panelRef}
        closeGuard={closeGuard}
        title={<TaskTitle key={id} taskId={id} />}
        subtitle={<TaskFolderBreadcrumbs key={id} taskId={id} />}
        onClose={onClose}
        sourceRect={source}
        fadeContent={false}
        dormant={dormant}
      >
        {/* Без `key={id}` на `LazyTaskCard` (#1879): при переходе по подзадачам
            через `replaceTopCard` сохраняются `useTaskBranchNav` и левая панель
            `CardBranchSlot`; сброс состояния тела задачи (W16-06) выполняется
            внутри `TaskCard` по `key={taskId}` на правой зоне. */}
        <Suspense fallback={null}>
          <LazyTaskCard taskId={id} />
        </Suspense>
      </SliderPanel>
      <UnsavedDraftDialog
        open={askLeave}
        onStay={() => setAskLeave(false)}
        onDiscard={() => {
          leavingRef.current = true;
          dirtyKeysRef.current.clear();
          setAskLeave(false);
          panelRef.current?.close();
        }}
      />
    </TaskDraftGuardProvider>
  );
}
