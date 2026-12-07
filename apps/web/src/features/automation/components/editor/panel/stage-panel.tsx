import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type {
  StageColor,
  TaskSystemState,
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowStageName,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { stageColorOrder, stageTone } from '../../../../../shared/ui/board/stage-tone.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import {
  PanelDanger,
  PanelField,
  SectionLink,
  Segmented,
  SwitchRow,
} from '../../../../../shared/ui/panel/panel-kit.js';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { StageButtonsSection } from './stage-buttons-section.js';
import { StageActionsSection } from './stage-actions-section.js';
import { StageNameField } from './stage-name-field.js';
import { StageReadOnlyFields } from './stage-read-only-fields.js';
import type { RouteEditorTypeRef } from '../route-editor.js';

const GROUPS: readonly TaskSystemState[] = ['backlog', 'active', 'paused', 'done', 'closed'];

/** Подсказка под выбором группы: смысл выбранной группы + зачем она нужна
 *  (в списке — только названия, одной строкой). */
function groupHint(group: TaskSystemState): string {
  const meaning = ui.automation.bandHints[group];
  return `${meaning.charAt(0).toUpperCase()}${meaning.slice(1)}. ${ui.automation.panel.stageGroupWhy}`;
}

/**
 * Панель статуса (#378 ред. 2, #1076, #856): сверху главное — имя, группа,
 * цвет (и итог у «Итога»), сразу за ними — списки «Кнопки из статуса» и
 * «Действия» (клик по действию или «Добавить действие» открывает центральное
 * окно настроек, не уходя со статуса). Редкие флаги статуса свёрнуты в
 * «Дополнительно» с живой сводкой активных флагов; внизу — удаление.
 */
export function StagePanel({
  stage,
  document: doc,
  taskCount,
  readOnly,
  autoFocusName,
  type,
  stageNameSuggestions = [],
  stageNameLoading = false,
  onOpenAction,
  onCreateAction,
}: {
  stage: WorkflowDraftStage;
  document: WorkflowDraftDocument;
  taskCount: number;
  readOnly: boolean;
  autoFocusName: boolean;
  type?: RouteEditorTypeRef;
  stageNameSuggestions?: readonly WorkflowStageName[];
  stageNameLoading?: boolean;
  /** Открыть существующее действие в центральном окне настроек. */
  onOpenAction?: (actionId: string) => void;
  /** Начать создание нового действия в центральном окне с «Создать / Отмена». */
  onCreateAction?: () => void;
}) {
  const store = useRouteDocStore.getState;
  const patch = (value: Partial<WorkflowDraftStage>) => store().patchStage(stage.id, value);
  const anyButton = doc.transitions.find((t) => t.fromStageId === null && t.toStageId === stage.id);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const activeFlags: string[] = [];
  if (stage.isInitial) activeFlags.push(ui.automation.isInitial);
  if (anyButton) activeFlags.push(ui.automation.panel.fromAnyStatus);
  if (stage.resultIssued) activeFlags.push(ui.automation.resultIssued);
  if (type?.category === 'task' && (stage.readOnlyFields?.length ?? 0) > 0) {
    activeFlags.push(ui.automation.readOnlyFields);
  }

  return (
    <>
      <PanelField label={ui.automation.stageName}>
        <StageNameField
          value={stage.name}
          systemState={stage.systemState}
          suggestions={stageNameSuggestions}
          loading={stageNameLoading}
          readOnly={readOnly}
          autoFocus={autoFocusName}
          onChange={(name) => patch({ name })}
        />
      </PanelField>

      <PanelField label={ui.automation.panel.stageGroup} hint={groupHint(stage.systemState)}>
        <Select
          value={stage.systemState}
          disabled={readOnly}
          onValueChange={(value) => {
            const systemState = value as TaskSystemState;
            patch({
              systemState,
              outcome: systemState === 'closed' ? (stage.outcome ?? 'success') : null,
            });
          }}
        >
          <SelectTrigger className="w-full min-w-0" aria-label={ui.automation.panel.stageGroup}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {GROUPS.map((group) => (
              <SelectItem key={group} value={group}>
                {ui.automation.bands[group]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PanelField>

      <PanelField label={ui.automation.stageColor}>
        {/* 10 тонов — ровными рядами по пять: при произвольном переносе
            последний ряд оставался сиротой из двух кружков (§403). */}
        <div className="grid w-fit grid-cols-5 gap-2">
          {stageColorOrder.map((tone: StageColor) => (
            <button
              key={tone}
              type="button"
              aria-pressed={stage.color === tone}
              aria-label={ui.tasks.stageColors[tone]}
              title={ui.tasks.stageColors[tone]}
              disabled={readOnly}
              onClick={() => patch({ color: tone })}
              className={cn(
                'size-6 rounded-full border-2 transition-colors',
                stageTone[tone].swatch,
                stage.color === tone ? 'border-foreground' : 'border-transparent',
              )}
            />
          ))}
        </div>
      </PanelField>

      {stage.systemState === 'closed' ? (
        <PanelField
          label={ui.automation.stageOutcome}
          hint={ui.automation.outcomeHints[stage.outcome ?? 'success']}
        >
          <Segmented
            value={stage.outcome ?? 'success'}
            disabled={readOnly}
            options={[
              { value: 'success', label: ui.automation.outcomeSuccess },
              { value: 'cancelled', label: ui.automation.outcomeCancelled },
              { value: 'rejected', label: ui.automation.outcomeRejected },
            ]}
            onChange={(outcome) => patch({ outcome })}
          />
        </PanelField>
      ) : null}

      {/* Кнопки и действия статуса — списком прямо в панели (#1076, панель =
          навигация): переходы открывают панель стрелки, действия — центральное окно. */}
      <div className="flex min-w-0 flex-col gap-1">
        <NodeLabel label={ui.automation.panel.sectionButtons} />
        <StageButtonsSection stage={stage} document={doc} readOnly={readOnly} />
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <NodeLabel label={ui.automation.panel.sectionActions} />
        <StageActionsSection
          stage={stage}
          document={doc}
          readOnly={readOnly}
          onOpenAction={onOpenAction}
          onCreateAction={onCreateAction}
        />
      </div>

      {/* Редкие настройки статуса свёрнуты, чтобы не загромождать правую панель;
          активные флаги сразу видны в строке-сводке. */}
      <div className="flex min-w-0 flex-col gap-3 border-t border-border/60 pt-3">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="flex w-full min-w-0 items-center justify-between gap-2 rounded-md py-1 text-left transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="flex min-w-0 flex-col">
            <span className="text-sm font-medium text-foreground">
              {ui.automation.panel.advancedSection}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {activeFlags.length > 0
                ? activeFlags.join(' · ')
                : ui.automation.panel.advancedDefaultSummary}
            </span>
          </span>
          <ChevronDown
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform duration-150',
              advancedOpen && 'rotate-180',
            )}
            strokeWidth={1.75}
          />
        </button>

        {advancedOpen ? (
          <div className="flex min-w-0 flex-col gap-4 pt-1">
            <SwitchRow
              title={ui.automation.isInitial}
              hint={ui.automation.isInitialHint}
              checked={stage.isInitial}
              disabled={readOnly}
              onChange={(checked) => patch({ isInitial: checked })}
            />

            <SwitchRow
              title={ui.automation.panel.canAnyFrom}
              hint={ui.automation.panel.canAnyFromHint}
              checked={anyButton !== undefined}
              disabled={readOnly}
              onChange={(checked) => store().toggleAny(stage.id, checked)}
            />

            {anyButton ? (
              <SectionLink
                title={anyButton.name}
                summary={`${ui.automation.panel.anyButtonSummary} · ${ui.automation.panel.displaySegments[anyButton.display]}`}
                onClick={() => store().select({ kind: 'transition', id: anyButton.id })}
              />
            ) : null}

            <SwitchRow
              title={ui.automation.resultIssued}
              hint={ui.automation.resultIssuedHint}
              checked={stage.resultIssued}
              disabled={readOnly}
              onChange={(checked) => patch({ resultIssued: checked })}
            />

            {type?.category === 'task' ? (
              <StageReadOnlyFields
                stage={stage}
                typeId={type.id}
                readOnly={readOnly}
                onChange={(readOnlyFields) => patch({ readOnlyFields })}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {!readOnly ? (
        <>
          <PanelDanger onClick={() => setDeleteOpen(true)}>{ui.automation.deleteStage}</PanelDanger>
          <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
            <DialogContent className="nokey sm:max-w-md">
              <DialogHeader>
                <DialogTitle>
                  {`${ui.automation.panel.deleteStageConfirmTitle} «${stage.name}»?`}
                </DialogTitle>
                <DialogDescription>
                  {taskCount > 0
                    ? `${ui.automation.panel.deleteStageConfirmTasksPrefix} ${taskCount}. ${ui.automation.panel.deleteStageConfirmTasksSuffix} ${ui.automation.panel.deleteStageConfirmBody}`
                    : ui.automation.panel.deleteStageConfirmBody}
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
                    store().removeStage(stage.id);
                  }}
                >
                  {ui.automation.deleteStage}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </>
  );
}
