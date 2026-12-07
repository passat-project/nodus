import { Fragment } from 'react';
import { ArrowRight, ChevronRight, Loader2, Lock, Zap } from 'lucide-react';
import type {
  ProjectDetail,
  WorkflowAction,
  WorkflowRule,
  WorkflowTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { groupProcessButtons } from '../../../shared/workflow/process-buttons.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';
import { autoRuleNamesForTransition } from '../lib/project-route-geometry.js';

/** Строка одного перехода в мобильной шторке: действие + целевой статус + причина блокировки. */
function MobileTransitionItem({
  transition,
  primary,
  running,
  autoRules,
  onSelect,
}: {
  transition: WorkflowTransition;
  primary: boolean;
  running: boolean;
  autoRules: readonly string[];
  onSelect: () => void;
}) {
  const blocked = transition.blockedBy.length > 0;
  const Icon = transitionIconFor(transition.toStageState, transition.toStageOutcome);
  const targetTone = stageTone[transition.toStageColor];
  const blockedText = blocked
    ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(transition.blockedBy)}`
    : null;

  return (
    <button
      type="button"
      data-mobile-transition={transition.id}
      data-blocked={blocked || undefined}
      aria-busy={running || undefined}
      onClick={onSelect}
      className={cn(
        'flex min-h-14 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors',
        primary
          ? 'bg-primary text-primary-foreground active:bg-primary-hover'
          : 'border border-border/60 bg-card text-foreground active:bg-accent',
        blocked && (primary ? 'opacity-65' : 'opacity-70'),
      )}
    >
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg',
          primary ? 'bg-primary-foreground/15 text-primary-foreground' : 'bg-muted text-foreground',
        )}
      >
        {running ? (
          <Loader2 className="size-4 animate-spin" strokeWidth={1.75} />
        ) : (
          <Icon className="size-4" strokeWidth={1.75} />
        )}
      </span>

      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium leading-snug">{transition.name}</span>
        <span
          className={cn(
            'flex items-center gap-1.5 text-xs leading-snug',
            primary ? 'text-primary-foreground/85' : 'text-muted-foreground',
          )}
        >
          <ArrowRight className="size-3 shrink-0 opacity-75" strokeWidth={2} aria-hidden />
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              primary ? 'bg-primary-foreground' : targetTone.dot,
            )}
          />
          <span className="truncate">{transition.toStageName}</span>
        </span>

        {blockedText ? (
          <span
            className={cn(
              'mt-0.5 flex items-center gap-1 text-xs leading-snug',
              primary ? 'text-primary-foreground/85' : 'text-warning',
            )}
          >
            <Lock className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
            <span className="truncate">{blockedText}</span>
          </span>
        ) : autoRules.length > 0 ? (
          <span
            className={cn(
              'mt-0.5 flex items-center gap-1 font-mono text-label-sm leading-snug',
              primary ? 'text-primary-foreground/80' : 'text-muted-foreground',
            )}
          >
            <Zap
              className={cn('size-3 shrink-0', !primary && 'text-primary')}
              strokeWidth={2}
              aria-hidden
            />
            <span className="truncate">{`${ui.projects.route.autoBadge}: ${autoRules[0]}`}</span>
          </span>
        ) : null}
      </span>

      {blocked ? (
        <Lock
          className={cn('size-4 shrink-0', primary ? 'text-primary-foreground/80' : 'text-warning')}
          strokeWidth={1.75}
          aria-hidden
        />
      ) : (
        <ChevronRight
          className={cn(
            'size-4 shrink-0',
            primary ? 'text-primary-foreground/80' : 'text-muted-foreground',
          )}
          strokeWidth={1.75}
          aria-hidden
        />
      )}
    </button>
  );
}

/** Строка действия без смены статуса в мобильной шторке проекта. */
function MobileActionItem({
  action,
  running,
  onSelect,
}: {
  action: WorkflowAction;
  running: boolean;
  onSelect: () => void;
}) {
  const blocked = action.blockedBy.length > 0;
  const blockedText = blocked
    ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}`
    : null;

  return (
    <button
      type="button"
      data-mobile-action={action.id}
      data-blocked={blocked || undefined}
      aria-busy={running || undefined}
      onClick={onSelect}
      className={cn(
        'flex min-h-12 w-full items-center gap-3 rounded-xl border border-border/60 bg-card px-3.5 py-2.5 text-left text-foreground transition-colors active:bg-accent',
        blocked && 'opacity-70',
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        {running ? (
          <Loader2 className="size-4 animate-spin" strokeWidth={1.75} />
        ) : (
          <Zap className="size-4" strokeWidth={1.75} />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium leading-snug">{action.name}</span>
        {blockedText ? (
          <span className="flex items-center gap-1 text-xs text-warning">
            <Lock className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
            <span className="truncate">{blockedText}</span>
          </span>
        ) : null}
      </span>
      {blocked ? (
        <Lock className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden />
      ) : (
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.75}
          aria-hidden
        />
      )}
    </button>
  );
}

/**
 * Мобильная шторка переходов и действий проекта (< 768px):
 * без canvas-графа и без кнопки «Настроить схему» (на телефоне редактора нет).
 * Показывает текущий статус в шапке и список всех доступных кнопок с чётким
 * указанием целевого статуса (`→ Статус`), блокировок и действий проекта.
 */
export function MobileProjectRouteSheet({
  open,
  onClose,
  project,
  transitions,
  actions,
  rules,
  runningId,
  actionRunningId,
  onSelectTransition,
  onSelectAction,
}: {
  open: boolean;
  onClose: () => void;
  project: ProjectDetail;
  transitions: readonly WorkflowTransition[];
  actions: readonly WorkflowAction[];
  rules: readonly WorkflowRule[] | undefined;
  runningId: string | null;
  actionRunningId: string | null;
  onSelectTransition: (transition: WorkflowTransition) => void;
  onSelectAction?: (action: WorkflowAction) => void;
}) {
  const active = project.archivedAt === null;
  const visibleTransitions = active ? transitions : [];
  const visibleActions = active ? actions : [];
  const { primary, visible, menu } = groupProcessButtons([...visibleTransitions]);
  const orderedSecondary = [...visible, ...menu];
  const firstRareIndex = orderedSecondary.findIndex((item) => item.display === 'menu');
  const hasControls = Boolean(primary) || orderedSecondary.length > 0 || visibleActions.length > 0;
  const currentTone = stageTone[project.stage.color];
  const s = ui.projects.route;

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={ui.projects.fieldStatus}
      headerActions={
        <span
          className={cn(
            'inline-flex h-6 shrink-0 items-center gap-1.5 rounded border px-2 font-mono text-label font-medium',
            currentTone.chip,
          )}
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', currentTone.dot)} />
          <span className="truncate whitespace-nowrap">{project.stage.name}</span>
        </span>
      }
    >
      <div className="flex flex-col gap-2.5 p-3">
        {!active ? (
          <p className="px-1 py-2 text-sm text-muted-foreground">{s.archivedHint}</p>
        ) : !hasControls ? (
          <p className="px-1 py-2 text-sm text-muted-foreground">{s.noTransitions}</p>
        ) : (
          <>
            {primary ? (
              <MobileTransitionItem
                transition={primary}
                primary
                running={runningId === primary.id}
                autoRules={autoRuleNamesForTransition(rules, primary.id)}
                onSelect={() => onSelectTransition(primary)}
              />
            ) : null}

            {orderedSecondary.length > 0 ? (
              <div className="flex flex-col gap-2">
                {orderedSecondary.map((transition, index) => (
                  <Fragment key={transition.id}>
                    {index === firstRareIndex && (primary || firstRareIndex > 0) ? (
                      <div className="my-0.5 h-px bg-border" />
                    ) : null}
                    <MobileTransitionItem
                      transition={transition}
                      primary={false}
                      running={runningId === transition.id}
                      autoRules={autoRuleNamesForTransition(rules, transition.id)}
                      onSelect={() => onSelectTransition(transition)}
                    />
                  </Fragment>
                ))}
              </div>
            ) : null}

            {visibleActions.length > 0 && onSelectAction ? (
              <div className="mt-1 flex flex-col gap-2">
                <div className="px-1 pt-1">
                  <NodeLabel label={ui.automation.panel.sectionActions} />
                </div>
                {visibleActions.map((action) => (
                  <MobileActionItem
                    key={action.id}
                    action={action}
                    running={actionRunningId === action.id}
                    onSelect={() => onSelectAction(action)}
                  />
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </AdaptiveSheet>
  );
}
