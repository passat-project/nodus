import { useEffect, useMemo, useState } from 'react';
import { FolderKanban, Lock, Search } from 'lucide-react';
import { ui, type TaskListItem, type TaskRelationKind } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { TaskStatusBadge } from '../../../shared/ui/task-status-badge.js';
import { TaskTypeIcon } from '../../../shared/ui/task-type-icon.js';
import { useTaskPickerSearch } from '../api/task-hierarchy-api.js';

const RELATION_KIND_OPTIONS: readonly { value: TaskRelationKind; label: string }[] = [
  { value: 'relates', label: ui.tasks.hierarchy.relationKinds.relates },
  { value: 'blocks', label: ui.tasks.hierarchy.relationKinds.blocks },
  { value: 'precedes', label: ui.tasks.hierarchy.relationKinds.precedes },
  { value: 'duplicates', label: ui.tasks.hierarchy.relationKinds.duplicates },
];

export interface TaskPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Режим: одиночный выбор (родитель) или мультивыбор с чекбоксами (подзадачи / связи). */
  mode: 'single' | 'multiple';
  /** Контекстный проект текущей задачи — включает тоггл «Текущий проект» по умолчанию. */
  projectId?: string | null;
  /** Скрыть указанные задачи (саму задачу, потомков/предков, уже привязанных). */
  excludeIds?: ReadonlySet<string>;
  /** Скрывать закрытые задачи (`true` для родителя и подзадач, `false` для связей). */
  excludeClosed?: boolean;
  /** Показывать селект типа связи (режим добавления связанных задач). */
  showRelationKind?: boolean;
  /** Подпись главной кнопки в режиме `multiple`. */
  confirmLabel?: string;
  /** Блокировка на время отправки мутации. */
  pending?: boolean;
  /** Колбэк выбора в одиночном режиме. */
  onPickSingle?: (task: TaskListItem) => void;
  /** Колбэк подтверждения в множественном режиме. */
  onPickMultiple?: (tasks: TaskListItem[], kind: TaskRelationKind) => void;
}

/**
 * Большое центрированное окно выбора задач (#1965) по живому эталону
 * `EntityLinkPickerDialog` («Скрепка → Ссылка»): статичная геометрия (`Δh=0, Δw=0`),
 * живой поиск по названию/номеру/шифру, переключатель «Текущий проект»,
 * одиночный выбор родителя и мультивыбор для привязки подзадач и связей.
 */
export function TaskPickerDialog({
  open,
  onOpenChange,
  title,
  mode,
  projectId,
  excludeIds,
  excludeClosed = false,
  showRelationKind = false,
  confirmLabel,
  pending = false,
  onPickSingle,
  onPickMultiple,
}: TaskPickerDialogProps) {
  const [query, setQuery] = useState('');
  const [onlyCurrentProject, setOnlyCurrentProject] = useState(Boolean(projectId));
  const [selectedMap, setSelectedMap] = useState<Map<string, TaskListItem>>(() => new Map());
  const [relationKind, setRelationKind] = useState<TaskRelationKind>('relates');

  // Сброс фильтров и выделения при каждом открытии окна.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setOnlyCurrentProject(Boolean(projectId));
    setSelectedMap(new Map());
    setRelationKind('relates');
  }, [open, projectId]);

  const effectiveProjectId = projectId && onlyCurrentProject ? projectId : undefined;
  const { data, isLoading, isError } = useTaskPickerSearch({
    query,
    projectId: effectiveProjectId,
    enabled: open,
  });

  const items = useMemo(() => {
    const raw = data?.items ?? [];
    return raw.filter((task) => {
      if (excludeIds?.has(task.id)) return false;
      if (excludeClosed && task.stage.systemState === 'closed') return false;
      return true;
    });
  }, [data?.items, excludeIds, excludeClosed]);

  function toggleTask(task: TaskListItem) {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(task.id)) next.delete(task.id);
      else next.set(task.id, task);
      return next;
    });
  }

  function handleRowClick(task: TaskListItem) {
    if (mode === 'single') {
      onPickSingle?.(task);
      return;
    }
    toggleTask(task);
  }

  function handleConfirmMultiple() {
    const chosen = [...selectedMap.values()];
    if (chosen.length === 0) return;
    onPickMultiple?.(chosen, relationKind);
  }

  const h = ui.tasks.hierarchy;
  const selectedCount = selectedMap.size;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onInteractOutside={(e) => {
          if (selectedCount > 0) e.preventDefault();
        }}
        className="flex h-[min(36rem,85dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl md:h-[min(36rem,80vh)]"
      >
        <div className="flex h-12 shrink-0 items-center border-b border-border px-4 pr-11">
          <DialogTitle className="truncate text-sm font-semibold text-foreground">
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">{h.pickerSearchPlaceholder}</DialogDescription>
        </div>
        <div className="flex shrink-0 flex-col gap-2.5 border-b border-border bg-card px-4 py-3">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={h.pickerSearchPlaceholder}
              aria-label={h.pickerSearchPlaceholder}
              className="h-8 pl-8 text-sm"
            />
          </div>
          {projectId || showRelationKind ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {showRelationKind ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{h.relationKindLabel}:</span>
                  <Select
                    value={relationKind}
                    onValueChange={(v) => setRelationKind(v as TaskRelationKind)}
                  >
                    <SelectTrigger className="h-8 w-44 text-xs" aria-label={h.relationKindLabel}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RELATION_KIND_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <span />
              )}
              {projectId ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={onlyCurrentProject}
                  onClick={() => setOnlyCurrentProject((v) => !v)}
                  className={cn(
                    'h-8 gap-1.5 rounded-md border px-2.5 text-xs font-medium',
                    onlyCurrentProject
                      ? 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15'
                      : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                >
                  <FolderKanban className="size-[0.8rem]" strokeWidth={1.75} aria-hidden />
                  {h.pickerCurrentProject}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Скролл-список задач со статичной высотой родителя. */}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-2.5">
          {isError ? (
            <div className="flex h-full items-center justify-center">
              <Empty>
                <EmptyTitle>{h.pickerErrorTitle}</EmptyTitle>
              </Empty>
            </div>
          ) : items.length === 0 ? (
            <div className="flex h-full items-center justify-center">
              {isLoading ? (
                <div className="flex w-full max-w-md flex-col gap-2">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="h-12 animate-pulse rounded-lg bg-muted/50" />
                  ))}
                </div>
              ) : (
                <Empty>
                  <EmptyTitle>{h.pickerEmptyTitle}</EmptyTitle>
                  <EmptyDescription>{h.pickerEmptyHint}</EmptyDescription>
                </Empty>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {items.map((task) => {
                const checked = selectedMap.has(task.id);
                return (
                  <div
                    key={task.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleRowClick(task)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleRowClick(task);
                      }
                    }}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:bg-accent focus-visible:outline-none',
                      checked ? 'bg-accent/70' : 'hover:bg-accent/60',
                    )}
                  >
                    {mode === 'multiple' ? (
                      <Checkbox
                        checked={checked}
                        aria-label={task.title}
                        onClick={(e) => e.stopPropagation()}
                        onCheckedChange={() => toggleTask(task)}
                      />
                    ) : null}
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/60">
                      <TaskTypeIcon type={task.type} className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                          № {task.number}
                        </span>
                        <span className="truncate text-sm font-medium text-foreground">
                          {task.title}
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                        {task.project?.visibility === 'secret' ? (
                          <Lock className="size-[0.6rem] shrink-0" strokeWidth={1.75} />
                        ) : null}
                        <span className="truncate">
                          {task.project ? task.project.name : h.pickerNoProject}
                        </span>
                      </span>
                    </span>
                    {task.assignee ? (
                      <span
                        title={withoutPatronymic(task.assignee.displayName)}
                        className="shrink-0"
                      >
                        <PersonAvatar
                          name={task.assignee.displayName}
                          avatarUrl={task.assignee.avatarUrl}
                          className="size-6"
                        />
                      </span>
                    ) : null}
                    <TaskStatusBadge stage={task.stage} />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Футер подтверждения в режиме мультивыбора (кнопки size="default", без outline). */}
        {mode === 'multiple' ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-card px-4 py-3">
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {selectedCount > 0 ? `${h.pickerSelectedCount} ${selectedCount}` : ''}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="default"
                onClick={() => onOpenChange(false)}
              >
                {ui.common.cancel}
              </Button>
              <Button
                type="button"
                size="default"
                disabled={selectedCount === 0 || pending}
                onClick={handleConfirmMultiple}
              >
                {confirmLabel ?? h.pickerConfirmAttach}
                {selectedCount > 0 ? ` (${selectedCount})` : ''}
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
