import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  customFieldIdOfKey,
  extractActorTokens,
  normalizeFilterTree,
  type AuthUser,
  type CustomFieldFilterPreviewBody,
  type CustomFieldFilterPreviewResponse,
  type FilterGroup,
} from '@nodus/contracts';

import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalCapability } from '../../../core/ports/filter-tree-eval.port.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../../correspondence/ports/letter-ref-reader.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  EMPLOYEE_FIELD_VALUES_READER,
  type EmployeeFieldValuesReader,
} from '../../directory/ports/employee-field-values.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import { DefinitionsRepository } from './definitions.repository.js';

/** Собирает все `cf.<uuid>` из дерева фильтра для проверки удалённых атрибутов. */
function collectCfFieldIds(tree: FilterGroup | null): string[] {
  if (!tree) return [];
  const ids: string[] = [];
  for (const item of tree.items) {
    const rules = item.kind === 'rule' ? [item] : item.items;
    for (const rule of rules) {
      const cfId = customFieldIdOfKey(rule.field);
      if (cfId) ids.push(cfId);
    }
  }
  return [...new Set(ids)];
}

/**
 * Сервис предпросмотра `settings.filterTree` в редакторе определения атрибута (#1749).
 * Считает число подходящих записей строго глазами текущего `actor` (I8 — без утечек
 * секретных записей), сообщает о динамических токенах актёра и об удалённых `cf.*`.
 */
@Injectable()
export class FilterPreviewService {
  constructor(
    private readonly definitions: DefinitionsRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Inject(LETTER_REF_READER) private readonly letters: LetterRefReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(NODE_REF_READER) private readonly nodes: NodeRefReader,
    @Optional()
    @Inject(forwardRef(() => EMPLOYEE_FIELD_VALUES_READER))
    private readonly employeeValues?: EmployeeFieldValuesReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => FILTER_ACTOR_RESOLVER))
    private readonly actorResolver?: FilterActorResolver,
  ) {}

  async preview(
    dto: CustomFieldFilterPreviewBody,
    actor: AuthUser,
  ): Promise<CustomFieldFilterPreviewResponse> {
    const tree = normalizeFilterTree(dto.filterTree ?? null);
    const rows = await this.definitions.list();
    const defsMap = new Map<string, ListCfDef>(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          type: row.type as ListCfDef['type'],
          settings: (row.settings ?? {}) as ListCfDef['settings'],
        },
      ]),
    );

    const warnings: string[] = [];
    for (const cfId of collectCfFieldIds(tree)) {
      if (!defsMap.has(cfId)) {
        warnings.push(`Атрибут cf.${cfId} был удалён и пропускается фильтром`);
      }
    }

    const tokens = extractActorTokens([tree]);
    const hasDynamicActor = tokens.length > 0;
    const resolvedActors =
      hasDynamicActor && this.actorResolver
        ? await this.actorResolver.resolveTokens(actor, tokens)
        : EMPTY_RESOLVED_ACTORS;

    const portMap: Record<
      CustomFieldFilterPreviewBody['type'],
      FilterTreeEvalCapability | undefined
    > = {
      project: this.projects,
      task: this.tasks,
      letter: this.letters,
      counterparty: this.counterparties,
      user: this.employeeValues,
      node: this.nodes,
      registry_row: this.registries,
    };

    const port = portMap[dto.type];
    const count = port?.countMatchingFilter
      ? await port.countMatchingFilter({
          actor,
          filterTree: tree,
          defs: defsMap,
          resolvedActors,
          now: new Date(),
          registryId: dto.registryId,
        })
      : 0;

    return { count, hasDynamicActor, warnings };
  }
}
