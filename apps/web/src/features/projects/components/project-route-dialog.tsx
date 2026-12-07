import { Lock, Workflow, X, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { ProjectDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../shared/auth-store.js';
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { groupProcessButtons } from '../../../shared/workflow/process-buttons.js';
import {
  PROCESS_SLOT_MENU_CLASS,
  ProcessButtonSlot,
  ProcessSlotRow,
  processSlotLabels,
  type ProcessSlotItem,
} from '../../../shared/workflow/process-button-slot.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';
import { useWorkflowDetail } from '../../../shared/workflow/workflow-api.js';
import {
  autoRuleNamesForTransition,
  buildLocalRouteGeometry,
} from '../lib/project-route-geometry.js';
import { ProjectRouteGraph } from './project-route-graph.js';

/** Короткая пауза для завершения визуального импульса при мгновенном переходе (мс). */
const FIRE_CLOSE_DELAY_MS = 380;

/**
 * Окно маршрута проекта при клике на системное поле «Статус» во вкладке «О проекте» (#856):
 * - сверху — чистая локальная некликабельная схема текущего этапа и доступных
 *   переходов (`ProjectRouteGraph`) с полными названиями без обрезания;
 * - снизу — родная полоса кнопок переходов (`ProcessButtonSlot`, primary +
 *   второстепенные) и компактная кнопка-молния `⚡` действий без смены статуса
 *   (только если у проекта есть доступные действия). Справа в полосе при наведении
 *   на заблокированную или автоматическую кнопку тихо появляется причина блокировки
 *   или бейдж автоправила.
 */
export function ProjectRouteDialog({
  open,
  onClose,
  project,
  transitions,
  actions = [],
  runningId,
  actionRunningId = null,
  onSelectTransition,
  onSelectAction,
}: {
  open: boolean;
  onClose: () => void;
  project: ProjectDetail;
  transitions: readonly WorkflowTransition[];
  actions?: readonly WorkflowAction[];
  runningId: string | null;
  actionRunningId?: string | null;
  onSelectTransition: (
    transition: WorkflowTransition,
    opts?: {
      onDialogOpened?: () => void;
      onInstantSuccess?: () => void;
      onInstantError?: () => void;
    },
  ) => void;
  onSelectAction?: (action: WorkflowAction, opts?: { onDialogOpened?: () => void }) => void;
}) {
  // Документ маршрута нужен только опционально для бейджа автоправил — сама
  // локальная схема строится мгновенно из `project.stage` и `transitions`.
  const workflow = useWorkflowDetail(open && project.workflowId ? project.workflowId : null);
  const navigate = useNavigate();
  const permissions = useAuthStore((s) => s.user?.permissions) ?? [];
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [firingId, setFiringId] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const clearCloseTimer = () => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCloseTimer();
    };
  }, []);

  const canOpenEditor =
    Boolean(project.type?.id) &&
    (permissions.includes(Permission.PROJECT_SETUP_MANAGE) ||
      permissions.includes(Permission.WORKFLOW_MANAGE));

  const active = project.archivedAt === null;
  const visibleTransitions = useMemo(() => (active ? transitions : []), [active, transitions]);
  const visibleActions = useMemo(() => (active ? actions : []), [active, actions]);
  const geo = useMemo(
    () => buildLocalRouteGeometry(project.stage, visibleTransitions),
    [project.stage, visibleTransitions],
  );

  const { primary, visible, menu } = groupProcessButtons([...visibleTransitions]);
  const secondary = [...visible, ...menu];

  const activeTransitionId = firingId ?? hoveredId;
  const activeTransition = activeTransitionId
    ? (visibleTransitions.find((t) => t.id === activeTransitionId) ?? null)
    : null;
  const activeBlocked = Boolean(activeTransition && activeTransition.blockedBy.length > 0);
  const activeAutoRules = activeTransition
    ? autoRuleNamesForTransition(workflow.data?.document.rules, activeTransition.id)
    : [];

  const handleSelect = (transition: WorkflowTransition) => {
    // Защита от повторного клика, пока запрос в полёте или доигрывает импульс.
    if (firingId !== null || runningId !== null) return;
    const hasWindow = Boolean(transition.form) || (transition.stepInputs?.length ?? 0) > 0;
    const isBlocked = transition.blockedBy.length > 0;
    if (hasWindow || isBlocked) {
      onSelectTransition(transition, { onDialogOpened: onClose });
      return;
    }
    setFiringId(transition.id);
    const firedAt = Date.now();
    onSelectTransition(transition, {
      onInstantError: () => {
        if (!mountedRef.current) return;
        setFiringId(null);
      },
      onInstantSuccess: () => {
        if (!mountedRef.current) return;
        const rest = Math.max(0, FIRE_CLOSE_DELAY_MS - (Date.now() - firedAt));
        clearCloseTimer();
        if (rest === 0) {
          setFiringId(null);
          onClose();
          return;
        }
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null;
          if (!mountedRef.current) return;
          setFiringId(null);
          onClose();
        }, rest);
      },
    });
  };

  const toSlotItem = (transition: WorkflowTransition): ProcessSlotItem => {
    const blocked = transition.blockedBy.length > 0;
    const Icon = transitionIconFor(transition.toStageState, transition.toStageOutcome);
    return {
      id: transition.id,
      name: transition.name,
      icon: <Icon className="size-4 shrink-0" strokeWidth={1.75} />,
      blocked,
      ...(blocked
        ? {
            blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(transition.blockedBy)}`,
          }
        : {}),
      running: runningId === transition.id || firingId === transition.id,
      title: `${transition.name}: ${transition.toStageName}`,
      rare: transition.display === 'menu',
      onHoverChange: (hovered) => {
        if (firingId) return;
        setHoveredId((prev) => (hovered ? transition.id : prev === transition.id ? null : prev));
      },
      onSelect: () => handleSelect(transition),
    };
  };

  const toActionSlotItem = (action: WorkflowAction): ProcessSlotItem => {
    const blocked = action.blockedBy.length > 0;
    return {
      id: action.id,
      name: action.name,
      icon: <Zap className="size-4 shrink-0" strokeWidth={1.75} />,
      blocked,
      ...(blocked
        ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}` }
        : {}),
      running: actionRunningId === action.id,
      title: action.form ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
      rare: action.display === 'menu',
      onSelect: () => onSelectAction?.(action, { onDialogOpened: onClose }),
    };
  };

  const s = ui.projects.route;
  const currentTone = stageTone[project.stage.color];
  const heading = project.type?.name ? `${s.title} «${project.type.name}»` : s.title;
  const hasControls = Boolean(primary) || secondary.length > 0 || visibleActions.length > 0;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex w-[95vw] max-w-[940px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[940px]"
      >
        <DialogHeader className="flex-row items-center justify-between gap-3 space-y-0 border-b border-border px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <DialogTitle className="truncate text-base font-semibold">{heading}</DialogTitle>
            <span
              className={cn(
                'inline-flex h-6 shrink-0 items-center gap-1.5 rounded border px-2 font-mono text-label font-medium tracking-[0.06em]',
                currentTone.chip,
              )}
            >
              <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', currentTone.dot)} />
              <span className="pt-px leading-none whitespace-nowrap">{project.stage.name}</span>
            </span>
          </div>
          <span className="flex shrink-0 items-center gap-1">
            {canOpenEditor && project.type?.id ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClose();
                  // Чистый search без `prev.cards`, чтобы карточка проекта
                  // закрывалась и не перекрывала открывшийся конструктор схемы.
                  void navigate({
                    to: '/automation',
                    search: { tab: 'processes', ptype: project.type!.id },
                  });
                }}
              >
                <Workflow className="size-3.5" strokeWidth={1.75} />
                {s.openEditor}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={ui.common.close}
              title={ui.common.close}
              onClick={onClose}
            >
              <X className="size-4" strokeWidth={1.75} />
            </Button>
          </span>
        </DialogHeader>

        <ProjectRouteGraph
          geo={geo}
          activeTransition={activeTransition}
          firing={firingId !== null}
        />

        {/* Родная нижняя полоса кнопок переходов Nodus + компактная молния действий. */}
        <div
          role="toolbar"
          aria-label={ui.projects.processBarAria}
          className="flex h-16 shrink-0 flex-nowrap items-center gap-2 border-t border-border bg-card px-5"
        >
          {!active ? (
            <span className="text-sm text-muted-foreground">{s.archivedHint}</span>
          ) : !hasControls ? (
            <span className="text-sm text-muted-foreground">{s.noTransitions}</span>
          ) : (
            <>
              <div className="flex shrink-0 items-center gap-1.5">
                {primary ? (
                  <ProcessButtonSlot items={[toSlotItem(primary)]} main slotLabel={primary.name} />
                ) : null}
                {secondary.length > 0 ? (
                  <ProcessButtonSlot
                    items={secondary.map(toSlotItem)}
                    slotLabel={processSlotLabels.secondary}
                  />
                ) : null}
                {visibleActions.length > 0 && onSelectAction ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={s.actionsTrigger}
                        title={s.actionsTrigger}
                        className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-primary transition-colors hover:bg-accent data-[state=open]:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      >
                        <Zap className="size-4" strokeWidth={1.75} aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      side="top"
                      align="start"
                      className={PROCESS_SLOT_MENU_CLASS}
                    >
                      {visibleActions.map((action) => (
                        <ProcessSlotRow key={action.id} item={toActionSlotItem(action)} />
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>

              {/* Справа в полосе — только контекстная деталь при наведении (блокировка или автоправило). */}
              {activeTransition && activeBlocked ? (
                <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <Lock className="size-3.5 shrink-0 text-warning" strokeWidth={1.75} />
                  <span className="truncate">
                    {`${ui.tasks.processBlockedMissing} ${gateReasonsText(activeTransition.blockedBy)}`}
                  </span>
                </span>
              ) : activeTransition && activeAutoRules.length > 0 ? (
                <span
                  title={activeAutoRules.join(', ')}
                  className="ml-auto inline-flex min-w-0 items-center gap-1 rounded border border-border bg-muted/50 px-2 py-0.5 font-mono text-label-sm text-muted-foreground"
                >
                  <Zap className="size-3 shrink-0 text-primary" strokeWidth={2} />
                  <span className="truncate">{`${s.autoBadge}: ${activeAutoRules[0]}`}</span>
                </span>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
