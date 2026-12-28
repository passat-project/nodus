import { memo, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import type { TaskBranchNode } from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';

import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { useTaskBranch } from '../api/tasks-api.js';
import { isTempId } from '../lib/temp-records.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { useQuickCreate } from '../../../shared/tasks/quick-create.js';
import { TaskBranchInlineAdd, TaskBranchRelationsTab } from './task-branch-parts.js';

type BranchTab = 'subtasks' | 'relations';

/** Панель-навигатор — левый «центр навигации» карточки задачи (ClickUp +
 *  вердикт владельца 2026-09-11). Вкладка «Подзадачи» — дерево от корня
 *  СТАРТОВОЙ задачи сессии (rootId неизменен: карта стабильна, не прыгает
 *  при переходах), вкладка «Связи» — связи просматриваемой задачи (поле
 *  «Отношения», заготовка под зависимости Ганта #39).
 *  Клик по строке — ЗАМЕНА содержимого карточки через onNavigate (стек
 *  карточек НЕ растёт, панель не закрывается, один Escape закрывает всю
 *  сессию); «←» в шапке — шаг назад по переходам. Подсветка —
 *  просматриваемая задача. Быстрое создание подзадачи — внизу (к текущей)
 *  или по «+» на строке (к этой строке). */
export const TaskBranchDrawer = memo(function TaskBranchDrawer({
  rootId,
  currentId,
  canBack,
  onBack,
  onNavigate,
  onClose,
  fixedTab,
}: {
  /** Корень сессии навигации (стартовая задача карточки) — дерево от него. */
  rootId: string;
  /** Просматриваемая задача — подсветка строки и источник вкладки «Связи». */
  currentId: string;
  canBack: boolean;
  onBack: () => void;
  onNavigate: (id: string) => void;
  onClose: () => void;
  /** Телефон (#1283): вкладка задана общей полосой карточки — своей шапки нет. */
  fixedTab?: BranchTab;
}) {
  const { data: branch, error: branchError } = useTaskBranch(rootId);
  // Потеря доступа к ветке (#1910): при 403/404 скрываем кэшированное дерево
  // заглушкой, оставляя шапку панели с «Назад»/«Закрыть» живой (#1879).
  const isBranchRevoked =
    branchError instanceof ApiError && (branchError.status === 404 || branchError.status === 403);
  const quick = useQuickCreate();
  const [ownTab, setTab] = useState<BranchTab>('subtasks');
  const tab = fixedTab ?? ownTab;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  function openTask(id: string) {
    if (id === currentId) {
      // На телефоне во вкладке «Подзадачи» тап по строке текущей задачи
      // возвращает к её основной вкладке «Задача», а не игнорируется (#1283).
      if (fixedTab) onClose();
      return;
    }
    onNavigate(id);
  }

  function toggle(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function submitSubtask(parentId: string) {
    const title = draft.trim();
    if (!title) return;
    setDraft('');
    setAddingTo(null);
    // Разворачиваем свёрнутого родителя, чтобы новая подзадача сразу была видна (#1892).
    setCollapsed((prev) => {
      if (!prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.delete(parentId);
      return next;
    });
    // #432 (Р10): строка подзадачи — быстрый вход единого окна создания.
    void quick.run({ title, parentId });
  }

  function renderNode(node: TaskBranchNode, depth: number): React.ReactNode {
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(node.id);
    const isCurrent = node.id === currentId;
    const pending = isTempId(node.id);
    const mobileRow = Boolean(fixedTab);
    return (
      <div key={node.id}>
        <div
          className={cn(
            'group flex items-center gap-1.5 transition-colors',
            mobileRow ? 'min-h-12 rounded-xl px-2 py-1.5' : 'rounded-md py-1 pr-1 pl-1.5',
            isCurrent
              ? 'bg-accent text-foreground'
              : 'text-secondary-foreground hover:bg-accent/50 active:bg-accent',
          )}
          style={{ marginLeft: depth * 14 }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggle(node.id)}
              aria-label={isCollapsed ? ui.tasks.expandBranch : ui.tasks.collapseBranch}
              className={cn(
                'shrink-0 text-muted-foreground hover:text-foreground',
                mobileRow && 'grid size-8 place-items-center rounded-lg active:bg-accent',
              )}
            >
              {isCollapsed ? (
                <ChevronRight className="size-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronDown className="size-3.5" strokeWidth={1.75} />
              )}
            </button>
          ) : (
            <span className={cn('shrink-0', mobileRow ? 'size-4' : 'size-3.5')} />
          )}
          {node.hidden ? (
            // Задача зрителю не видна (#343): только номер, без перехода.
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  stageTone[node.stageColor ?? 'neutral'].dot,
                )}
                title={node.stageName ?? undefined}
              />
              <span
                className="min-w-0 flex-1 truncate text-left text-sm text-muted-foreground"
                title={ui.tasks.branchHiddenNode}
              >
                {node.title}
              </span>
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                {node.number}
              </span>
            </div>
          ) : (
            <button
              type="button"
              disabled={pending}
              onClick={() => openTask(node.id)}
              className={cn(
                'flex min-w-0 flex-1 items-center gap-2 text-left text-sm',
                mobileRow && 'min-h-10',
                pending && 'cursor-default opacity-70',
              )}
              title={node.title}
            >
              <span
                aria-hidden
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  stageTone[node.stageColor ?? 'neutral'].dot,
                )}
                title={node.stageName ?? undefined}
              />
              <span className="min-w-0 flex-1 truncate">{node.title}</span>
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                {pending ? '…' : node.number}
              </span>
            </button>
          )}
          {node.hidden || pending ? (
            // Пустышка той же ширины, что «+» (p-0.5 + size-3.5): колонка
            // номеров не съезжает у скрытого и ещё сохраняемого узла (#343, #1892).
            <span aria-hidden className="shrink-0 p-0.5">
              <span className="block size-3.5" />
            </span>
          ) : (
            <button
              type="button"
              aria-label={ui.tasks.subtasks}
              onClick={(e) => {
                e.stopPropagation();
                setAddingTo(node.id);
                setDraft('');
              }}
              className={cn(
                'shrink-0 text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground',
                mobileRow
                  ? 'grid size-10 place-items-center rounded-xl active:bg-accent'
                  : 'rounded p-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100',
              )}
            >
              <Plus className={mobileRow ? 'size-4' : 'size-3.5'} strokeWidth={1.75} />
            </button>
          )}
        </div>
        {addingTo === node.id ? (
          <TaskBranchInlineAdd
            depth={depth + 1}
            draft={draft}
            onDraft={setDraft}
            onSubmit={() => submitSubtask(node.id)}
            onCancel={() => setAddingTo(null)}
          />
        ) : null}
        {hasChildren && !isCollapsed
          ? node.children.map((child) => renderNode(child, depth + 1))
          : null}
      </div>
    );
  }

  const tabs: { id: BranchTab; label: string }[] = [
    { id: 'subtasks', label: ui.tasks.subtasks },
    { id: 'relations', label: ui.tasks.branchRelations },
  ];

  return (
    // Ширина — колонки карточки (#365); min-w: анимация обрезает, не перекладывает.
    <div
      className={cn(
        'flex h-full w-full flex-col bg-card',
        !fixedTab && 'min-w-[18.75rem] border-r border-border',
      )}
    >
      {/* Шапка: на телефоне при переходе по дереву сохраняем кнопку «Назад». */}
      {fixedTab ? (
        canBack ? (
          <div className="flex h-11 shrink-0 items-center border-b border-border px-2">
            <button
              type="button"
              onClick={onBack}
              aria-label={ui.tasks.navBack}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-muted-foreground active:bg-accent active:text-foreground"
            >
              <ArrowLeft className="size-4" strokeWidth={1.75} />
              <span>{ui.tasks.navBack}</span>
            </button>
          </div>
        ) : null
      ) : (
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-2 pl-1.5">
          <button
            type="button"
            onClick={onBack}
            disabled={!canBack}
            aria-label={ui.tasks.navBack}
            title={ui.tasks.navBack}
            className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <ArrowLeft className="size-4" strokeWidth={1.75} />
          </button>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id}
              className={cn(
                'h-10 rounded-none border-b-2 px-2.5 text-body-xs font-medium transition-colors',
                tab === t.id
                  ? 'border-port text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground/80',
              )}
            >
              {t.label}
            </button>
          ))}
          <button
            type="button"
            onClick={onClose}
            aria-label={ui.common.close}
            className="ml-auto shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" strokeWidth={1.75} />
          </button>
        </div>
      )}
      {tab === 'subtasks' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {isBranchRevoked ? (
            <div className="flex h-full items-center justify-center p-4 text-center text-xs text-muted-foreground">
              {errorMessages[ErrorCode.NOT_FOUND]}
            </div>
          ) : branch ? (
            renderNode(branch.root, 0)
          ) : (
            <div className="flex flex-col gap-2 p-1">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="h-6 w-3/5" />
            </div>
          )}
        </div>
      ) : (
        <TaskBranchRelationsTab currentId={currentId} onNavigate={onNavigate} />
      )}
    </div>
  );
});
