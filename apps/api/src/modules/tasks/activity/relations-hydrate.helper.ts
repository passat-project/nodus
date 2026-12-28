import type { TaskRef, TaskRelation, TaskRelationKind } from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { stageDto } from '../tasks/task-dto.mapper.js';

/** Сырая строка связанной задачи из `RelationsRepository`. */
export interface RawRelatedTask {
  id: string;
  number: number;
  title: string;
  typeId?: string;
  stageId?: string;
  assigneeId?: string | null;
  deadline?: Date | null;
}

/** Батч-гидратация списка связей задачи полями типа, стадии и ответственного (#1965). */
export async function hydrateTaskRelations(
  out: readonly { id: string; kind: string; toTask: RawRelatedTask }[],
  inc: readonly { id: string; kind: string; fromTask: RawRelatedTask }[],
  catalog?: ProcessCatalogReader,
  profiles?: UserProfileReader,
): Promise<TaskRelation[]> {
  const rawTasks = [...out.map((r) => r.toTask), ...inc.map((r) => r.fromTask)];
  const stageIds = [...new Set(rawTasks.map((t) => t.stageId).filter(Boolean))] as string[];
  const typeIds = [...new Set(rawTasks.map((t) => t.typeId).filter(Boolean))] as string[];
  const assigneeIds = [...new Set(rawTasks.map((t) => t.assigneeId).filter(Boolean))] as string[];

  const [stages, types, people] = await Promise.all([
    stageIds.length > 0 && catalog?.stagesByIds
      ? catalog.stagesByIds(stageIds)
      : Promise.resolve<Awaited<ReturnType<ProcessCatalogReader['stagesByIds']>>>([]),
    typeIds.length > 0 && catalog?.typeRefs
      ? catalog.typeRefs(typeIds)
      : Promise.resolve<Awaited<ReturnType<ProcessCatalogReader['typeRefs']>>>([]),
    assigneeIds.length > 0 && profiles?.findRefs
      ? profiles.findRefs(assigneeIds)
      : Promise.resolve<Awaited<ReturnType<UserProfileReader['findRefs']>>>([]),
  ]);

  const stageMap = new Map(stages.map((s) => [s.id, s]));
  const typeMap = new Map(types.map((t) => [t.id, t]));
  const peopleMap = new Map(people.map((p) => [p.id, p]));

  const hydrate = (t: RawRelatedTask): TaskRef => {
    const stageRow = t.stageId ? stageMap.get(t.stageId) : undefined;
    const typeRef = t.typeId ? typeMap.get(t.typeId) : undefined;
    const assignee = t.assigneeId ? (peopleMap.get(t.assigneeId) ?? null) : null;
    return {
      id: t.id,
      number: t.number,
      title: t.title,
      ...(typeRef ? { type: typeRef } : {}),
      ...(t.assigneeId !== undefined ? { assignee } : {}),
      ...(t.deadline !== undefined
        ? { dueDate: t.deadline ? t.deadline.toISOString() : null }
        : {}),
      ...(stageRow ? { stageName: stageRow.name, stage: stageDto(stageRow) } : {}),
    };
  };

  return [
    ...out.map((r) => ({
      id: r.id,
      kind: r.kind as TaskRelationKind,
      task: hydrate(r.toTask),
      direction: 'out' as const,
    })),
    ...inc.map((r) => ({
      id: r.id,
      kind: r.kind as TaskRelationKind,
      task: hydrate(r.fromTask),
      direction: 'in' as const,
    })),
  ];
}
