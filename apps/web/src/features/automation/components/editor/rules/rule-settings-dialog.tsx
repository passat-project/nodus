import { useState } from 'react';
import type { ProcessCategory, WorkflowRule, WorkflowRuleRun } from '@nodus/contracts';
import { stepFailureDetailsSchema, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import {
  CircleAlert,
  CircleCheck,
  CircleSlash,
  History,
  ListChecks,
  ListFilter,
  Trash2,
  Zap,
} from 'lucide-react';

import { formatDateTime } from '../../../../../shared/lib/format.js';
import { PanelDanger } from '../../../../../shared/ui/panel/panel-kit.js';
import {
  SettingsSplitDialog,
  type SettingsSplitSection,
} from '../../../../../shared/ui/settings-split-dialog.js';
import { useEnableRule, useRuleRuns } from '../../../api/rules-api.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { RuleEditor } from './rule-editor.js';

type RuleDialogSection = 'main' | 'conditions' | 'steps' | 'journal';

const RUN_ICON = { done: CircleCheck, skipped: CircleSlash, failed: CircleAlert } as const;

/**
 * Центральное окно настройки правила процесса (`SettingsSplitDialog size="wide"`):
 * единая грамматика с окнами настроек переходов, действий и показателей —
 * слева колонка разделов с бейджами («Основное», «Условия», «Шаги», «Журнал»),
 * по центру активный раздел, правки сразу попадают в черновик маршрута.
 */
export function RuleSettingsDialog({
  rule,
  workflowId,
  category,
  typeId,
  readOnly,
  autoDisabled,
  onClose,
}: {
  rule: WorkflowRule;
  workflowId: string;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
  autoDisabled: boolean;
  onClose: () => void;
}) {
  const r = ui.automation.rulesUi;
  const s = ui.automation.settings;
  const store = useRouteDocStore.getState;
  const document = useRouteDocStore((state) => state.document);
  const enable = useEnableRule(workflowId);
  const [section, setSection] = useState<RuleDialogSection>('main');

  const sections: readonly SettingsSplitSection[] = [
    { id: 'main', label: r.sectionMain, icon: Zap },
    {
      id: 'conditions',
      label: r.sectionConditions,
      icon: ListFilter,
      ...(rule.conditions.length > 0 ? { badge: rule.conditions.length } : {}),
    },
    {
      id: 'steps',
      label: r.sectionSteps,
      icon: ListChecks,
      ...(rule.steps.length > 0 ? { badge: rule.steps.length } : {}),
    },
    // Журнал запусков доступен только настройщикам маршрута (`GET .../runs` возвращает 403 без прав).
    ...(readOnly ? [] : [{ id: 'journal', label: r.sectionJournal, icon: History }]),
  ];

  const ruleTitle = rule.name.trim() || r.newName;

  return (
    <SettingsSplitDialog
      size="wide"
      className="nokey"
      title={`${r.dialogTitle} · ${ruleTitle}`}
      subtitle={readOnly ? s.subtitleReadOnly : s.subtitle}
      sectionsLabel={ui.common.sections}
      sections={sections}
      active={section}
      onActivate={(id) => setSection(id as RuleDialogSection)}
      onClose={onClose}
      danger={
        readOnly ? undefined : (
          <PanelDanger
            icon={Trash2}
            onClick={() => {
              store().removeRule(rule.id);
              onClose();
            }}
          >
            {r.remove}
          </PanelDanger>
        )
      }
    >
      {autoDisabled && section === 'main' ? (
        <div
          role="alert"
          className="flex min-w-0 items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
          <span className="min-w-0 flex-1">{r.enableAgainHint}</span>
          {readOnly ? null : (
            <Button size="sm" disabled={enable.isPending} onClick={() => enable.mutate(rule.id)}>
              {r.enableAgain}
            </Button>
          )}
        </div>
      ) : null}

      {section !== 'journal' ? (
        <RuleEditor
          key={rule.id}
          rule={rule}
          document={document}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          section={section}
          onChange={(patch) => store().patchRule(rule.id, patch)}
        />
      ) : (
        <RuleJournal workflowId={workflowId} ruleId={rule.id} />
      )}
    </SettingsSplitDialog>
  );
}

/** Журнал последних запусков правила: когда, по какой записи, итог или причина. */
function RuleJournal({ workflowId, ruleId }: { workflowId: string; ruleId: string }) {
  const r = ui.automation.rulesUi;
  const runs = useRuleRuns(workflowId, ruleId, true).data ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-xs text-muted-foreground">{r.journalHint}</p>
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{r.journalEmpty}</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1.5">
          {runs.map((run) => {
            const Icon = RUN_ICON[run.status];
            return (
              <li
                key={run.id}
                className="flex min-w-0 items-start gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm"
              >
                <Icon
                  className={cn(
                    'mt-0.5 size-4 shrink-0',
                    run.status === 'done' && 'text-success',
                    run.status === 'skipped' && 'text-muted-foreground',
                    run.status === 'failed' && 'text-danger',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 break-words">
                  {`${r.runStatus[run.status]} · ${run.recordName ?? r.hiddenRecord}`}
                  {runDetail(run)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(run.createdAt)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function runDetail(run: WorkflowRuleRun): string {
  const r = ui.automation.rulesUi;
  if (run.status === 'done') {
    const records = run.report.flatMap((entry) => entry.records);
    return records.length > 0
      ? ` · ${records.map((record) => record.name ?? r.hiddenRecord).join(', ')}`
      : '';
  }
  if (!run.reason) return '';
  switch (run.reason.kind) {
    case 'condition':
      return ` · ${r.runReasons.condition}${run.reason.index + 1}`;
    case 'error':
      return ` · ${r.runReasons.error}`;
    case 'step': {
      const details = stepFailureDetailsSchema.safeParse(run.reason.details);
      if (!details.success) return ` · ${r.runReasons.step}`;
      const d = details.data;
      return ` · ${r.runReasons.step} ${d.step}: ${ui.automation.steps.failure.reasons[d.reason]}`;
    }
    case 'scheme':
      return ` · ${r.runReasons.scheme}: ${run.reason.detail}`;
    default:
      return ` · ${r.runReasons[run.reason.kind]}`;
  }
}
