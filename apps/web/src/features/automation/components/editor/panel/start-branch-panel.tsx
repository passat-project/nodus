import { useMemo, useState } from 'react';
import type { WorkflowDraftDocument, WorkflowStartBranchDraft } from '@nodus/contracts';
import {
  START_BRANCH_LIMITS,
  bindingsOf,
  effectiveCreationForm,
  isPreOpenBranchCondition,
  ui,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { FilePenLine } from 'lucide-react';

import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import {
  ModeChoices,
  PanelAction,
  PanelDanger,
  PanelField,
  PanelNote,
  focusName,
} from '../../../../../shared/ui/panel/panel-kit.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import type { RouteEditorTypeRef } from '../route-editor.js';

const p = ui.automation.panel;
const v = ui.automation.creation.variants;

/**
 * Правая панель условной ветки старта (#1808 Р10): название, стартовый статус
 * (включая `done` и `closed`), формула условия (с доступом к `current_user`),
 * режим формы создания (`shared`/`custom`) и переход во вкладку формы ветки.
 */
export function StartBranchPanel({
  branch,
  document: doc,
  type,
  readOnly,
  autoFocusName,
  onOpenForm,
}: {
  branch: WorkflowStartBranchDraft;
  document: WorkflowDraftDocument;
  type: RouteEditorTypeRef;
  readOnly: boolean;
  autoFocusName: boolean;
  /** Переход во вкладку «Форма создания» сразу на этой ветке. */
  onOpenForm: (branchId: string) => void;
}) {
  const store = useRouteDocStore.getState;
  const [revertOpen, setRevertOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { data: definitions } = useCustomFieldDefinitions('task');
  const ownDefinitions = useMemo(
    () => (definitions ?? []).filter((entry) => bindingsOf(entry).processTypeIds.includes(type.id)),
    [definitions, type.id],
  );
  const patch = (value: Partial<Omit<WorkflowStartBranchDraft, 'id'>>) =>
    store().patchStartBranch(branch.id, value);
  const preOpen = isPreOpenBranchCondition(branch.condition);

  const handleModeChange = (mode: 'shared' | 'custom') => {
    if (mode === branch.formMode) return;
    if (mode === 'custom') {
      if (!preOpen) return;
      const cloned = structuredClone(
        branch.form ?? effectiveCreationForm(doc.creation, type.category),
      );
      patch({ formMode: 'custom', form: cloned });
      return;
    }
    if (branch.form) {
      setRevertOpen(true);
      return;
    }
    patch({ formMode: 'shared', form: null });
  };

  return (
    <>
      <PanelField label={p.startBranchName}>
        <Input
          key={branch.id}
          value={branch.name}
          maxLength={START_BRANCH_LIMITS.name}
          placeholder={p.startBranchNamePlaceholder}
          readOnly={readOnly}
          ref={autoFocusName ? focusName : undefined}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </PanelField>

      <PanelField label={p.startBranchTargetStage}>
        <Select
          value={branch.toStageId}
          disabled={readOnly}
          onValueChange={(toStageId) => patch({ toStageId })}
        >
          <SelectTrigger className="w-full min-w-0" aria-label={p.startBranchTargetStage}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {doc.stages.map((stage) => (
              <SelectItem key={stage.id} value={stage.id}>
                <span>{stage.name}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {ui.automation.bands[stage.systemState]}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PanelField>

      <PanelField label={p.startBranchCondition} hint={p.startBranchConditionHint}>
        <TypeFormulaControl
          hostKind="task"
          targetType="bool"
          label={branch.name.trim() || p.kindStartBranch}
          dialogTitle={p.startBranchConditionDialogTitle}
          dialogHint={p.startBranchConditionDialogHint}
          dialogPreviewHint={p.startBranchConditionPreviewHint}
          ownDefinitions={ownDefinitions}
          value={branch.condition}
          readOnly={readOnly}
          allowCurrentUser
          removable={false}
          onChange={(formula) => {
            if (formula) patch({ condition: formula });
          }}
        />
      </PanelField>

      <PanelField label={p.startBranchFormMode}>
        {!preOpen ? <PanelNote>{p.startBranchFormCustomSelfHint}</PanelNote> : null}
        <ModeChoices
          ariaLabel={p.startBranchFormMode}
          value={branch.formMode}
          disabled={readOnly || (!preOpen && branch.formMode === 'shared')}
          options={[
            {
              value: 'shared',
              label: p.startBranchFormShared,
              hint: v.sharedTitle,
            },
            {
              value: 'custom',
              label: p.startBranchFormCustom,
              hint: preOpen ? p.startBranchFormCustomHint : p.startBranchFormCustomSelfHint,
            },
          ]}
          onChange={handleModeChange}
        />
        <PanelAction icon={FilePenLine} onClick={() => onOpenForm(branch.id)}>
          {branch.formMode === 'custom' ? p.startBranchOpenForm : p.startBranchOpenDefaultForm}
        </PanelAction>
      </PanelField>

      {!readOnly ? (
        <PanelDanger onClick={() => setDeleteOpen(true)}>{p.startBranchDelete}</PanelDanger>
      ) : null}

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="nokey sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{p.startBranchDeleteTitle}</DialogTitle>
            <DialogDescription>
              {branch.formMode === 'custom'
                ? p.startBranchDeleteCustomHint
                : p.startBranchDeleteHint}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setDeleteOpen(false)}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setDeleteOpen(false);
                store().removeStartBranch(branch.id);
              }}
            >
              {p.startBranchDelete}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={revertOpen} onOpenChange={setRevertOpen}>
        <DialogContent className="nokey sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{v.revertTitle}</DialogTitle>
            <DialogDescription>{v.revertHint}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRevertOpen(false)}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setRevertOpen(false);
                patch({ formMode: 'shared', form: null });
              }}
            >
              {v.revertToShared}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
