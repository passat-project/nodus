import { useMemo, useState } from 'react';
import {
  filterWithLayoutFallback,
  NODE_KIND_LIMITS,
  ui,
  type FolderActionDef,
  type NodeKind,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { ArrowDown, ArrowUp, Plus, Trash2, Zap } from 'lucide-react';

import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { useUpdateNodeKind } from '../api/node-kinds-api.js';
import { NodeKindActionDialog } from './node-kind-action-dialog.js';

const VIEW_KEY = 'processes.kind-actions';

/**
 * Вкладка «Действия» экрана типа папки (#865, ADR-0042):
 * каноничный тулбар с кнопкой создания слева и поиском (`CardTabToolbar` +
 * `ListToolbar`), единый список карточек (`EntityCardList`) и центральное окно
 * настроек (`NodeKindActionDialog`).
 */
export function NodeKindActionsTab({ kind, canSetup }: { kind: NodeKind; canSetup: boolean }) {
  const update = useUpdateNodeKind();
  const toolbar = useListToolbar(VIEW_KEY);
  const [editing, setEditing] = useState<{ item: FolderActionDef; existing: boolean } | null>(null);
  const actions = useMemo(() => kind.actions ?? [], [kind.actions]);
  const limitReached = actions.length >= NODE_KIND_LIMITS.actions;
  const s = ui.nodeKinds.actions;

  const query = toolbar.query.trim();
  // Поиск действий вида папки с автоматическим переключением раскладки.
  const visible = useMemo(
    () =>
      filterWithLayoutFallback(
        actions,
        toolbar.query,
        (action, needle) =>
          action.name.toLowerCase().includes(needle) ||
          actionSummary(action).toLowerCase().includes(needle),
      ),
    [actions, toolbar.query],
  );

  function saveList(next: FolderActionDef[]) {
    const normalized = next.map((item, sortOrder) => ({ ...item, sortOrder }));
    update.mutate({ id: kind.id, actions: normalized });
  }

  function handleAdd() {
    setEditing({
      existing: false,
      item: {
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
      },
    });
  }

  async function handleSaveOne(item: FolderActionDef) {
    const exists = actions.some((entry) => entry.id === item.id);
    const next = exists
      ? actions.map((entry) => (entry.id === item.id ? item : entry))
      : [...actions, item];
    const normalized = next.map((entry, sortOrder) => ({ ...entry, sortOrder }));
    try {
      // Закрываем диалог только после успешного ответа сервера, чтобы при ошибке
      // валидации пользователь не терял введённые настройки действия (#1920).
      await update.mutateAsync({ id: kind.id, actions: normalized });
      setEditing(null);
    } catch {
      // Сообщение об ошибке показывает `useUpdateNodeKind.onError` (`toastApiError`).
    }
  }

  function handleRemove(id: string) {
    saveList(actions.filter((entry) => entry.id !== id));
    if (editing?.item.id === id) setEditing(null);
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
    <div className="flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<FolderActionDef>[]}
          left={
            canSetup ? (
              <Button
                disabled={limitReached}
                onClick={handleAdd}
                title={
                  limitReached
                    ? s.limitReached.replace('{max}', String(NODE_KIND_LIMITS.actions))
                    : undefined
                }
              >
                <Plus data-icon="inline-start" />
                {s.add}
              </Button>
            ) : undefined
          }
        />
      </CardTabToolbar>

      <EntityCardList
        items={visible}
        itemKey={(action) => action.id}
        label={ui.nodeKinds.screen.actions}
        emptyDescription={actions.length === 0 ? ui.nodeKinds.screen.actionsEmpty : s.searchEmpty}
        onOpen={(action) => setEditing({ item: action, existing: true })}
        icon={() => (
          <span className="flex size-7 items-center justify-center rounded-lg bg-accent text-muted-foreground">
            <Zap className="size-4" strokeWidth={1.75} />
          </span>
        )}
        title={(action) => action.name}
        subtitle={(action) => actionSummary(action)}
        trailing={
          canSetup
            ? (action) => {
                const index = actions.findIndex((entry) => entry.id === action.id);
                return (
                  <div className="flex items-center gap-0.5">
                    {!query ? (
                      <>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={index <= 0}
                          aria-label={s.moveUp}
                          onClick={() => handleMove(index, -1)}
                        >
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={index >= actions.length - 1}
                          aria-label={s.moveDown}
                          onClick={() => handleMove(index, 1)}
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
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
                );
              }
            : undefined
        }
      />

      {editing ? (
        <NodeKindActionDialog
          key={editing.item.id}
          action={editing.item}
          isExisting={editing.existing}
          canSetup={canSetup}
          saving={update.isPending}
          onClose={() => setEditing(null)}
          onSave={handleSaveOne}
          onDelete={handleRemove}
        />
      ) : null}
    </div>
  );
}

function actionSummary(action: FolderActionDef): string {
  const s = ui.nodeKinds.actions;
  const parts: string[] = [];
  if (action.form.enabled) parts.push(s.fieldWindow);
  if (action.rules.conditions.length > 0) {
    parts.push(s.conditionsSummary.replace('{count}', String(action.rules.conditions.length)));
  }
  if (action.rules.validators.length > 0) {
    parts.push(s.validatorsSummary.replace('{count}', String(action.rules.validators.length)));
  }
  if (action.rules.steps.length === 0) {
    parts.push(s.stepNoSteps);
  } else {
    parts.push(
      action.rules.steps
        .map((step) => {
          if (step.kind === 'create_tasks') return s.stepSummaryCreateTask;
          if (step.kind === 'set_fields') return s.stepSummarySetFields;
          if (step.kind === 'add_registry_row') return s.stepSummaryRegistry;
          return s.stepSummaryOther;
        })
        .join(', '),
    );
  }
  return parts.join(' · ');
}
