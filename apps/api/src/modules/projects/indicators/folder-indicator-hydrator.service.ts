import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthUser, FolderIndicatorValues, NodeKind } from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { parseStoredIndicatorValues } from './folder-indicator-recalc.service.js';

/**
 * Гидратация и фильтрация видимости показателей папки на чтении (#865, ADR-0042):
 * 1. Подтягивает свежие имена и цвета стадий батчем из `PROCESS_CATALOG_READER`
 *    (переименование статуса маршрута видно сразу, без пересчёта кэша).
 * 2. Подтягивает имена исполнителей батчем из `USER_PROFILE_READER`.
 * 3. Проверяет права просмотра реестра (`REGISTRY_READER.canViewRegistry`):
 *    если у пользователя нет доступа к реестру — показатель маскируется в `null`
 *    и не попадает в SQL-контекст фильтра/сортировки («видимость одна»).
 */
@Injectable()
export class FolderIndicatorHydratorService {
  constructor(
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
  ) {}

  /** Множество id показателей, скрытых для пользователя из-за прав на реестр. */
  async hiddenIndicatorIds(user: AuthUser, kinds: readonly NodeKind[]): Promise<Set<string>> {
    const registryIds = new Set<string>();
    for (const kind of kinds) {
      for (const ind of kind.indicators ?? []) {
        if (ind.source.kind === 'registry_rows') registryIds.add(ind.source.registryId);
      }
    }
    if (registryIds.size === 0 || !this.registries?.canViewRegistry) return new Set();

    const allowed = new Map<string, boolean>();
    await Promise.all(
      [...registryIds].map(async (registryId) => {
        const ok = await this.registries!.canViewRegistry(registryId, user);
        allowed.set(registryId, ok);
      }),
    );

    const hidden = new Set<string>();
    for (const kind of kinds) {
      for (const ind of kind.indicators ?? []) {
        if (ind.source.kind === 'registry_rows' && allowed.get(ind.source.registryId) === false) {
          hidden.add(ind.id);
        }
      }
    }
    return hidden;
  }

  /** Батчевая гидратация `indicatorValues` для списка папок (structure / folders list). */
  async hydrateMany(
    user: AuthUser,
    nodes: readonly { id: string; kindId: string; indicatorValues: unknown }[],
    kinds: readonly NodeKind[],
  ): Promise<Map<string, FolderIndicatorValues>> {
    const hidden = await this.hiddenIndicatorIds(user, kinds);
    const kindById = new Map(kinds.map((k) => [k.id, k]));

    const parsedByNode = new Map<string, FolderIndicatorValues>();
    const stageIds = new Set<string>();
    const assigneeIds = new Set<string>();

    for (const node of nodes) {
      const kind = kindById.get(node.kindId);
      const allowedIds = new Set((kind?.indicators ?? []).map((i) => i.id));
      const stored = parseStoredIndicatorValues(node.indicatorValues);
      const filtered: FolderIndicatorValues = {};

      for (const [indId, value] of Object.entries(stored)) {
        if (!allowedIds.has(indId) || hidden.has(indId)) continue;
        filtered[indId] = value;
        if (value?.kind === 'pointer_task') {
          stageIds.add(value.stageId);
          if (value.assigneeId) assigneeIds.add(value.assigneeId);
        }
      }
      parsedByNode.set(node.id, filtered);
    }

    const [stages, users] = await Promise.all([
      stageIds.size > 0 ? this.catalog.stagesByIds([...stageIds]) : Promise.resolve([]),
      assigneeIds.size > 0 ? this.profiles.findRefs([...assigneeIds]) : Promise.resolve([]),
    ]);

    const stageById = new Map(stages.map((s) => [s.id, s]));
    const userById = new Map(users.map((u) => [u.id, u.displayName]));

    const result = new Map<string, FolderIndicatorValues>();
    for (const [nodeId, map] of parsedByNode) {
      const next: FolderIndicatorValues = {};
      for (const [indId, value] of Object.entries(map)) {
        if (value?.kind === 'pointer_task') {
          const freshStage = stageById.get(value.stageId);
          next[indId] = {
            ...value,
            stageName: freshStage?.name ?? value.stageName,
            stageColor: freshStage?.color ?? value.stageColor,
            assigneeName: value.assigneeId ? (userById.get(value.assigneeId) ?? null) : null,
          };
        } else {
          next[indId] = value;
        }
      }
      result.set(nodeId, next);
    }
    return result;
  }
}
