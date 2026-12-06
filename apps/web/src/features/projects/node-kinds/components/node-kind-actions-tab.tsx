import { useState } from 'react';
import { NODE_KIND_LIMITS, ui, type FolderActionDef, type NodeKind } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';
import { ArrowDown, ArrowUp, Plus, Trash2, Zap } from 'lucide-react';

import { useUpdateNodeKind } from '../api/node-kinds-api.js';
import { NodeKindActionPanel } from './node-kind-action-panel.js';

/**
 * Вкладка «Действия» экрана типа папки (#865, ADR-0042):
 * список кнопок-действий без смены статуса, порядок показа, удаление и
 * правая боковая панель настройки решающих, окна и шагов.
 */
export function NodeKindActionsTab({ kind, canSetup }: { kind: NodeKind; canSetup: boolean }) {
  const update = useUpdateNodeKind();
  const [editing, setEditing] = useState<FolderActionDef | null>(null);
  const actions = kind.actions ?? [];
  const limitReached = actions.length >= NODE_KIND_LIMITS.actions;
  const s = ui.nodeKinds.actions;

  function saveList(next: FolderActionDef[]) {
    const normalized = next.map((item, sortOrder) => ({ ...item, sortOrder }));
    update.mutate({ id: kind.id, actions: normalized });
  }

  function handleAdd() {
    setEditing({
      id: crypto.randomUUID(),
      name: '',
      display: 'button',
      sortOrder: actions.length,
      rules: {
        deciders: [{ kind: 'project_role', role: 'manager' }],
        conditions: [],
        validators: [],
        steps: [],
      },
      form: { enabled: false, fields: [], comment: 'hidden' },
    });
  }

  function handleSaveOne(item: FolderActionDef) {
    const exists = actions.some((entry) => entry.id === item.id);
    const next = exists
      ? actions.map((entry) => (entry.id === item.id ? item : entry))
      : [...actions, item];
    saveList(next);
    setEditing(null);
  }

  function handleRemove(id: string) {
    saveList(actions.filter((entry) => entry.id !== id));
    if (editing?.id === id) setEditing(null);
  }

  function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= actions.length) return;
    const next = [...actions];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    saveList(next);
  }

  return (
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">{s.sectionTitle}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{s.stepsEmptyHint}</p>
          </div>
          {canSetup ? (
            <Button
              size="sm"
              disabled={limitReached}
              onClick={handleAdd}
              title={
                limitReached
                  ? s.limitReached.replace('{max}', String(NODE_KIND_LIMITS.actions))
                  : undefined
              }
            >
              <Plus className="size-3.5" />
              {s.add}
            </Button>
          ) : null}
        </div>

        {actions.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border p-8">
            <Empty>
              <EmptyTitle>{ui.nodeKinds.screen.actions}</EmptyTitle>
              <EmptyDescription>{ui.nodeKinds.screen.actionsEmpty}</EmptyDescription>
            </Empty>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {actions.map((action, index) => {
              const active = editing?.id === action.id;
              return (
                <li
                  key={action.id}
                  onClick={() => setEditing(action)}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 transition-colors hover:bg-accent/40',
                    active && 'border-primary/50 bg-accent/50',
                  )}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-muted-foreground">
                    <Zap className="size-4" strokeWidth={1.75} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {action.name}
                      </span>
                      <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-xs leading-none text-muted-foreground">
                        {displayLabel(action.display)}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {actionSummary(action)}
                    </p>
                  </div>
                  {canSetup ? (
                    <div
                      className="flex shrink-0 items-center gap-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={index === 0}
                        aria-label={s.moveUp}
                        onClick={() => handleMove(index, -1)}
                      >
                        <ArrowUp className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={index === actions.length - 1}
                        aria-label={s.moveDown}
                        onClick={() => handleMove(index, 1)}
                      >
                        <ArrowDown className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={s.delete}
                        onClick={() => handleRemove(action.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <NodeKindActionPanel
        action={editing}
        canSetup={canSetup}
        onClose={() => setEditing(null)}
        onSave={handleSaveOne}
        onDelete={handleRemove}
      />
    </div>
  );
}

function displayLabel(display: FolderActionDef['display']): string {
  const s = ui.nodeKinds.actions;
  if (display === 'primary') return s.displayPrimary;
  if (display === 'menu') return s.displayMenu;
  return s.displayButton;
}

function actionSummary(action: FolderActionDef): string {
  const s = ui.nodeKinds.actions;
  const parts: string[] = [];
  if (action.form.enabled) parts.push(s.fieldWindow);
  if (action.rules.steps.length === 0) {
    parts.push(s.stepNoSteps);
  } else {
    parts.push(`${s.fieldSteps}: ${action.rules.steps.length}`);
  }
  return parts.join(' · ');
}
