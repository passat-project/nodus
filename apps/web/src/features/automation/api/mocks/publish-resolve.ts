import type { PublishWorkflowResult, WorkflowDocument, WorkflowMigration } from '@nodus/contracts';

/**
 * Публикация в моке — как сервер (publish-planner `resolveDocId`/
 * `resolveRules`): черновые `new:*` статусы, кнопки, действия и ветки старта
 * получают постоянные id, ссылки на них (откуда/куда, цели route_if, ключи
 * раскладки, цели переносов) переписываются. Иначе вторая публикация в той же
 * сессии повторила бы `new:*` и мок разошёлся бы с сервером.
 */
export function resolvePublishedDocument(
  document: WorkflowDocument,
  migrations: readonly WorkflowMigration[],
  nextId: () => string,
): {
  document: WorkflowDocument;
  migrations: WorkflowMigration[];
  createdIds: NonNullable<PublishWorkflowResult['createdIds']>;
} {
  const ids = new Map<string, string>();
  const resolve = (id: string, bucket?: Record<string, string>): string => {
    if (!id.startsWith('new:')) return id;
    const known = ids.get(id);
    if (known) return known;
    const fresh = nextId();
    ids.set(id, fresh);
    if (bucket) bucket[id] = fresh;
    return fresh;
  };
  const createdStages: Record<string, string> = {};
  const createdTransitions: Record<string, string> = {};
  const createdActions: Record<string, string> = {};
  const createdBranches: Record<string, string> = {};

  const stages = document.stages.map((s) => ({ ...s, id: resolve(s.id, createdStages) }));
  const transitions = document.transitions.map((t) => ({
    ...t,
    id: resolve(t.id, createdTransitions),
    fromStageId: t.fromStageId === null ? null : resolve(t.fromStageId),
    toStageId: resolve(t.toStageId),
    rules: {
      ...t.rules,
      steps: t.rules.steps.map((p) =>
        p.kind === 'route_if' ? { ...p, toStageId: resolve(p.toStageId) } : p,
      ),
    },
  }));
  const actions = document.actions?.map((a) => ({
    ...a,
    id: resolve(a.id, createdActions),
    stageId: a.stageId === null ? null : resolve(a.stageId),
  }));
  const startBranches = document.startBranches?.map((b) => ({
    ...b,
    id: resolve(b.id, createdBranches),
    toStageId: resolve(b.toStageId),
  }));
  const layout = document.layout && {
    stages: Object.fromEntries(
      Object.entries(document.layout.stages).map(([id, point]) => [resolve(id), point]),
    ),
    transitions: Object.fromEntries(
      Object.entries(document.layout.transitions).map(([id, edge]) => [resolve(id), edge]),
    ),
    ...(document.layout.start ? { start: document.layout.start } : {}),
    ...(document.layout.startBranches
      ? {
          startBranches: Object.fromEntries(
            Object.entries(document.layout.startBranches).map(([id, edge]) => [resolve(id), edge]),
          ),
        }
      : {}),
  };
  return {
    document: {
      ...document,
      stages,
      transitions,
      ...(actions !== undefined ? { actions } : {}),
      ...(startBranches !== undefined ? { startBranches } : {}),
      ...(layout ? { layout } : {}),
    },
    migrations: migrations.map((m) => ({ ...m, toStageId: resolve(m.toStageId) })),
    createdIds: {
      stages: createdStages,
      transitions: createdTransitions,
      actions: createdActions,
      ...(Object.keys(createdBranches).length > 0 ? { startBranches: createdBranches } : {}),
    },
  };
}
