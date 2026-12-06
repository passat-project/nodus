import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ui, type FolderIndicatorDef, type ProcessType } from '@nodus/contracts';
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
import { automationKeys } from '../../../../shared/api/automation-keys.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { useFrameReady } from '../../../../shared/ui/use-frame-ready.js';
import {
  canSubmitIndicator,
  switchIndicatorKind,
  switchIndicatorSource,
} from './node-kind-indicator-draft.js';
import { NodeKindIndicatorModeFields } from './node-kind-indicator-fields.js';

/**
 * Боковая панель настройки одного показателя типа папки (#865):
 * общие поля (название, вид, источник, типы/реестр, показ в дереве) +
 * делегированные поля режима (`NodeKindIndicatorModeFields`).
 */
export function NodeKindIndicatorPanel({
  indicator,
  canSetup,
  onClose,
  onSave,
  onDelete,
}: {
  indicator: FolderIndicatorDef | null;
  canSetup: boolean;
  onClose: () => void;
  onSave: (next: FolderIndicatorDef) => void;
  onDelete: (id: string) => void;
}) {
  const ready = useFrameReady();
  const shown = usePresenceValue(indicator);
  const [draft, setDraft] = useState<FolderIndicatorDef | null>(indicator);

  useEffect(() => {
    setDraft(indicator ? structuredClone(indicator) : null);
  }, [indicator]);

  const { data: taskTypes = [] } = useQuery({
    queryKey: automationKeys.types('exclude', 'task'),
    queryFn: () => api<ProcessType[]>('/workflows/types?category=task'),
    enabled: indicator !== null,
  });
  const { data: registries = [] } = useQuery({
    queryKey: ['registries', 'list'],
    queryFn: () => api<{ id: string; name: string }[]>('/registries'),
    enabled: indicator !== null,
  });
  const { data: taskFields = [] } = useCustomFieldDefinitions('task');
  const { data: regFields = [] } = useCustomFieldDefinitions('registry');

  const s = ui.nodeKinds.indicators;
  const activeDraft = draft ?? shown;

  function toggleTaskType(typeId: string) {
    if (!activeDraft || activeDraft.source.kind !== 'folder_tasks') return;
    const current = activeDraft.source.typeIds;
    const next = current.includes(typeId)
      ? current.filter((id) => id !== typeId)
      : [...current, typeId];
    setDraft({
      ...activeDraft,
      source: { ...activeDraft.source, typeIds: next },
    } as FolderIndicatorDef);
  }

  return (
    <div
      aria-hidden={indicator === null}
      inert={indicator === null}
      className={cn(
        'absolute inset-y-0 right-0 z-20 h-full overflow-hidden shadow-lg',
        DRAWER_WIDTH_TRANSITION,
        indicator && ready ? 'w-96' : 'w-0',
      )}
    >
      <aside className="flex h-full w-96 flex-col border-l border-border bg-card">
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <span className="text-sm font-medium text-foreground">
            {activeDraft?.name ? s.editTitle : s.newTitle}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label={ui.common.close} onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>

        {activeDraft ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <PanelField label={s.fieldName}>
              <Input
                value={activeDraft.name}
                disabled={!canSetup}
                maxLength={80}
                placeholder={s.namePlaceholder}
                onChange={(e) => setDraft({ ...activeDraft, name: e.target.value })}
                className="h-8 text-sm"
              />
            </PanelField>

            <PanelField label={s.fieldKind}>
              <Select
                value={activeDraft.kind}
                disabled={!canSetup}
                onValueChange={(v) =>
                  setDraft(switchIndicatorKind(activeDraft, v as 'pointer' | 'summary'))
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="pointer">{s.kindPointer}</SelectItem>
                  <SelectItem value="summary">{s.kindSummary}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>

            <PanelField label={s.fieldSource}>
              <Select
                value={activeDraft.source.kind}
                disabled={!canSetup}
                onValueChange={(v) =>
                  setDraft(
                    switchIndicatorSource(
                      activeDraft,
                      v as 'folder_tasks' | 'registry_rows',
                      registries[0]?.id ?? '',
                      regFields[0]?.id ?? '',
                    ),
                  )
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="folder_tasks">{s.sourceTasks}</SelectItem>
                  <SelectItem value="registry_rows">{s.sourceRegistry}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>

            {activeDraft.source.kind === 'folder_tasks' ? (
              <PanelField label={s.fieldTaskTypes}>
                <div className="flex flex-wrap gap-1.5">
                  {taskTypes.map((t) => {
                    const selected =
                      activeDraft.source.kind === 'folder_tasks' &&
                      activeDraft.source.typeIds.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        disabled={!canSetup}
                        onClick={() => toggleTaskType(t.id)}
                        className={cn(
                          'rounded-md border px-2 py-1 text-xs transition-colors',
                          selected
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {t.name}
                      </button>
                    );
                  })}
                </div>
                {activeDraft.source.typeIds.length === 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground">{s.allTaskTypes}</p>
                ) : null}
              </PanelField>
            ) : (
              <PanelField label={s.fieldRegistry}>
                <Select
                  value={activeDraft.source.registryId}
                  disabled={!canSetup}
                  onValueChange={(registryId) =>
                    setDraft({
                      ...activeDraft,
                      source: { ...activeDraft.source, registryId },
                    } as FolderIndicatorDef)
                  }
                >
                  <SelectTrigger className="h-8 w-full text-sm">
                    <SelectValue placeholder={s.registryPlaceholder} />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {registries.map((reg) => (
                      <SelectItem key={reg.id} value={reg.id}>
                        {reg.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PanelField>
            )}

            <NodeKindIndicatorModeFields
              draft={activeDraft}
              canSetup={canSetup}
              taskFields={taskFields}
              regFields={regFields}
              onChange={setDraft}
            />

            <SwitchRow
              title={s.showInTree}
              hint={s.showInTreeHint}
              checked={activeDraft.showInTree}
              disabled={!canSetup}
              onChange={(showInTree) => setDraft({ ...activeDraft, showInTree })}
            />
          </div>
        ) : null}

        {canSetup && activeDraft ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-3">
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => onDelete(activeDraft.id)}
            >
              {s.delete}
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                {s.cancel}
              </Button>
              <Button
                size="sm"
                disabled={!canSubmitIndicator(activeDraft)}
                onClick={() => onSave({ ...activeDraft, name: activeDraft.name.trim() })}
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
