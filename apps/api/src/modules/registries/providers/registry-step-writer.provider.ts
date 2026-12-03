import { randomUUID } from 'node:crypto';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  REGISTRY_EVENTS,
  type ConditionPredicate,
  type CustomFieldValue,
} from '@nodus/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../../custom-fields/ports/number-issue.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import type {
  RegistryStepWriter,
  StepRegistryRowContext,
  StepRegistryRowResult,
} from '../ports/registry-step-writer.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { buildRegistryRowNumberTarget, matchesFieldPredicate } from '../registry-row.helpers.js';
import { computeRegistryRowDisplayTitle } from '../registry-rows-hydrator.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/**
 * Реализация порта записи строк реестров из шагов процессов (#634/#636):
 * - выполняется от имени системы в транзакции нажатия кнопки/правила;
 * - ставит контекст (`projectId`, `nodeId`, `taskId`/`letterId`, `actorId`, `via`);
 * - выдаёт счётчик-номер при добавлении и эмитит события с `via` (защита от каскада).
 */
@Injectable()
export class RegistryStepWriterProvider implements RegistryStepWriter {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly eventBus: EventBus,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
    @Inject(forwardRef(() => NUMBER_ISSUE))
    private readonly numbering: NumberIssue,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  async addRowFromStep(
    tx: TransactionClient,
    params: {
      registryId: string;
      values: Record<string, CustomFieldValue>;
      context: StepRegistryRowContext;
    },
  ): Promise<StepRegistryRowResult> {
    const registry = await this.registries.findById(params.registryId, tx);
    if (!registry) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    if (registry.archivedAt) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }

    const defs = await this.cfRegistry.definitions(
      { target: { kind: 'registry_kind', id: registry.id } },
      tx,
    );
    const systemActor = { id: params.context.actorId, permissions: [] as string[] };
    const prepared = await this.cfRegistry.prepareCreate(
      {
        target: { kind: 'registry_kind', id: registry.id },
        input: params.values,
        authorId: params.context.actorId,
        actor: systemActor,
      },
      tx,
    );

    const target = await buildRegistryRowNumberTarget(
      this.projects,
      registry.id,
      params.context.projectId,
      params.context.nodeId,
      params.context.taskId,
      prepared,
      tx,
    );
    const plan = await this.numbering.planOnCreate(tx, target, {
      source: 'create',
      values: prepared,
      confirmEmpty: true,
      actorId: params.context.actorId,
    });
    if (!plan.ok) throw numberingFailureException(plan.failure);

    const rowId = randomUUID();
    const issued = await plan.issue(tx, rowId);
    const finalFields = { ...prepared, ...issued };

    const created = await this.rows.create(
      {
        id: rowId,
        registryId: registry.id,
        projectId: params.context.projectId,
        nodeId: params.context.nodeId,
        taskId: params.context.taskId,
        letterId: params.context.letterId,
        customFields: finalFields as Prisma.InputJsonValue,
        createdBy: params.context.actorId,
      },
      tx,
    );

    await this.eventBus.emit(
      tx,
      REGISTRY_EVENTS.ROW_CREATED,
      {
        registryId: registry.id,
        rowId: created.id,
        projectId: created.projectId,
        nodeId: created.nodeId,
        taskId: created.taskId,
        letterId: created.letterId,
        via: params.context.via,
      },
      {
        actorId: params.context.actorId,
        aggregateType: 'registry_row',
        aggregateId: created.id,
      },
    );

    return {
      id: created.id,
      title: computeRegistryRowDisplayTitle(registry, finalFields, defs, created.id),
    };
  }

  async updateMatchingRowsFromStep(
    tx: TransactionClient,
    params: {
      registryId: string;
      scope: 'self' | 'folder' | 'project';
      where: readonly ConditionPredicate[];
      match: 'latest' | 'all';
      values: Record<string, CustomFieldValue | null>;
      context: StepRegistryRowContext;
    },
  ): Promise<StepRegistryRowResult[]> {
    const registry = await this.registries.findById(params.registryId, tx);
    if (!registry) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    if (registry.archivedAt) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }
    if (registry.appendOnly) {
      throw new DomainException(
        ErrorCode.REGISTRY_APPEND_ONLY,
        'Cannot update row in append-only registry',
        undefined,
        409,
      );
    }

    const scopeQuery: Parameters<RegistryRowsRepository['findActiveInScope']>[0] = {
      registryId: registry.id,
      limit: 100,
      orderDir: 'desc',
    };
    if (params.scope === 'self') {
      if (params.context.taskId) scopeQuery.taskId = params.context.taskId;
      else if (params.context.letterId) scopeQuery.letterId = params.context.letterId;
      else if (params.context.nodeId) scopeQuery.nodeId = params.context.nodeId;
      else return [];
    } else if (params.scope === 'folder') {
      if (!params.context.nodeId) return [];
      scopeQuery.nodeId = params.context.nodeId;
    } else if (params.scope === 'project') {
      if (!params.context.projectId) return [];
      scopeQuery.projectId = params.context.projectId;
    }

    const candidates = await this.rows.findActiveInScope(scopeQuery, tx);
    const matching: RegistryRowRecord[] = candidates.filter((row) => {
      const cf = (row.customFields ?? {}) as Record<string, unknown>;
      return params.where.every((predicate) => matchesFieldPredicate(cf, predicate));
    });
    const targets = params.match === 'latest' ? matching.slice(0, 1) : matching;
    if (targets.length === 0) return [];

    const defs = await this.cfRegistry.definitions(
      { target: { kind: 'registry_kind', id: registry.id } },
      tx,
    );
    const systemActor = { id: params.context.actorId, permissions: [] as string[] };
    const results: StepRegistryRowResult[] = [];

    for (const row of targets) {
      const { next, changes } = await this.cfRegistry.prepareUpdate(
        {
          target: { kind: 'registry_kind', id: registry.id },
          current: (row.customFields ?? {}) as Record<string, CustomFieldValue>,
          patch: params.values,
          actor: systemActor,
          trusted: true,
        },
        tx,
      );
      await this.rows.updateCustomFields(row.id, next as Prisma.InputJsonValue, tx);
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.ROW_UPDATED,
        {
          registryId: registry.id,
          rowId: row.id,
          projectId: row.projectId,
          nodeId: row.nodeId,
          taskId: row.taskId,
          letterId: row.letterId,
          fields: changes.map((c) => `cf.${c.fieldId}`),
          via: params.context.via,
        },
        {
          actorId: params.context.actorId,
          aggregateType: 'registry_row',
          aggregateId: row.id,
        },
      );
      results.push({
        id: row.id,
        title: computeRegistryRowDisplayTitle(registry, next, defs, row.id),
      });
    }
    return results;
  }
}
