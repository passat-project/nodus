import { useMemo, useState } from 'react';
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
import { Eye, Folder, ListFilter, SlidersHorizontal, Trash2 } from 'lucide-react';

import { api } from '../../../../shared/api-client.js';
import { automationKeys } from '../../../../shared/api/automation-keys.js';
import { PredicateListEditor } from '../../../../shared/conditions/predicate-list-editor.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  PanelDanger,
  PanelField,
  PanelNote,
  SwitchRow,
} from '../../../../shared/ui/panel/panel-kit.js';
import {
  SettingsSplitDialog,
  type SettingsSplitSection,
} from '../../../../shared/ui/settings-split-dialog.js';
import {
  canSubmitIndicator,
  switchIndicatorKind,
  switchIndicatorSource,
} from './node-kind-indicator-draft.js';
import { NodeKindIndicatorModeFields } from './node-kind-indicator-fields.js';

type IndicatorSection = 'main' | 'where' | 'display';

/**
 * Центральное окно настроек показателя типа папки (#865, `SettingsSplitDialog size="wide"`):
 * левая колонка разделов («Основное», «Условия отбора», «Отображение») +
 * рабочая зона по центру, футер «Отмена» / «Сохранить» и удаление слева.
 */
export function NodeKindIndicatorDialog({
  indicator,
  isExisting,
  canSetup,
  onClose,
  onSave,
  onDelete,
}: {
  indicator: FolderIndicatorDef;
  isExisting: boolean;
  canSetup: boolean;
  onClose: () => void;
  onSave: (next: FolderIndicatorDef) => void;
  onDelete: (id: string) => void;
}) {
  const [draft, setDraft] = useState<FolderIndicatorDef>(() => structuredClone(indicator));
  const [section, setSection] = useState<IndicatorSection>('main');

  const { data: taskTypes = [] } = useQuery({
    queryKey: automationKeys.types('exclude', 'task'),
    queryFn: () => api<ProcessType[]>('/workflows/types?category=task'),
  });
  const { data: registries = [] } = useQuery({
    queryKey: ['registries', 'list'],
    queryFn: () => api<{ id: string; name: string }[]>('/registries'),
  });
  const { data: taskFields = [] } = useCustomFieldDefinitions('task');
  const { data: regFields = [] } = useCustomFieldDefinitions('registry');

  const s = ui.nodeKinds.indicators;
  const whereTarget = draft.source.kind === 'folder_tasks' ? 'task' : 'registry';
  const whereDefs = useMemo(() => {
    if (draft.source.kind === 'folder_tasks') return taskFields;
    const regId = draft.source.registryId;
    return regFields.filter((f) => f.bindings.registryIds.includes(regId));
  }, [draft.source, taskFields, regFields]);

  const sections: readonly SettingsSplitSection[] = [
    { id: 'main', label: s.sectionMain, icon: SlidersHorizontal },
    {
      id: 'where',
      label: s.sectionWhere,
      icon: ListFilter,
      ...(draft.where.length > 0 ? { badge: draft.where.length } : {}),
    },
    { id: 'display', label: s.sectionDisplay, icon: Eye },
  ];

  function toggleTaskType(typeId: string) {
    if (draft.source.kind !== 'folder_tasks') return;
    const current = draft.source.typeIds;
    const next = current.includes(typeId)
      ? current.filter((id) => id !== typeId)
      : [...current, typeId];
    setDraft({
      ...draft,
      source: { ...draft.source, typeIds: next },
    } as FolderIndicatorDef);
  }

  const previewSample =
    draft.kind === 'pointer'
      ? s.treePreviewSamplePointer
      : draft.aggregate.fn === 'ratio'
        ? s.treePreviewSampleRatio
        : draft.aggregate.fn === 'all' || draft.aggregate.fn === 'any'
          ? s.treePreviewSampleBool
          : s.treePreviewSampleCount;

  return (
    <SettingsSplitDialog
      size="wide"
      title={draft.name.trim() ? `${s.editTitle} · ${draft.name.trim()}` : s.newTitle}
      subtitle={ui.nodeKinds.actions.subtitle}
      sectionsLabel={ui.common.sections}
      sections={sections}
      active={section}
      onActivate={(id) => setSection(id as IndicatorSection)}
      onClose={onClose}
      danger={
        canSetup && isExisting ? (
          <PanelDanger icon={Trash2} onClick={() => onDelete(draft.id)}>
            {s.delete}
          </PanelDanger>
        ) : undefined
      }
      actions={
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onClose}>
            {s.cancel}
          </Button>
          {canSetup ? (
            <Button disabled={!canSubmitIndicator(draft)} onClick={() => onSave(draft)}>
              {s.save}
            </Button>
          ) : null}
        </div>
      }
    >
      {section === 'main' ? (
        <>
          <PanelField label={s.fieldName}>
            <Input
              value={draft.name}
              disabled={!canSetup}
              maxLength={80}
              placeholder={s.namePlaceholder}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="h-8 text-sm"
            />
          </PanelField>

          <div className="grid grid-cols-2 gap-4">
            <PanelField label={s.fieldKind}>
              <Select
                value={draft.kind}
                disabled={!canSetup}
                onValueChange={(v) =>
                  setDraft(switchIndicatorKind(draft, v as 'pointer' | 'summary'))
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
                value={draft.source.kind}
                disabled={!canSetup}
                onValueChange={(v) =>
                  setDraft(
                    switchIndicatorSource(
                      draft,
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
          </div>

          {draft.source.kind === 'folder_tasks' ? (
            <PanelField label={s.fieldTaskTypes}>
              <div className="flex flex-wrap gap-1.5">
                {taskTypes.map((t) => {
                  const selected =
                    draft.source.kind === 'folder_tasks' && draft.source.typeIds.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      disabled={!canSetup}
                      onClick={() => toggleTaskType(t.id)}
                      className={cn(
                        'inline-flex h-7 items-center rounded-md border px-2.5 text-xs leading-none pt-px transition-colors',
                        selected
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-card text-muted-foreground hover:bg-accent',
                      )}
                    >
                      {t.name}
                    </button>
                  );
                })}
              </div>
              {draft.source.typeIds.length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">{s.allTaskTypes}</p>
              ) : null}
            </PanelField>
          ) : (
            <PanelField label={s.fieldRegistry}>
              <Select
                value={draft.source.registryId}
                disabled={!canSetup}
                onValueChange={(registryId) =>
                  setDraft({
                    ...draft,
                    source: { ...draft.source, registryId },
                    where: [],
                  } as FolderIndicatorDef)
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue placeholder={s.registryPlaceholder} />
                </SelectTrigger>
                <SelectContent position="popper">
                  {registries.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PanelField>
          )}

          <NodeKindIndicatorModeFields
            draft={draft}
            canSetup={canSetup}
            taskFields={taskFields}
            regFields={regFields}
            taskTypes={taskTypes}
            onChange={setDraft}
          />
        </>
      ) : null}

      {section === 'where' ? (
        <>
          <PanelNote>{s.restrictedTypeHint}</PanelNote>
          <PredicateListEditor
            predicates={draft.where}
            targetModule={whereTarget}
            definitions={whereDefs}
            taskTypes={taskTypes}
            contextTypeIds={draft.source.kind === 'folder_tasks' ? draft.source.typeIds : []}
            readOnly={!canSetup}
            emptyHint={s.whereEmpty}
            onChange={(where) => setDraft({ ...draft, where })}
          />
        </>
      ) : null}

      {section === 'display' ? (
        <>
          <SwitchRow
            title={s.showInTree}
            hint={s.showInTreeHint}
            checked={draft.showInTree}
            disabled={!canSetup}
            onChange={(showInTree) => setDraft({ ...draft, showInTree })}
          />
          <PanelField label={s.treePreviewLabel}>
            <div className="flex h-10 items-center gap-2.5 rounded-xl bg-muted/40 px-3.5">
              <Folder className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
              <span className="text-sm font-medium text-foreground">{s.treePreviewFolder}</span>
              {draft.showInTree ? (
                <span className="inline-flex h-5 items-center gap-1.5 rounded-full border border-border bg-card px-2 text-xs leading-none pt-px text-foreground">
                  {draft.kind === 'pointer' ? (
                    <span className="size-1.5 rounded-full bg-primary" aria-hidden />
                  ) : null}
                  {previewSample}
                </span>
              ) : null}
            </div>
          </PanelField>
        </>
      ) : null}
    </SettingsSplitDialog>
  );
}
