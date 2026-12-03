import { Inject, Injectable } from '@nestjs/common';
import type { NumberContainerHit, NumberContainerRef, NumberHostKind } from '@nodus/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  NumberActor,
  NumberHostProvider,
  NumberHostRecord,
} from '../../custom-fields/ports/number-host.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository } from '../registry-rows.repository.js';

/**
 * Провайдер носителя счётчиков для строк реестров (#630/#636):
 * автоматически регистрируется в `NumberHostRegistry` через `DiscoveryService`
 * по маркеру `static readonly numberHostKinds = ['registry_row']`.
 */
@Injectable()
export class RegistryNumberHostProvider implements NumberHostProvider {
  static readonly numberHostKinds: readonly NumberHostKind[] = ['registry_row'];
  readonly numberHostKinds = RegistryNumberHostProvider.numberHostKinds;

  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  async listHosts(
    tx: TransactionClient,
    actor: NumberActor,
    typeIds: readonly string[],
  ): Promise<NumberHostRecord[]> {
    if (typeIds.length === 0) return [];
    const foundRows = await tx.registryRow.findMany({
      where: { registryId: { in: [...typeIds] }, voidedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (foundRows.length === 0) return [];
    const visibility = await this.access.resolveVisibilityFilter(actor);
    const hiddenProjects = new Set(visibility.hiddenProjectIds);
    const hiddenTasks = new Set(visibility.hiddenTaskIds);
    const projectIds = [
      ...new Set(foundRows.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
    ];
    const nodeIds = [
      ...new Set(foundRows.map((r) => r.nodeId).filter((v): v is string => Boolean(v))),
    ];
    const projContexts =
      projectIds.length > 0 ? await this.projects.numberContext(projectIds, nodeIds, tx) : null;
    const projMap = new Map((projContexts?.projects ?? []).map((p) => [p.id, p]));
    const nodeMap = new Map((projContexts?.nodes ?? []).map((n) => [n.id, n]));

    return foundRows.map((row) => {
      const visible =
        (!row.projectId || !hiddenProjects.has(row.projectId)) &&
        (!row.taskId || !hiddenTasks.has(row.taskId));
      const proj = row.projectId ? projMap.get(row.projectId) : undefined;
      const folders: { id: string; kindId: string }[] = [];
      const folderSources: { kindId: string; values: Readonly<Record<string, unknown>> }[] = [];
      let cur = row.nodeId;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const node = nodeMap.get(cur);
        if (!node) break;
        folders.push({ id: node.id, kindId: node.kindId });
        folderSources.push({ kindId: node.kindId, values: node.values });
        cur = node.parentId;
      }
      return {
        kind: 'registry_row',
        id: row.id,
        name: `Строка ${row.id.slice(0, 8)}`,
        typeId: row.registryId,
        order: row.createdAt.getTime(),
        visible,
        target: {
          host: 'registry_row',
          typeId: row.registryId,
          folders,
          projectId: row.projectId,
          portfolioId: proj?.portfolioId ?? null,
          projectTypeId: proj?.typeId ?? null,
          parentTaskId: row.taskId,
          sources: {
            self: (row.customFields ?? {}) as Record<string, unknown>,
            project: proj?.values ?? null,
            folders: folderSources,
          },
        },
      };
    });
  }

  async findHost(
    tx: TransactionClient,
    actor: NumberActor,
    kind: NumberHostKind,
    id: string,
  ): Promise<NumberHostRecord | null> {
    if (kind !== 'registry_row') return null;
    const row = await this.rows.findByRowId(id, tx);
    if (!row) return null;
    const visible = await this.access.isRowContextVisible(row, actor);
    if (!visible) return null;
    const [host] = await this.listHosts(tx, actor, [row.registryId]);
    return host && host.id === id ? host : null;
  }

  async writeNumber(
    tx: TransactionClient,
    kind: NumberHostKind,
    id: string,
    fieldId: string,
    display: string,
  ): Promise<void> {
    if (kind !== 'registry_row') return;
    const row = await this.rows.findByRowId(id, tx);
    if (!row) return;
    const next = {
      ...((row.customFields ?? {}) as Record<string, unknown>),
      [fieldId]: display,
    };
    await this.rows.updateCustomFields(id, next as Prisma.InputJsonValue, tx);
  }

  async resolveRef(
    tx: TransactionClient,
    hit: NumberContainerHit,
  ): Promise<NumberContainerRef | null> {
    if (hit.entity !== 'type') return null;
    const reg = await this.registries.findById(hit.id, tx);
    if (!reg) return null;
    return { entity: 'type', id: reg.id, name: reg.name, path: [], hidden: false, deleted: false };
  }

  async countWithoutNumber(
    tx: TransactionClient,
    typeIds: readonly string[],
    fieldId: string,
  ): Promise<number> {
    if (typeIds.length === 0) return 0;
    const rows = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM registry_rows
      WHERE registry_id = ANY(${[...typeIds]}::uuid[])
        AND voided_at IS NULL
        AND NOT (custom_fields ? ${fieldId})`;
    return Number(rows[0]?.count ?? 0);
  }
}
