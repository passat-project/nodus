import { Prisma } from '../../../generated/prisma/client.js';
import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import type { ProjectNodesRepository } from '../project-nodes.repository.js';

/** Хосты-потребители (проект/папка): их ячейки пишет их модуль (I3). */
export interface ProjectFormulaHostDeps {
  formulas: ProjectFormulaRecalcService;
  nodes: ProjectNodesRepository;
}

/** Регистрирует хост с максимальной глубиной пересчёта в карте. */
export function addHostDepth(map: Map<string, number>, hostId: string, depth: number): void {
  const prev = map.get(hostId);
  if (prev === undefined || depth > prev) map.set(hostId, depth);
}

/** Добавляет набор ссылок ячеек в карты глубин проектов и папок. */
export function addCellRefs(
  projectDepths: Map<string, number>,
  nodeDepths: Map<string, number>,
  refs: readonly { hostKind: string; hostId: string }[],
  depth: number,
): void {
  for (const cell of refs) {
    if (cell.hostKind === 'project') addHostDepth(projectDepths, cell.hostId, depth);
    else if (cell.hostKind === 'node') addHostDepth(nodeDepths, cell.hostId, depth);
  }
}

/**
 * Единый проход пересчёта проектов и папок в каноническом порядке блокировок:
 * сначала ВСЕ проекты по `id ASC`, затем ВСЕ папки по `(projectId ASC, nodeId ASC)`.
 */
export async function recalcProjectsThenNodes(
  deps: ProjectFormulaHostDeps,
  tx: TransactionClient,
  actorId: string | null,
  projectDepths: ReadonlyMap<string, number>,
  nodeDepths: ReadonlyMap<string, number>,
): Promise<void> {
  // Заранее резолвим проекты всех затронутых папок и блокируем ВСЕ проекты в порядке `id ASC`,
  // чтобы последующий `lockNode` / `lockStructure` не брал `projects[P1]` после `projects[P2]` (40P01).
  const nodeRows =
    nodeDepths.size > 0 ? await deps.nodes.listByIds([...new Set(nodeDepths.keys())], tx) : [];
  const allProjectIds = [
    ...new Set([...projectDepths.keys(), ...nodeRows.map((row) => row.projectId)]),
  ].sort();
  if (allProjectIds.length > 0 && typeof deps.formulas.lockProjects === 'function') {
    await deps.formulas.lockProjects(tx, allProjectIds);
  }
  const orderedProjects = [...projectDepths.keys()].sort();
  for (const projectId of orderedProjects) {
    await deps.formulas.recalcProjectCells(
      tx,
      actorId,
      projectId,
      [],
      projectDepths.get(projectId)!,
    );
  }
  if (nodeRows.length === 0) return;
  const byProject = new Map<string, string[]>();
  for (const row of nodeRows) {
    const list = byProject.get(row.projectId) ?? [];
    list.push(row.id);
    byProject.set(row.projectId, list);
  }
  const grouped = [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [projectId, nodeIds] of grouped) {
    const sorted = [...nodeIds].sort();
    const firstDepth = nodeDepths.get(sorted[0]!)!;
    const uniform = sorted.every((id) => nodeDepths.get(id) === firstDepth);
    if (uniform) {
      await deps.formulas.recalcNodes(tx, actorId, projectId, sorted, firstDepth);
    } else {
      for (const nodeId of sorted) {
        await deps.formulas.recalcNodes(tx, actorId, projectId, [nodeId], nodeDepths.get(nodeId)!);
      }
    }
  }
}

/** Пересчёт найденных по зависимостям хостов проекта и папок (единый порядок локов). */
export async function recalcProjectHostRefs(
  deps: ProjectFormulaHostDeps,
  tx: TransactionClient,
  actorId: string | null,
  refs: readonly { hostKind: string; hostId: string }[],
  depth: number,
): Promise<void> {
  if (refs.length === 0) return;
  const projectDepths = new Map<string, number>();
  const nodeDepths = new Map<string, number>();
  addCellRefs(projectDepths, nodeDepths, refs, depth);
  await recalcProjectsThenNodes(deps, tx, actorId, projectDepths, nodeDepths);
}

/** Размер транзакционной пачки материализации проектов/папок (≤20, укладывается << 10с). */
export const PROJECT_FORMULA_HOST_BATCH = 20;

/** Рематериализует формулы привязок для всех проектов указанных типов (keyset `id ASC`). */
export async function materializeProjectsByTypes(
  txRunner: TransactionRunner,
  formulas: ProjectFormulaRecalcService,
  typeIds: readonly string[],
  actorId: string | null,
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const batch = await txRunner.read((tx) =>
      tx.project.findMany({
        where: {
          typeId: { in: [...typeIds] },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: { id: true, typeId: true },
        orderBy: { id: 'asc' },
        take: PROJECT_FORMULA_HOST_BATCH,
      }),
    );
    if (batch.length === 0) break;
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, 'project', row.id, row.id, row.typeId);
      }
    });
    if (batch.length < PROJECT_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/** Рематериализует формулы привязок для всех папок указанных видов в порядке `(projectId, id)`. */
export async function materializeNodesByKinds(
  txRunner: TransactionRunner,
  formulas: ProjectFormulaRecalcService,
  kindIds: readonly string[],
  actorId: string | null,
): Promise<void> {
  if (kindIds.length === 0 || typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const batch = await txRunner.read((tx) =>
      tx.projectNode.findMany({
        where: {
          kindId: { in: [...kindIds] },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: { id: true, projectId: true, kindId: true },
        orderBy: { id: 'asc' },
        take: PROJECT_FORMULA_HOST_BATCH,
      }),
    );
    if (batch.length === 0) break;
    // Детерминированный порядок блокировок `structure(projectId) → node(id)`.
    const sorted = [...batch].sort((a, b) => {
      const cmpProj = a.projectId.localeCompare(b.projectId);
      return cmpProj !== 0 ? cmpProj : a.id.localeCompare(b.id);
    });
    await txRunner.run(async (tx) => {
      for (const row of sorted) {
        await formulas.materializeBindings(tx, actorId, 'node', row.projectId, row.id, row.kindId);
      }
    });
    if (batch.length < PROJECT_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/** Рематериализует проекты и папки с `default_formula`, ссылающиеся в `custom_fields` на `refId` (задачу или проект). */
export async function materializeProjectHostsByRef(
  txRunner: TransactionRunner,
  formulas: ProjectFormulaRecalcService,
  projectTypeIds: readonly string[],
  nodeKindIds: readonly string[],
  refId: string,
  actorId: string | null,
  includeNodesInProject = false,
): Promise<void> {
  if (typeof txRunner.read !== 'function') return;
  if (projectTypeIds.length > 0) {
    let afterId: string | undefined;
    while (true) {
      const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
      const batch = await txRunner.read(
        (tx) =>
          tx.$queryRaw<{ id: string; typeId: string }[]>`
          SELECT id::text AS id, type_id::text AS "typeId" FROM projects
          WHERE type_id = ANY(${[...projectTypeIds]}::uuid[]) ${afterSql}
            AND EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${refId})
          ORDER BY id ASC LIMIT ${PROJECT_FORMULA_HOST_BATCH}`,
      );
      if (batch.length === 0) break;
      await txRunner.run(async (tx) => {
        for (const row of batch) {
          await formulas.materializeBindings(tx, actorId, 'project', row.id, row.id, row.typeId);
        }
      });
      if (batch.length < PROJECT_FORMULA_HOST_BATCH) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
  if (nodeKindIds.length > 0) {
    let afterId: string | undefined;
    while (true) {
      const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
      const matchSql = includeNodesInProject
        ? Prisma.sql`(project_id = ${refId}::uuid OR EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${refId}))`
        : Prisma.sql`EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${refId})`;
      const batch = await txRunner.read(
        (tx) =>
          tx.$queryRaw<{ id: string; projectId: string; kindId: string }[]>`
          SELECT id::text AS id, project_id::text AS "projectId", kind_id::text AS "kindId"
          FROM project_nodes
          WHERE kind_id = ANY(${[...nodeKindIds]}::uuid[]) ${afterSql} AND ${matchSql}
          ORDER BY id ASC LIMIT ${PROJECT_FORMULA_HOST_BATCH}`,
      );
      if (batch.length === 0) break;
      const sorted = [...batch].sort((a, b) => {
        const cmpProj = a.projectId.localeCompare(b.projectId);
        return cmpProj !== 0 ? cmpProj : a.id.localeCompare(b.id);
      });
      await txRunner.run(async (tx) => {
        for (const row of sorted) {
          await formulas.materializeBindings(
            tx,
            actorId,
            'node',
            row.projectId,
            row.id,
            row.kindId,
          );
        }
      });
      if (batch.length < PROJECT_FORMULA_HOST_BATCH) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
}

/**
 * Пересчитывает собственные `formula_cells` всех папок проекта (keyset `id ASC`):
 * при переводе проекта в секретный папки теряют фоновый доступ к ВПР по строкам
 * этого проекта и обязаны очистить материализованные значения.
 */
export async function recalcNodeFormulaCellsInProject(
  txRunner: TransactionRunner,
  formulas: ProjectFormulaRecalcService,
  projectId: string,
  actorId: string | null,
): Promise<void> {
  if (typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND pn.id > ${afterId}::uuid` : Prisma.empty;
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`
        SELECT pn.id::text AS id FROM project_nodes pn
        WHERE pn.project_id = ${projectId}::uuid ${afterSql}
          AND EXISTS (
            SELECT 1 FROM formula_cells fc
            WHERE fc.host_kind = 'node' AND fc.host_id = pn.id
          )
        ORDER BY pn.id ASC LIMIT ${PROJECT_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    await txRunner.run((tx) =>
      formulas.recalcNodes(
        tx,
        actorId,
        projectId,
        batch.map((r) => r.id),
        1,
      ),
    );
    if (batch.length < PROJECT_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}
