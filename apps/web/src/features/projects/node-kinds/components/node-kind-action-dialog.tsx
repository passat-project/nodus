import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ui, type FolderActionDef, type ProcessType, type TaskTemplate } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Eye, ListChecks, PanelTop, ShieldCheck, Trash2, Users, Zap } from 'lucide-react';

import { api } from '../../../../shared/api-client.js';
import { automationKeys } from '../../../../shared/api/automation-keys.js';
import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useRoles } from '../../../../shared/api/roles.js';
import {
  FolderConditionsSection,
  FolderValidatorsSection,
} from '../../../../shared/conditions/folder-rules-editor.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { PanelDanger, PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import {
  SettingsSplitDialog,
  type SettingsSplitSection,
} from '../../../../shared/ui/settings-split-dialog.js';
import { NodeKindActionDecidersSection } from './node-kind-action-deciders.js';
import { NodeKindActionStepsSection } from './node-kind-action-steps.js';
import { NodeKindActionWindowSection } from './node-kind-action-window.js';

type ActionSection = 'main' | 'deciders' | 'conditions' | 'validators' | 'window' | 'steps';

/**
 * Центральное окно настроек действия типа папки (#865, `SettingsSplitDialog size="wide"`):
 * повторяет грамматику `ElementSettingsDialog` редактора маршрутов — колонка
 * разделов слева с бейджами, рабочая зона по центру, сохранение кнопкой в футере.
 */
export function NodeKindActionDialog({
  action,
  isExisting,
  canSetup,
  saving = false,
  onClose,
  onSave,
  onDelete,
}: {
  action: FolderActionDef;
  isExisting: boolean;
  canSetup: boolean;
  /** Идёт сохранение на сервер: блокирует повторное нажатие кнопки «Сохранить». */
  saving?: boolean;
  onClose: () => void;
  onSave: (next: FolderActionDef) => void | Promise<void>;
  onDelete: (id: string) => void;
}) {
  const [draft, setDraft] = useState<FolderActionDef>(() => structuredClone(action));
  const [section, setSection] = useState<ActionSection>('main');

  const { data: nodeFields = [] } = useCustomFieldDefinitions('node');
  const { data: roles = [] } = useRoles();
  const { data: allNodeKinds = [] } = useNodeKinds();
  const nodeKinds = useMemo(
    () => allNodeKinds.filter((k) => k.archivedAt === null),
    [allNodeKinds],
  );
  const { data: taskTypes = [] } = useQuery({
    queryKey: automationKeys.types('exclude', 'task'),
    queryFn: () => api<ProcessType[]>('/workflows/types?category=task'),
  });
  const { data: registries = [] } = useQuery({
    queryKey: ['registries', 'list'],
    queryFn: () => api<{ id: string; name: string }[]>('/registries'),
  });
  const { data: templates = [] } = useQuery({
    queryKey: ['workflows', 'templates', 'all'],
    queryFn: () => api<TaskTemplate[]>('/workflows/templates'),
  });

  const s = ui.nodeKinds.actions;
  const windowBadge = draft.form.enabled
    ? draft.form.fields.length + (draft.form.comment !== 'hidden' ? 1 : 0)
    : 0;

  const sections: readonly SettingsSplitSection[] = [
    { id: 'main', label: s.sectionMain, icon: Zap },
    {
      id: 'deciders',
      label: s.sectionDeciders,
      icon: Users,
      ...(draft.rules.deciders.length > 0 ? { badge: draft.rules.deciders.length } : {}),
    },
    {
      id: 'conditions',
      label: s.sectionConditions,
      icon: Eye,
      ...(draft.rules.conditions.length > 0 ? { badge: draft.rules.conditions.length } : {}),
    },
    {
      id: 'validators',
      label: s.sectionValidators,
      icon: ShieldCheck,
      ...(draft.rules.validators.length > 0 ? { badge: draft.rules.validators.length } : {}),
    },
    {
      id: 'window',
      label: s.sectionWindow,
      icon: PanelTop,
      ...(windowBadge > 0 ? { badge: windowBadge } : {}),
    },
    {
      id: 'steps',
      label: s.sectionSteps,
      icon: ListChecks,
      ...(draft.rules.steps.length > 0 ? { badge: draft.rules.steps.length } : {}),
    },
  ];

  // Валидация правил «Кто может нажать» синхронно с контрактом `folderActionDeciderSchema`:
  // правило «Сотрудники» требует хотя бы одного выбранного сотрудника (`userIds.length >= 1`).
  const decidersValid = draft.rules.deciders.every((decider) => {
    if (decider.kind === 'employees') return decider.userIds.length > 0;
    if (decider.kind === 'portal_role') return decider.roleId.trim().length > 0;
    if (decider.kind === 'field')
      return decider.field.startsWith('cf.') && decider.field.length > 3;
    return true;
  });
  const canSave =
    draft.name.trim().length > 0 &&
    decidersValid &&
    draft.rules.validators.every((v) => v.title.trim().length > 0);

  function patchRules(patch: Partial<FolderActionDef['rules']>) {
    setDraft({ ...draft, rules: { ...draft.rules, ...patch } });
  }

  function patchForm(patch: Partial<FolderActionDef['form']>) {
    setDraft({ ...draft, form: { ...draft.form, ...patch } });
  }

  return (
    <SettingsSplitDialog
      size="wide"
      title={draft.name.trim() ? `${s.editTitle} · ${draft.name.trim()}` : s.newTitle}
      subtitle={s.subtitle}
      sectionsLabel={ui.common.sections}
      sections={sections}
      active={section}
      onActivate={(id) => setSection(id as ActionSection)}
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
            <Button disabled={!canSave || saving} onClick={() => void onSave(draft)}>
              {s.save}
            </Button>
          ) : null}
        </div>
      }
    >
      {section === 'main' ? (
        <PanelField label={s.fieldName}>
          <Input
            value={draft.name}
            disabled={!canSetup}
            maxLength={40}
            placeholder={s.namePlaceholder}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className="h-8 text-sm"
          />
        </PanelField>
      ) : null}

      {section === 'deciders' ? (
        <NodeKindActionDecidersSection
          deciders={draft.rules.deciders}
          canSetup={canSetup}
          roles={roles}
          nodeFields={nodeFields}
          onChange={(deciders) => patchRules({ deciders })}
        />
      ) : null}

      {section === 'conditions' ? (
        <FolderConditionsSection
          conditions={draft.rules.conditions}
          nodeDefinitions={nodeFields}
          nodeKinds={nodeKinds}
          taskTypes={taskTypes}
          registries={registries}
          readOnly={!canSetup}
          onChange={(conditions) => patchRules({ conditions })}
        />
      ) : null}

      {section === 'validators' ? (
        <FolderValidatorsSection
          validators={draft.rules.validators}
          nodeDefinitions={nodeFields}
          nodeKinds={nodeKinds}
          taskTypes={taskTypes}
          registries={registries}
          readOnly={!canSetup}
          onChange={(validators) => patchRules({ validators })}
        />
      ) : null}

      {section === 'window' ? (
        <NodeKindActionWindowSection
          actionName={draft.name}
          form={draft.form}
          nodeFields={nodeFields}
          canSetup={canSetup}
          onChange={patchForm}
        />
      ) : null}

      {section === 'steps' ? (
        <NodeKindActionStepsSection
          steps={draft.rules.steps}
          canSetup={canSetup}
          templates={templates}
          registries={registries}
          onChange={(steps) => patchRules({ steps })}
        />
      ) : null}
    </SettingsSplitDialog>
  );
}
