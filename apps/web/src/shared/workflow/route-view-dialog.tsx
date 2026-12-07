import { useMemo } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { useNavigate } from '@tanstack/react-router';
import type { TaskDetail, WorkflowTransition } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Button } from '@nodus/ui/components/button';
import { Workflow, X } from 'lucide-react';

import { useAuthStore } from '../auth-store.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { FlowCanvas } from '../flow/flow-canvas.js';
import { buildRouteGraph } from '../flow/route-graph.js';
import { useWorkflowDetail } from './workflow-api.js';

/** Данные сущности для просмотра схемы маршрута (задача или проект, #378, #856). */
interface RouteViewTarget {
  workflowId: string;
  stageId: string;
  typeName: string;
  /** Если задан — маршрут типа проекта (право `project_setup.manage`, поверхность `ptype`). */
  projectTypeId?: string;
}

/**
 * «Схема маршрута» задачи или проекта (#378, #856): большой диалог (~1200×80vh)
 * с холстом только для чтения — расстановка общая (как её оставил настройщик),
 * текущий статус светится, кнопки, доступные пользователю, — в силе,
 * остальные приглушены. Холст вписывается после раскрытия диалога.
 * «Открыть в редакторе» — с правом `workflow.manage` (или `project_setup.manage`
 * для маршрута проекта).
 */
export function RouteViewDialog({
  open,
  onClose,
  task,
  target,
  transitions,
}: {
  open: boolean;
  onClose: () => void;
  /** Устаревший алиас для задач — сохраняет обратную совместимость `TaskStageField`. */
  task?: TaskDetail;
  /** Универсальная цель просмотра маршрута (используется в карточке проекта). */
  target?: RouteViewTarget;
  transitions: readonly WorkflowTransition[] | undefined;
}) {
  const resolved = useMemo<RouteViewTarget | null>(
    () =>
      target ??
      (task
        ? { workflowId: task.workflowId, stageId: task.stage.id, typeName: task.type.name }
        : null),
    [target, task],
  );
  const workflow = useWorkflowDetail(open && resolved ? resolved.workflowId : null);
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const permissions = useAuthStore((s) => s.user?.permissions) ?? [];
  const isProjectRoute = Boolean(resolved?.projectTypeId);
  const canManage = isProjectRoute
    ? permissions.includes(Permission.PROJECT_SETUP_MANAGE) ||
      permissions.includes(Permission.WORKFLOW_MANAGE)
    : permissions.includes(Permission.WORKFLOW_MANAGE);

  const graph = useMemo(() => {
    if (!workflow.data || !resolved) return null;
    return buildRouteGraph(workflow.data.document, {
      readOnly: true,
      currentStageId: resolved.stageId,
      highlightedTransitionIds: new Set(transitions?.map((t) => t.id) ?? []),
    });
  }, [workflow.data, resolved, transitions]);

  const typeId = workflow.data?.typeIds[0];
  // На телефоне редактора схем нет — кнопку «Открыть в редакторе» не показываем.
  const canOpenEditor = !isMobile && canManage && Boolean(resolved?.projectTypeId ?? typeId);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[80vh] w-[92vw] max-w-[1200px] flex-col sm:max-w-[1200px]"
      >
        {/* Крестик — в СТРОКЕ шапки, а не absolute-углом корпуса: он стоит
            на одной линии с заголовком и «Открыть в редакторе» (вердикт
            владельца 22.10, скриншот «крестик выше надписей»). */}
        <DialogHeader className="flex-row items-center justify-between gap-3 space-y-0">
          <DialogTitle>
            {ui.automation.routeViewOfType} «{resolved?.typeName ?? ''}»
          </DialogTitle>
          <span className="flex shrink-0 items-center gap-1">
            {canOpenEditor ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClose();
                  // Чистый search без `prev.cards`, чтобы карточка сущности
                  // закрывалась и не перекрывала открывшийся конструктор схемы.
                  void navigate({
                    to: '/automation',
                    search: {
                      tab: 'processes',
                      ...(resolved?.projectTypeId
                        ? { ptype: resolved.projectTypeId }
                        : { type: typeId }),
                    },
                  });
                }}
              >
                <Workflow className="size-3.5" strokeWidth={1.75} />
                {ui.automation.openInEditor}
              </Button>
            ) : null}
            <Button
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
        <div className="min-h-0 flex-1 rounded-[14px] border">
          {graph ? (
            <ReactFlowProvider>
              <FlowCanvas nodes={graph.nodes} edges={graph.edges} interactive={false} />
            </ReactFlowProvider>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
