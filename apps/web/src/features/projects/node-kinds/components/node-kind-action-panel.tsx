import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { customFieldKey, ui, type FolderActionDef, type TaskTemplate } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';
import { X } from 'lucide-react';

import { api } from '../../../../shared/api-client.js';
import { useRoles } from '../../../../shared/api/roles.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { useFrameReady } from '../../../../shared/ui/use-frame-ready.js';
import { NodeKindActionDecidersSection } from './node-kind-action-deciders.js';
import { NodeKindActionStepsSection } from './node-kind-action-steps.js';

/**
 * Боковая панель настройки действия типа папки без смены статуса (#865):
 * название, отображение, решающие (`deciders`), окно (`fields` + `comment`,
 * без `time`) и шаги каталога (`NodeKindActionStepsSection`).
 */
export function NodeKindActionPanel({
  action,
  canSetup,
  onClose,
  onSave,
  onDelete,
}: {
  action: FolderActionDef | null;
  canSetup: boolean;
  onClose: () => void;
  onSave: (next: FolderActionDef) => void;
  onDelete: (id: string) => void;
}) {
  const ready = useFrameReady();
  const shown = usePresenceValue(action);
  const [draft, setDraft] = useState<FolderActionDef | null>(action);

  useEffect(() => {
    setDraft(action ? structuredClone(action) : null);
  }, [action]);

  const { data: nodeFields = [] } = useCustomFieldDefinitions('node');
  const { data: roles = [] } = useRoles();
  const { data: registries = [] } = useQuery({
    queryKey: ['registries', 'list'],
    queryFn: () => api<{ id: string; name: string }[]>('/registries'),
    enabled: action !== null,
  });
  const { data: templates = [] } = useQuery({
    queryKey: ['workflows', 'templates', 'all'],
    queryFn: () => api<TaskTemplate[]>('/workflows/templates'),
    enabled: action !== null,
  });

  const s = ui.nodeKinds.actions;
  const active = draft ?? shown;

  function patchRules(patch: Partial<FolderActionDef['rules']>) {
    if (!active) return;
    setDraft({ ...active, rules: { ...active.rules, ...patch } });
  }

  function patchForm(patch: Partial<FolderActionDef['form']>) {
    if (!active) return;
    setDraft({ ...active, form: { ...active.form, ...patch } });
  }

  return (
    <div
      aria-hidden={action === null}
      inert={action === null}
      className={cn(
        'absolute inset-y-0 right-0 z-20 h-full overflow-hidden shadow-lg',
        DRAWER_WIDTH_TRANSITION,
        action && ready ? 'w-96' : 'w-0',
      )}
    >
      <aside className="flex h-full w-96 flex-col border-l border-border bg-card">
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <span className="text-sm font-medium text-foreground">
            {active?.name ? s.editTitle : s.newTitle}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label={ui.common.close} onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>

        {active ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <PanelField label={s.fieldName}>
              <Input
                value={active.name}
                disabled={!canSetup}
                maxLength={40}
                placeholder={s.namePlaceholder}
                onChange={(e) => setDraft({ ...active, name: e.target.value })}
                className="h-8 text-sm"
              />
            </PanelField>

            <PanelField label={s.fieldDisplay}>
              <Select
                value={active.display}
                disabled={!canSetup}
                onValueChange={(display) =>
                  setDraft({ ...active, display: display as FolderActionDef['display'] })
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="primary">{s.displayPrimary}</SelectItem>
                  <SelectItem value="button">{s.displayButton}</SelectItem>
                  <SelectItem value="menu">{s.displayMenu}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>

            <NodeKindActionDecidersSection
              deciders={active.rules.deciders}
              canSetup={canSetup}
              roles={roles}
              onChange={(deciders) => patchRules({ deciders })}
            />

            <section className="flex flex-col gap-2 border-t border-border pt-3">
              <SwitchRow
                title={s.windowEnabled}
                checked={active.form.enabled}
                disabled={!canSetup}
                onChange={(enabled) => patchForm({ enabled })}
              />
              {active.form.enabled ? (
                <>
                  <PanelField label={s.windowComment}>
                    <Select
                      value={active.form.comment}
                      disabled={!canSetup}
                      onValueChange={(comment) =>
                        patchForm({ comment: comment as FolderActionDef['form']['comment'] })
                      }
                    >
                      <SelectTrigger className="h-8 w-full text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value="hidden">{s.commentHidden}</SelectItem>
                        <SelectItem value="optional">{s.commentOptional}</SelectItem>
                        <SelectItem value="required">{s.commentRequired}</SelectItem>
                      </SelectContent>
                    </Select>
                  </PanelField>

                  <PanelField label={s.windowFields}>
                    <div className="flex flex-wrap gap-1.5">
                      {nodeFields.map((f) => {
                        const key = customFieldKey(f.id);
                        const existing = active.form.fields.find((entry) => entry.field === key);
                        return (
                          <div key={f.id} className="inline-flex items-center gap-0.5">
                            <button
                              type="button"
                              disabled={!canSetup}
                              onClick={() =>
                                patchForm({
                                  fields: existing
                                    ? active.form.fields.filter((entry) => entry.field !== key)
                                    : [...active.form.fields, { field: key, required: false }],
                                })
                              }
                              className={cn(
                                'rounded-md border px-2 py-1 text-xs transition-colors',
                                existing
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border bg-background text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {f.name}
                            </button>
                            {existing && canSetup ? (
                              <button
                                type="button"
                                title={s.commentRequired}
                                onClick={() =>
                                  patchForm({
                                    fields: active.form.fields.map((entry) =>
                                      entry.field === key
                                        ? { ...entry, required: !entry.required }
                                        : entry,
                                    ),
                                  })
                                }
                                className={cn(
                                  'rounded border px-1.5 py-1 text-[11px] leading-none transition-colors',
                                  existing.required
                                    ? 'border-destructive/60 bg-destructive/10 text-destructive'
                                    : 'border-border bg-background text-muted-foreground hover:text-foreground',
                                )}
                              >
                                *
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </PanelField>
                </>
              ) : null}
            </section>

            <NodeKindActionStepsSection
              steps={active.rules.steps}
              canSetup={canSetup}
              templates={templates}
              registries={registries}
              onChange={(steps) => patchRules({ steps })}
            />
          </div>
        ) : null}

        {canSetup && active ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-3">
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => onDelete(active.id)}
            >
              {s.delete}
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                {s.cancel}
              </Button>
              <Button
                size="sm"
                disabled={!active.name.trim()}
                onClick={() => onSave({ ...active, name: active.name.trim() })}
              >
                {s.save}
              </Button>
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
