import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  checkFolderTree,
  projectFolderTreeSchema,
  projectSchemeDocumentSchema,
  projectTypeFormSchema,
  projectTypeRolesSchema,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import type {
  CatalogProjectTypeSeed,
  ProjectTypeCatalogSeeder,
} from './project-type-catalog-seeder.port.js';

/**
 * Провайдер «засева один раз» типа проекта (ADR-0021, #638):
 * обновляет тип проекта по `code` только при `customizedAt === null && catalogRevision < revision`,
 * валидирует дерево папок и схему контрактами и привязывает системные атрибуты.
 */
@Injectable()
export class ProjectTypeCatalogSeederProvider implements ProjectTypeCatalogSeeder {
  constructor(
    private readonly projectTypes: ProjectTypesRepository,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {}

  liveProjectTypeIds(tx: TransactionClient): Promise<string[]> {
    return this.projectTypes.liveProjectTypeIds(tx);
  }

  async seedCatalogProjectType(
    tx: TransactionClient,
    seed: CatalogProjectTypeSeed,
  ): Promise<boolean> {
    const existing = await this.projectTypes.findCatalogSeedStateByCode(tx, seed.code);
    if (!existing || existing.customizedAt !== null || existing.catalogRevision >= seed.revision) {
      return false;
    }

    // Привязываем системные атрибуты типа проекта (роли, флаги и реквизиты), если они есть в БД.
    if (seed.fieldIds?.length && this.customFields?.ensureBindings) {
      const defs = await this.customFields.definitions({}, tx);
      const known = new Set(defs.map((d) => d.id));
      const ready = seed.fieldIds.filter((id) => known.has(id));
      if (ready.length > 0) {
        await this.customFields.ensureBindings(
          { kind: 'project_type', id: existing.id },
          ready,
          tx,
        );
      }
    }

    const folderTree =
      seed.folderTree === undefined
        ? undefined
        : seed.folderTree === null
          ? null
          : projectFolderTreeSchema.parse(seed.folderTree);
    if (folderTree) {
      const treeProblems = checkFolderTree(folderTree);
      if (treeProblems.length > 0) {
        throw new Error(
          `Системный каталог типа проекта «${seed.code}»: невалидное дерево папок (${treeProblems.map((p) => p.code).join(', ')})`,
        );
      }
    }

    const roles = seed.roles !== undefined ? projectTypeRolesSchema.parse(seed.roles) : undefined;
    const form = seed.form !== undefined ? projectTypeFormSchema.parse(seed.form) : undefined;
    const scheme =
      seed.scheme !== undefined ? projectSchemeDocumentSchema.parse(seed.scheme) : undefined;
    if (scheme && folderTree) {
      const treeIds = new Set(folderTree.map((n) => n.id));
      for (const area of scheme.areas) {
        if (!treeIds.has(area.treeNodeId)) {
          throw new Error(
            `Системный каталог типа проекта «${seed.code}»: область «${area.id}» ссылается на отсутствующий узел дерева`,
          );
        }
      }
    }

    await this.projectTypes.applyCatalogRevision(tx, existing.id, {
      catalogRevision: seed.revision,
      ...(form !== undefined ? { form } : {}),
      ...(seed.kindIds !== undefined
        ? { kindIds: seed.kindIds === null ? null : [...seed.kindIds] }
        : {}),
      ...(folderTree !== undefined ? { folderTree } : {}),
      ...(roles !== undefined ? { roles } : {}),
      ...(scheme !== undefined ? { scheme } : {}),
      ...(seed.defaultTabs !== undefined ? { defaultTabs: [...seed.defaultTabs] } : {}),
    });
    return true;
  }
}
