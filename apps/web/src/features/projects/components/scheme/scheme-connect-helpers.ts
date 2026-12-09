import {
  flowHandleIdSchema,
  type FlowHandleId,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type PublishWorkflowResult,
  type WorkflowDocument,
} from '@nodus/contracts';

import { applyCardPositionWithAreaFit } from './scheme-area-geometry.js';

/** Извлекает валидный идентификатор порта статуса (`t1..l3`), иначе `undefined`. */
export function parseSchemeStageHandle(
  handle: string | null | undefined,
): FlowHandleId | undefined {
  if (!handle) return undefined;
  const parsed = flowHandleIdSchema.safeParse(handle);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Чистые хелперы взаимодействия с холстом схемы проекта (ADR-0065 п. 4, 6, 8):
 * генерация id, добавление связей, перетягивание узлов и рёбер между статусами и карточками,
 * определение выбранного элемента инспектора.
 */

/** Генерирует короткий устойчивый идентификатор элемента схемы проекта (без спецсимволов). */
export function createSchemeElementId(prefix: 'area' | 'card' | 'edge'): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  return `${prefix}_${rand}`;
}

/** Создаёт новую авто-связь между карточками либо от карточки к первой вехе-переходу. */
export function buildDefaultSchemeEdge(
  scheme: ProjectSchemeDocument,
  workflow: WorkflowDocument | null,
): ProjectSchemeEdge | null {
  const src = scheme.cards[0];
  if (!src) return null;
  const secondCard = scheme.cards[1];
  const firstTransition = workflow?.transitions[0];
  if (!secondCard && !firstTransition) return null;
  return {
    id: createSchemeElementId('edge'),
    mode: 'auto',
    source: { kind: 'card', cardId: src.id, trigger: 'completed' },
    target: secondCard
      ? { kind: 'card', cardId: secondCard.id }
      : { kind: 'project_transition', transitionId: firstTransition!.id },
    enabled: true,
  };
}

/** Возвращает черновик схемы с локально переопределённой свёрнутостью областей (для `readOnly`). */
export function applyLocalCollapsedAreas(
  scheme: ProjectSchemeDocument,
  readOnly: boolean,
  localCollapsed: Readonly<Record<string, boolean>>,
): ProjectSchemeDocument {
  if (!readOnly || Object.keys(localCollapsed).length === 0) return scheme;
  return {
    ...scheme,
    areas: scheme.areas.map((a) =>
      localCollapsed[a.id] !== undefined ? { ...a, collapsed: localCollapsed[a.id]! } : a,
    ),
  };
}

/** Применяет новые координаты перетащенного узла холста (`area:` или `card:`) к схеме. */
export function applySchemeNodePosition(
  scheme: ProjectSchemeDocument,
  nodeId: string,
  pos: { x: number; y: number },
  options?: {
    expandedCardIds?: ReadonlySet<string>;
    stageCountByTypeId?: ReadonlyMap<string, number>;
  },
): ProjectSchemeDocument | null {
  if (nodeId.startsWith('area:')) {
    const areaId = nodeId.slice(5);
    return {
      ...scheme,
      areas: scheme.areas.map((a) => (a.id === areaId ? { ...a, position: pos } : a)),
    };
  }
  if (nodeId.startsWith('card:')) {
    return applyCardPositionWithAreaFit(scheme, nodeId.slice(5), pos, options);
  }
  return null;
}

/**
 * Результат создания связи перетягиванием на едином холсте схемы (ADR-0065 п. 4, 6, 8):
 * - `card → card`: авто-связь между работами (если протянуто из порта `stage:<id>` — привязывается к этому статусу);
 * - `status → card`: авто-связь от статуса проекта к карточке работы;
 * - `card → status`: связь-веха к входящему переходу в этот статус проекта.
 */
export function buildConnectedSchemeEdge(
  sourceNodeId: string | null,
  targetNodeId: string | null,
  workflow: WorkflowDocument | null,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): { edge: ProjectSchemeEdge } | { reason: 'no_incoming_transition' } | null {
  if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) return null;
  const srcIsCard = sourceNodeId.startsWith('card:');
  const dstIsCard = targetNodeId.startsWith('card:');
  const stageIds = new Set(workflow?.stages.map((s) => s.id) ?? []);
  const srcIsStage = stageIds.has(sourceNodeId);
  const dstIsStage = stageIds.has(targetNodeId);
  const cardStageId = sourceHandle?.startsWith('stage:') ? sourceHandle.slice(6) : null;
  const cardSource = (cardId: string): ProjectSchemeEdge['source'] =>
    cardStageId
      ? { kind: 'card', cardId, trigger: 'stage_reached', stageId: cardStageId }
      : { kind: 'card', cardId, trigger: 'completed' };

  if (srcIsCard && dstIsCard) {
    return {
      edge: {
        id: createSchemeElementId('edge'),
        mode: 'auto',
        source: cardSource(sourceNodeId.slice(5)),
        target: { kind: 'card', cardId: targetNodeId.slice(5) },
        enabled: true,
      },
    };
  }
  if (srcIsStage && dstIsCard) {
    const srcPort = parseSchemeStageHandle(sourceHandle);
    return {
      edge: {
        id: createSchemeElementId('edge'),
        mode: 'auto',
        source: { kind: 'project_stage', stageId: sourceNodeId },
        target: { kind: 'card', cardId: targetNodeId.slice(5) },
        ...(srcPort ? { sourceHandle: srcPort } : {}),
        enabled: true,
      },
    };
  }
  if (srcIsCard && dstIsStage) {
    const incoming = workflow?.transitions.find((t) => t.toStageId === targetNodeId);
    if (!incoming) return { reason: 'no_incoming_transition' };
    const tgtPort = parseSchemeStageHandle(targetHandle);
    return {
      edge: {
        id: createSchemeElementId('edge'),
        mode: 'auto',
        source: cardSource(sourceNodeId.slice(5)),
        target: { kind: 'project_transition', transitionId: incoming.id },
        ...(tgtPort ? { targetHandle: tgtPort } : {}),
        enabled: true,
      },
    };
  }
  return null;
}

/**
 * Переподключает конец существующей связи схемы (`edge:<id>`) на другой порт статуса
 * или другой узел (включая переподключение на стороне статуса для связей свёрнутой области
 * `area:*`), сохраняя режим и настройки при неизменном типе конца.
 */
export function reconnectSchemeEdge(params: {
  scheme: ProjectSchemeDocument;
  edgeId: string;
  source: string | null;
  target: string | null;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  workflow: WorkflowDocument | null;
}): { scheme: ProjectSchemeDocument } | { reason: 'no_incoming_transition' } | null {
  const { scheme, edgeId, source, target, sourceHandle, targetHandle, workflow } = params;
  const existing = scheme.edges.find((e) => e.id === edgeId);
  if (!existing || !source || !target || source === target) return null;

  // Если область свёрнута, React Flow при переподключении отдаёт `area:<id>` на стороне
  // свёрнутой папки — подставляем исходную карточку этой связи, чтобы не потерять её.
  const effectiveSource =
    source.startsWith('area:') && existing.source.kind === 'card'
      ? `card:${existing.source.cardId}`
      : source;
  const effectiveTarget =
    target.startsWith('area:') && existing.target.kind === 'card'
      ? `card:${existing.target.cardId}`
      : target;
  const effectiveSourceHandle =
    source.startsWith('area:') && existing.source.kind === 'card' && existing.source.stageId
      ? `stage:${existing.source.stageId}`
      : sourceHandle;

  const built = buildConnectedSchemeEdge(
    effectiveSource,
    effectiveTarget,
    workflow,
    effectiveSourceHandle,
    targetHandle,
  );
  if (!built) return null;
  if ('reason' in built) return built;

  const incomingStageId = effectiveSourceHandle?.startsWith('stage:')
    ? effectiveSourceHandle.slice(6)
    : null;
  const sameCardSource =
    existing.source.kind === 'card' &&
    built.edge.source.kind === 'card' &&
    existing.source.cardId === built.edge.source.cardId &&
    (incomingStageId === null || existing.source.stageId === incomingStageId);
  const nextSource = sameCardSource ? existing.source : built.edge.source;
  const existingTargetTransitionId =
    existing.target.kind === 'project_transition' ? existing.target.transitionId : null;
  const nextTarget =
    existingTargetTransitionId !== null &&
    built.edge.target.kind === 'project_transition' &&
    workflow?.transitions.find((t) => t.id === existingTargetTransitionId)?.toStageId ===
      effectiveTarget
      ? existing.target
      : built.edge.target;

  const nextEdge: ProjectSchemeEdge = {
    id: existing.id,
    mode: existing.mode,
    source: nextSource,
    target: nextTarget,
    enabled: existing.enabled,
    ...(existing.labelT !== undefined ? { labelT: existing.labelT } : {}),
    ...(built.edge.sourceHandle ? { sourceHandle: built.edge.sourceHandle } : {}),
    ...(built.edge.targetHandle ? { targetHandle: built.edge.targetHandle } : {}),
  };
  return {
    scheme: {
      ...scheme,
      edges: scheme.edges.map((e) => (e.id === edgeId ? nextEdge : e)),
    },
  };
}

/** Обновляет геометрию оформления связи схемы (`labelT`, `shift`, `offset`). */
export function patchSchemeEdgeLayout(
  scheme: ProjectSchemeDocument,
  edgeId: string,
  patch: { labelT?: number; shift?: number | null; offset?: number | null },
): ProjectSchemeDocument {
  return {
    ...scheme,
    edges: scheme.edges.map((e) => {
      if (e.id !== edgeId) return e;
      const next = { ...e };
      if (patch.labelT !== undefined) {
        next.labelT = Math.max(0, Math.min(1, Math.round(patch.labelT * 1000) / 1000));
      }
      if (patch.shift !== undefined) {
        if (patch.shift === null) delete next.shift;
        else next.shift = Math.max(-2000, Math.min(2000, Math.round(patch.shift)));
      }
      if (patch.offset !== undefined) {
        if (patch.offset === null) delete next.offset;
        else next.offset = Math.max(0, Math.min(400, Math.round(patch.offset)));
      }
      return next;
    }),
  };
}

/** Обратная обёртка для тестов: соединение двух карточек на холсте. */
export function buildConnectedCardEdge(
  sourceNodeId: string | null,
  targetNodeId: string | null,
): ProjectSchemeEdge | null {
  const res = buildConnectedSchemeEdge(sourceNodeId, targetNodeId, null);
  return res && 'edge' in res ? res.edge : null;
}

/** Определяет выбор элемента инспектора по id узла React Flow. */
export function resolveSchemeNodeSelection(
  nodeId: string,
): { kind: 'area' | 'card'; id: string } | null {
  if (nodeId.startsWith('area:')) return { kind: 'area', id: nodeId.slice(5) };
  if (nodeId.startsWith('card:')) return { kind: 'card', id: nodeId.slice(5) };
  return null;
}

/** Определяет выбор связи или вехи инспектора по id ребра React Flow. */
export function resolveSchemeEdgeSelection(
  edgeId: string,
  workflow: WorkflowDocument | null,
): { kind: 'edge' | 'transition'; id: string } | null {
  if (edgeId.startsWith('edge:')) return { kind: 'edge', id: edgeId.slice(5) };
  if (workflow?.transitions.some((t) => t.id === edgeId)) return { kind: 'transition', id: edgeId };
  return null;
}

/**
 * Переписывает временные `new:*` ссылки маршрута (`stageId`, `transitionId`, `actionId`)
 * в связях и вехах схемы на реальные UUID, созданные при публикации маршрута (ADR-0065 п. 4).
 */
export function remapSchemeTempWorkflowIds(
  scheme: ProjectSchemeDocument,
  createdIds: PublishWorkflowResult['createdIds'],
): ProjectSchemeDocument {
  if (!createdIds) return scheme;
  const st = (id: string) => createdIds.stages[id] ?? id;
  const tr = (id: string) => createdIds.transitions[id] ?? id;
  const act = (id: string) => createdIds.actions[id] ?? id;
  return {
    ...scheme,
    edges: scheme.edges.map((edge) => {
      const source =
        edge.source.kind === 'project_stage'
          ? { ...edge.source, stageId: st(edge.source.stageId) }
          : edge.source.kind === 'project_transition'
            ? { ...edge.source, transitionId: tr(edge.source.transitionId) }
            : edge.source.kind === 'project_action'
              ? { ...edge.source, actionId: act(edge.source.actionId) }
              : edge.source;
      const target =
        edge.target.kind === 'project_transition'
          ? { ...edge.target, transitionId: tr(edge.target.transitionId) }
          : edge.target;
      return { ...edge, source, target };
    }),
    milestones: scheme.milestones.map((m) => ({ ...m, transitionId: tr(m.transitionId) })),
  };
}

/**
 * Единая проверка права включать автовеху (`autoApply`) на переходе проекта (SEC-4):
 * без `WORKFLOW_MANAGE` запрещено включать автовеху на защищённых переходах (зеркало сервера).
 */
export function canToggleMilestoneAutoForTransition(params: {
  transitionId: string;
  workflow: WorkflowDocument | null;
  scheme: ProjectSchemeDocument;
  canManageWorkflow: boolean;
}): boolean {
  const { transitionId, workflow, scheme, canManageWorkflow } = params;
  if (canManageWorkflow) return true;
  const transition = workflow?.transitions.find((t) => t.id === transitionId);
  if (!transition) return false;
  if (scheme.milestones.some((m) => m.transitionId === transitionId && m.autoApply)) return true;
  const toStage = workflow?.stages.find((st) => st.id === transition.toStageId);
  return (
    !transition.form?.enabled &&
    !transition.press &&
    transition.rules.steps.length === 0 &&
    transition.rules.validators.length === 0 &&
    transition.rules.conditions.length === 0 &&
    Boolean(toStage) &&
    toStage?.systemState !== 'closed' &&
    !toStage?.resultIssued
  );
}
