import { useMemo, useState } from 'react';
import { ArrowLeft, Plus, X } from 'lucide-react';
import type { TaskDetail, TaskRelation } from '@nodus/contracts';
import { taskHierarchyStrings, ErrorCode, errorMessages, ui } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import {
  relationKindLabel,
  useAddTaskRelations,
  useRemoveTaskRelation,
} from '../api/task-hierarchy-api.js';
import { useTaskRelations } from '../api/tasks-api.js';
import type { TaskBranchTab } from '../lib/use-task-branch-nav.js';
import { TaskPickerDialog } from './task-picker-dialog.js';

/** Шапка левой панели-навигатора (десктоп — вкладки + «Назад»/«Закрыть»; мобильный — «Назад»). */
export function TaskBranchHeader({
  fixedTab,
  tab,
  canBack,
  onBack,
  onTabChange,
  onClose,
}: {
  fixedTab?: TaskBranchTab;
  tab: TaskBranchTab;
  canBack: boolean;
  onBack: () => void;
  onTabChange: (tab: TaskBranchTab) => void;
  onClose: () => void;
}) {
  if (fixedTab) {
    if (!canBack) return null;
    return (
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
    );
  }
  const tabs: { id: TaskBranchTab; label: string }[] = [
    { id: 'subtasks', label: ui.tasks.subtasks },
    { id: 'relations', label: ui.tasks.branchRelations },
  ];
  return (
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
          onClick={() => onTabChange(t.id)}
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
  );
}

/**
 * Вкладка «Связи» навигатора задачи (#1965): клик переходит заменой в ту же
 * карточку с сохранением истории «Назад», кнопка «+ Связать задачу» открывает
 * большое окно выбора `TaskPickerDialog`, а при наведении и в ПКМ доступно «Отвязать».
 */
export function TaskBranchRelationsTab({
  currentId,
  currentTask,
  onNavigate,
}: {
  currentId: string;
  currentTask?: TaskDetail;
  onNavigate: (id: string) => void;
}) {
  const { data, isLoading, error } = useTaskRelations(currentId);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addRelations = useAddTaskRelations(currentId);
  const removeRelation = useRemoveTaskRelation(currentId);

  // Потеря доступа к задаче (#1910): не показываем кэшированные связи при 403/404.
  const isRevoked = error instanceof ApiError && (error.status === 404 || error.status === 403);
  const items = useMemo(() => (isRevoked ? [] : (data?.items ?? [])), [data?.items, isRevoked]);
  const canEdit = Boolean(currentTask?.access.canEdit) && !isRevoked;

  const excludeIds = useMemo(() => {
    const set = new Set<string>([currentId]);
    for (const rel of items) set.add(rel.task.id);
    return set;
  }, [currentId, items]);

  const h = taskHierarchyStrings;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {isRevoked ? (
          <div className="flex h-full items-center justify-center p-4 text-center text-xs text-muted-foreground">
            {errorMessages[ErrorCode.NOT_FOUND]}
          </div>
        ) : isLoading ? (
          <div className="flex flex-col gap-2 p-1">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-4/5" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <Empty>
              <EmptyTitle>{ui.tasks.relationsEmpty}</EmptyTitle>
            </Empty>
          </div>
        ) : (
          items.map((relation: TaskRelation) => {
            const dotColor = relation.task.stage?.color ?? 'neutral';
            const showKind = relation.kind !== 'relates';
            const row = (
              <div
                key={relation.id}
                className="group flex items-center gap-1 rounded-md px-1.5 py-1 text-secondary-foreground transition-colors hover:bg-accent/50"
              >
                <button
                  type="button"
                  onClick={() => onNavigate(relation.task.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
                  title={relation.task.title}
                >
                  <span
                    aria-hidden
                    className={cn('size-1.5 shrink-0 rounded-full', stageTone[dotColor].dot)}
                    title={relation.task.stageName ?? undefined}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{relation.task.title}</span>
                    {showKind ? (
                      <span className="block text-[11px] text-muted-foreground">
                        {relationKindLabel(relation.kind, relation.direction)}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                    {relation.task.number}
                  </span>
                </button>
                {canEdit ? (
                  <button
                    type="button"
                    aria-label={h.relationRemove}
                    title={h.relationRemove}
                    disabled={removeRelation.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeRelation.mutate({
                        relationId: relation.id,
                        otherTaskId: relation.task.id,
                      });
                    }}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 max-md:opacity-100"
                  >
                    <X className="size-[0.6rem]" strokeWidth={1.75} />
                  </button>
                ) : null}
              </div>
            );

            if (!canEdit) return row;

            return (
              <ContextMenu key={relation.id}>
                <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                <ContextMenuContent className="w-auto min-w-48">
                  <ContextMenuItem
                    disabled={removeRelation.isPending}
                    onSelect={() =>
                      removeRelation.mutate({
                        relationId: relation.id,
                        otherTaskId: relation.task.id,
                      })
                    }
                  >
                    <X className="size-[0.8rem]" strokeWidth={1.75} />
                    {h.relationRemove}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })
        )}
      </div>

      {canEdit ? (
        <div className="shrink-0 border-t border-border p-2">
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Plus className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
            <span>{h.relationAdd}</span>
          </button>
        </div>
      ) : null}

      {canEdit ? (
        <TaskPickerDialog
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          title={h.relationAddTitle}
          mode="multiple"
          projectId={currentTask?.project?.id ?? null}
          excludeIds={excludeIds}
          showRelationKind
          confirmLabel={h.pickerConfirmRelate}
          pending={addRelations.isPending}
          onPickMultiple={(picked, kind) => {
            addRelations.mutate(
              { toTaskIds: picked.map((t) => t.id), kind },
              { onSuccess: () => setPickerOpen(false) },
            );
          }}
        />
      ) : null}
    </div>
  );
}

/** Инлайн-строка быстрого добавления подзадачи к узлу дерева. */
export function TaskBranchInlineAdd({
  depth,
  draft,
  onDraft,
  onSubmit,
  onCancel,
}: {
  depth: number;
  draft: string;
  onDraft: (v: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <div style={{ marginLeft: depth * 14 }} className="py-1 pl-1.5">
      <Input
        autoFocus
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit();
          }
          if (e.key === 'Escape') {
            // Инлайн-редактор гасит Esc сам: иначе клавиша всплывает до карточки.
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        onBlur={onCancel}
        placeholder={ui.tasks.subtaskPlaceholder}
        className="h-7 text-sm"
      />
    </div>
  );
}
