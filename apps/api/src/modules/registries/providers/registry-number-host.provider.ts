import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ui,
  type NumberContainerHit,
  type NumberContainerRef,
  type NumberHostKind,
} from '@nodus/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type {
  NumberActor,
  NumberHostProvider,
  NumberHostRecord,
} from '../../custom-fields/ports/number-host.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/**
 * Провайдер носителя счётчиков для строк реестров (#630/#636):
 * автоматически регистрируется в `NumberHostRegistry` через `DiscoveryService`
 * по маркеру `static readonly numberHostKinds = ['registry_row']`.
 * Соблюдает фичефлаг `registries` (I10) и права доступа к реестру.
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
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  private async isModuleEnabled(): Promise<boolean> {
    return this.flags ? this.flags.isEnabled('registries') : true;
  }

  async listHosts(
    tx: TransactionClient,
    actor: NumberActor,
    typeIds: readonly string[],
  ): Promise<NumberHostRecord[]> {
    if (typeIds.length === 0 || !(await this.isModuleEnabled())) return [];
    const [regs, foundRows, accessActor] = await Promise.all([
      this.registries.findAll({ includeArchived: true, ids: [...typeIds] }, tx),
      tx.registryRow.findMany({
        where: { registryId: { in: [...typeIds] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.access.resolveActor(actor, tx),
    ]);
    if (foundRows.length === 0) return [];

    const regAllowed = new Set(
      regs
        .filter((reg) => {
          const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
          return viewer.canView && (!reg.archivedAt || accessActor.canManage);
        })
        .map((reg) => reg.id),
    );
    const visByReg = new Map<
      string,
      {
        projects: Set<string>;
        tasks: Set<string>;
        letters: Set<string>;
        nodes: Set<string>;
      }
    >();
    const presentRegIds = [...new Set(foundRows.map((r) => r.registryId))];
    await Promise.all(
      presentRegIds.map(async (regId) => {
        const v = await this.access.resolveVisibilityFilter(actor, { registryId: regId });
        visByReg.set(regId, {
          projects: new Set(v.hiddenProjectIds),
          tasks: new Set(v.hiddenTaskIds),
          letters: new Set(v.hiddenLetterIds ?? []),
          nodes: new Set(v.hiddenNodeIds ?? []),
        });
      }),
    );

    const { projMap, nodeMap } = await this.loadProjectContexts(foundRows, tx);
    return foundRows.map((row) => {
      const vis = visByReg.get(row.registryId);
      const visible =
        regAllowed.has(row.registryId) &&
        (!row.projectId || !vis?.projects.has(row.projectId)) &&
        (!row.taskId || !vis?.tasks.has(row.taskId)) &&
        (!row.letterId || !vis?.letters.has(row.letterId)) &&
        (!row.nodeId || !vis?.nodes.has(row.nodeId));
      return this.toHostRecord(row, visible, projMap, nodeMap);
    });
  }

  async findHost(
    tx: TransactionClient,
    actor: NumberActor,
    kind: NumberHostKind,
    id: string,
  ): Promise<NumberHostRecord | null> {
    if (kind !== 'registry_row' || !(await this.isModuleEnabled())) return null;
    const row = await this.rows.findByRowId(id, tx);
    if (!row) return null;
    const reg = await this.registries.findById(row.registryId, tx);
    if (!reg) return null;
    const accessActor = await this.access.resolveActor(actor, tx);
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
    if (!viewer.canView || (reg.archivedAt && !accessActor.canManage)) return null;
    if (!(await this.access.isRowContextVisible(row, actor))) return null;
    const { projMap, nodeMap } = await this.loadProjectContexts([row], tx);
    return this.toHostRecord(row, true, projMap, nodeMap);
  }

  async lockAndCheckNumberEmpty(
    tx: TransactionClient,
    kind: NumberHostKind,
    id: string,
    fieldId: string,
  ): Promise<boolean> {
    if (kind !== 'registry_row' || !(await this.isModuleEnabled())) return false;
    await this.rows.lockManyForUpdate(tx, [id]);
    const row = await this.rows.findByRowId(id, tx);
    if (!row) return false;
    const existing = ((row.customFields ?? {}) as Record<string, unknown>)[fieldId];
    return typeof existing !== 'string' || existing.length === 0;
  }

  async writeNumber(
    tx: TransactionClient,
    kind: NumberHostKind,
    id: string,
    fieldId: string,
    display: string,
  ): Promise<void> {
    if (kind !== 'registry_row' || !(await this.isModuleEnabled())) return;
    await this.rows.lockManyForUpdate(tx, [id]);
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
    actor: NumberActor,
  ): Promise<NumberContainerRef | null> {
    if (hit.entity !== 'type' || !(await this.isModuleEnabled())) return null;
    const reg = await this.registries.findById(hit.id, tx);
    if (!reg) return null;
    const accessActor = await this.access.resolveActor(actor, tx);
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
    const visible = viewer.canView && (!reg.archivedAt || accessActor.canManage);
    return {
      entity: 'type',
      id: reg.id,
      name: visible ? reg.name : ui.registries.hiddenRegistryName,
      path: [],
      hidden: !visible,
      deleted: false,
    };
  }

  async countWithoutNumber(
    tx: TransactionClient,
    typeIds: readonly string[],
    fieldId: string,
  ): Promise<number> {
    if (typeIds.length === 0 || !(await this.isModuleEnabled())) return 0;
    const rows = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM registry_rows
      WHERE registry_id = ANY(${[...typeIds]}::uuid[])
        AND (NOT (custom_fields ? ${fieldId}) OR custom_fields ->> ${fieldId} = '')`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Загружает контекст проектов и цепочек папок для набора строк реестра. */
  private async loadProjectContexts(rows: readonly RegistryRowRecord[], tx: TransactionClient) {
    const projectIds = [
      ...new Set(rows.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
    ];
    const nodeIds = [...new Set(rows.map((r) => r.nodeId).filter((v): v is string => Boolean(v)))];
    const projContexts =
      projectIds.length > 0 ? await this.projects.numberContext(projectIds, nodeIds, tx) : null;
    return {
      projMap: new Map((projContexts?.projects ?? []).map((p) => [p.id, p])),
      nodeMap: new Map((projContexts?.nodes ?? []).map((n) => [n.id, n])),
    };
  }

  /** Собирает `NumberHostRecord` для одной строки реестра. */
  private toHostRecord(
    row: RegistryRowRecord,
    visible: boolean,
    projMap: Map<
      string,
      {
        id: string;
        portfolioId: string | null;
        typeId: string | null;
        values: Readonly<Record<string, unknown>>;
      }
    >,
    nodeMap: Map<
      string,
      {
        id: string;
        kindId: string;
        parentId: string | null;
        values: Readonly<Record<string, unknown>>;
      }
    >,
  ): NumberHostRecord {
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
      name: ui.registries.rowTitleFallback(row.id.slice(0, 8)),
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
  }
}
