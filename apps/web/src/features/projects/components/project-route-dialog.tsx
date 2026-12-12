import { Workflow, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { ProjectDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { Permission, splitTransitionBlockers, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { groupProcessButtons } from '../../../shared/workflow/process-buttons.js';
import { useWorkflowDetail } from '../../../shared/workflow/workflow-api.js';
import {
  autoRuleNamesForTransition,
  buildLocalRouteGeometry,
} from '../lib/project-route-geometry.js';
import { MobileProjectRouteSheet } from './mobile-project-route-sheet.js';
import { ProjectRouteGraph } from './project-route-graph.js';
import { ProjectRouteMilestones } from './project-route-milestones.js';
import {
  buildProjectActionSlot,
  buildProjectTransitionSlot,
  ProjectRouteToolbar,
} from './project-route-slots.js';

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
  const isMobile = useIsMobile();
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
  const projectAccess = useMemo(
    () => ({ canEdit: active, canLogTime: false, canCheck: false }),
    [active],
  );
  const visibleTransitions = useMemo(() => (active ? transitions : []), [active, transitions]);
  const visibleActions = useMemo(() => (active ? actions : []), [active, actions]);
  const geo = useMemo(
    () => buildLocalRouteGeometry(project.stage, visibleTransitions, projectAccess),
    [project.stage, visibleTransitions, projectAccess],
  );

  const { primary, visible, menu } = groupProcessButtons([...visibleTransitions]);
  const secondary = [...visible, ...menu];

  const activeTransitionId = firingId ?? hoveredId;
  const activeTransition = activeTransitionId
    ? (visibleTransitions.find((t) => t.id === activeTransitionId) ?? null)
    : null;
  const activeExternal = activeTransition
    ? splitTransitionBlockers(activeTransition.blockedBy, projectAccess).external
    : [];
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
        // На мобильном графа нет — шторка закрывается сразу без задержки импульса.
        const rest = isMobile ? 0 : Math.max(0, FIRE_CLOSE_DELAY_MS - (Date.now() - firedAt));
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

  const toSlotItem = (transition: WorkflowTransition) =>
    buildProjectTransitionSlot({
      transition,
      canEdit: active,
      running: runningId === transition.id || firingId === transition.id,
      onHoverChange: (hovered) => {
        if (firingId) return;
        setHoveredId((prev) => (hovered ? transition.id : prev === transition.id ? null : prev));
      },
      onSelect: () => handleSelect(transition),
    });

  const toActionSlotItem = (action: WorkflowAction) =>
    buildProjectActionSlot({
      action,
      canEdit: active,
      running: actionRunningId === action.id,
      onSelect: () => onSelectAction?.(action, { onDialogOpened: onClose }),
    });

  const s = ui.projects.route;
  const currentTone = stageTone[project.stage.color];
  const heading = project.type?.name ? `${s.title} «${project.type.name}»` : s.title;

  if (isMobile) {
    return (
      <MobileProjectRouteSheet
        open={open}
        onClose={onClose}
        project={project}
        transitions={visibleTransitions}
        actions={visibleActions}
        rules={workflow.data?.document.rules}
        runningId={runningId ?? firingId}
        actionRunningId={actionRunningId}
        onSelectTransition={handleSelect}
        onSelectAction={
          onSelectAction ? (a) => onSelectAction(a, { onDialogOpened: onClose }) : undefined
        }
      />
    );
  }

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
              <span className="optical-center leading-none whitespace-nowrap">
                {project.stage.name}
              </span>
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

        <ProjectRouteMilestones transitions={visibleTransitions} onCloseDialog={onClose} />

        <ProjectRouteToolbar
          active={active}
          primary={primary}
          secondary={secondary}
          visibleActions={visibleActions}
          hasActionHandler={Boolean(onSelectAction)}
          activeExternal={activeExternal}
          activeAutoRules={activeAutoRules}
          toSlotItem={toSlotItem}
          toActionSlotItem={toActionSlotItem}
        />
      </DialogContent>
    </Dialog>
  );
}
