import type { ProcessCategory, WorkflowRule, WorkflowRuleRun } from '@nodus/contracts';
import { stepFailureDetailsSchema, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { CircleAlert, CircleCheck, CircleSlash, Plus, Trash2, Zap } from 'lucide-react';

import { formatDateTime } from '../../../../../shared/lib/format.js';
import { PanelAction } from '../../../../../shared/ui/panel/panel-kit.js';
import { useEnableRule, useRuleRuns, useRuleStates } from '../../../api/rules-api.js';
import { useAuthStore } from '../../../../../shared/auth-store.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { ReorderButtons } from '../panel/reorder-buttons.js';
import { RuleEditor } from './rule-editor.js';

/**
 * Вкладка «Правила» типа процесса (#448): тот же документ маршрута, что
 * холст, — правила публикуются вместе с маршрутом (чип проблем и
 * «Опубликовать» общие). Слева — список по порядку выполнения (вкл./выкл.,
 * отметка автоотключения), справа — настройка выбранного правила и его
 * журнал. Выбор правила — состояние карточки (`selectedRuleId`): проблема
 * публикации правила открывает вкладку сразу с нужным правилом (#448).
 * Ручного тест-запуска нет (#860).
 */
export function RulesTab({
  workflowId,
  category,
  typeId,
  readOnly,
  selectedRuleId,
  onSelectRule,
}: {
  workflowId: string;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
  /** Выбранное правило; null — первое в списке (порядок выполнения). */
  selectedRuleId: string | null;
  onSelectRule: (ruleId: string) => void;
}) {
  const r = ui.automation.rulesUi;
  const document = useRouteDocStore((state) => state.document);
  const rules = document.rules ?? [];
  const store = useRouteDocStore.getState;
  const userId = useAuthStore((state) => state.user?.id);
  const states = useRuleStates(workflowId).data ?? [];
  const selected = rules.find((rule) => rule.id === selectedRuleId) ?? rules[0];
  const disabledIds = new Set(
    states.filter((state) => state.disabledAt !== null).map((state) => state.ruleId),
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-4 px-6 py-5">
        <p className="max-w-[760px] text-[13px] break-words text-muted-foreground">{r.lead}</p>
        <div className="grid min-w-0 grid-cols-[260px_minmax(0,1fr)] gap-5">
          <nav aria-label={r.tab} className="flex min-w-0 flex-col gap-1">
            {rules.length === 0 ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">{r.empty}</p>
            ) : null}
            {rules.map((rule, index) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                index={index}
                count={rules.length}
                active={rule.id === selected?.id}
                autoDisabled={disabledIds.has(rule.id)}
                readOnly={readOnly}
                onSelect={() => onSelectRule(rule.id)}
                onMove={(to) => store().moveRule(rule.id, to)}
              />
            ))}
            {readOnly ? null : (
              <PanelAction
                icon={Plus}
                onClick={() => {
                  const id = store().addRule();
                  if (!id) return;
                  // Владелец по умолчанию — тот, кто завёл правило.
                  if (userId) store().patchRule(id, { ownerId: userId });
                  onSelectRule(id);
                }}
              >
                {r.add}
              </PanelAction>
            )}
          </nav>
          {selected ? (
            <RuleDetail
              key={selected.id}
              rule={selected}
              workflowId={workflowId}
              category={category}
              typeId={typeId}
              readOnly={readOnly}
              autoDisabled={disabledIds.has(selected.id)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function RuleRow({
  rule,
  index,
  count,
  active,
  autoDisabled,
  readOnly,
  onSelect,
  onMove,
}: {
  rule: WorkflowRule;
  index: number;
  count: number;
  active: boolean;
  autoDisabled: boolean;
  readOnly: boolean;
  onSelect: () => void;
  onMove: (to: number) => void;
}) {
  const r = ui.automation.rulesUi;
  return (
    <div
      className={cn(
        'group flex min-h-10 min-w-0 items-center gap-1 rounded-lg pr-1',
        active ? 'bg-muted' : 'hover:bg-muted/60',
      )}
    >
      {readOnly ? null : <ReorderButtons index={index} count={count} onMove={onMove} />}
      <button
        type="button"
        aria-current={active || undefined}
        className="flex min-w-0 flex-1 flex-col items-start rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring/40"
        onClick={onSelect}
      >
        <span
          className={cn(
            'w-full truncate text-sm',
            active && 'font-medium',
            !rule.enabled && 'text-muted-foreground',
          )}
        >
          {rule.name.trim() || r.newName}
        </span>
        <span className="flex w-full min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <Zap className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{r.events[rule.event.kind]}</span>
        </span>
      </button>
      {autoDisabled ? (
        <CircleAlert className="size-4 shrink-0 text-danger" aria-label={r.disabledByFailures} />
      ) : null}
    </div>
  );
}

function RuleDetail({
  rule,
  workflowId,
  category,
  typeId,
  readOnly,
  autoDisabled,
}: {
  rule: WorkflowRule;
  workflowId: string;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
  autoDisabled: boolean;
}) {
  const r = ui.automation.rulesUi;
  const store = useRouteDocStore.getState;
  const document = useRouteDocStore((state) => state.document);
  const enable = useEnableRule(workflowId);
  return (
    <section
      aria-label={rule.name || r.newName}
      className="flex min-w-0 flex-col gap-5 rounded-xl bg-muted/40 p-4"
    >
      {autoDisabled ? (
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
      <RuleEditor
        rule={rule}
        document={document}
        category={category}
        typeId={typeId}
        readOnly={readOnly}
        onChange={(patch) => store().patchRule(rule.id, patch)}
      />
      <RuleJournal workflowId={workflowId} ruleId={rule.id} />
      {readOnly ? null : (
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-danger"
            onClick={() => store().removeRule(rule.id)}
          >
            <Trash2 />
            {r.remove}
          </Button>
        </div>
      )}
    </section>
  );
}

const RUN_ICON = { done: CircleCheck, skipped: CircleSlash, failed: CircleAlert } as const;

/** Журнал запусков: когда, по какой записи, что сделано или почему нет. */
function RuleJournal({ workflowId, ruleId }: { workflowId: string; ruleId: string }) {
  const r = ui.automation.rulesUi;
  const runs = useRuleRuns(workflowId, ruleId, true).data ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col">
        <span className="text-[13px] font-medium">{r.journal}</span>
        <span className="text-xs text-muted-foreground">{r.journalHint}</span>
      </div>
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{r.journalEmpty}</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1">
          {runs.map((run) => {
            const Icon = RUN_ICON[run.status];
            return (
              <li
                key={run.id}
                className="flex min-w-0 items-start gap-2 rounded-md bg-background/60 px-2.5 py-1.5 text-sm"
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
      return ` · ${r.runReasons.error}: ${run.reason.message}`;
    case 'step': {
      // Номер и причина упавшего шага — те же детали, что у отказа кнопки.
      const details = stepFailureDetailsSchema.safeParse(run.reason.details);
      if (!details.success) return ` · ${r.runReasons.step}`;
      const d = details.data;
      return ` · ${r.runReasons.step} ${d.step}: ${ui.automation.steps.failure.reasons[d.reason]}`;
    }
    default:
      return ` · ${r.runReasons[run.reason.kind]}`;
  }
}
