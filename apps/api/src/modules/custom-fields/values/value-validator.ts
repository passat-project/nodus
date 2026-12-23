import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import type { CustomFieldDefinition, CustomFieldValue, CustomFieldValues } from '@nodus/contracts';
import { customFieldValueSchemaOf, CUSTOM_FIELD_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  EMPLOYEE_FIELD_VALUES_READER,
  type EmployeeFieldValuesReader,
} from '../../directory/ports/employee-field-values.port.js';
import {
  PROJECT_READER,
  type ProjectActor,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import {
  TASK_REF_READER,
  type TaskRefReader,
  type TaskRefViewer,
} from '../../tasks/ports/task-ref-reader.port.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
  type LetterRefViewer,
} from '../../correspondence/ports/letter-ref-reader.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import { checkRegistryBatches, evaluateFieldFilters } from './filter-tree-check.js';
import { checkOne, collectReferenceBatches } from './reference-check.js';

/** Что валидатору нужно знать об определении (DTO или строка репозитория). */
export type DefinitionFacts = Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>;

/** Причина отказа значения (Р2): код читает интерфейс, текст — i18n веба. */
export type CustomFieldIssueReason =
  'unknown' | 'invalid' | 'not_found' | 'inactive' | 'not_in_type' | 'filter_mismatch';

export interface CustomFieldIssue {
  fieldId: string;
  reason: CustomFieldIssueReason;
  message: string;
}

/** Справочник валют — системный код (Р10). */
const CURRENCY_CODE = 'currency';

/** Опции валидации значений атрибутов (#636, #1748, #1749). */
export interface ValidateValuesOptions {
  trusted?: boolean;
  trustedFieldIds?: ReadonlySet<string>;
  /** Уже сохранённые ID по каждому `fieldId` — не отсеиваются архивом и `filterTree`. */
  preservedIdsByField?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Полный список определений для разрешения `cf.*` внутри `settings.filterTree`. */
  allDefinitions?: ReadonlyArray<DefinitionFacts>;
}

/**
 * Проверка значений атрибутов (#431, #631, #1748 множественность 9 типов,
 * #1749 универсальный `settings.filterTree`) — единственная точка серверной валидации.
 * Права доступа всегда проверяются первыми (без оракула секретности), а `filterTree`
 * применяется только к вновь добавляемым значениям.
 */
@Injectable()
export class CustomFieldValueValidator {
  constructor(
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Inject(LETTER_REF_READER) private readonly letters: LetterRefReader,
    @Inject(NODE_REF_READER) private readonly nodes: NodeRefReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => EMPLOYEE_FIELD_VALUES_READER))
    private readonly employeeValues?: EmployeeFieldValuesReader,
    @Optional()
    @Inject(forwardRef(() => FILTER_ACTOR_RESOLVER))
    private readonly actorResolver?: FilterActorResolver,
  ) {}

  async validate(
    definitions: ReadonlyArray<DefinitionFacts>,
    values: CustomFieldValues,
    tx?: TransactionClient,
    actor?: ProjectActor,
    opts?: ValidateValuesOptions,
  ): Promise<CustomFieldIssue[]> {
    const entries = Object.entries(values);
    if (entries.length === 0) return [];
    if (entries.length > CUSTOM_FIELD_LIMITS.changes) {
      return [{ fieldId: '', reason: 'invalid', message: 'more than 50 fields' }];
    }

    const byId = new Map(definitions.map((definition) => [definition.id, definition]));
    const issues: CustomFieldIssue[] = [];
    const accepted: Array<{ definition: DefinitionFacts; value: CustomFieldValue }> = [];

    for (const [fieldId, value] of entries) {
      const definition = byId.get(fieldId);
      if (!definition) {
        issues.push({ fieldId, reason: 'unknown', message: 'Unknown custom field' });
        continue;
      }
      if (!customFieldValueSchemaOf(definition).safeParse(value).success) {
        issues.push({ fieldId, reason: 'invalid', message: 'Value does not match field type' });
        continue;
      }
      accepted.push({ definition, value });
    }

    issues.push(
      ...(await this.checkReferences(
        accepted,
        opts?.allDefinitions ?? definitions,
        tx,
        actor,
        opts,
      )),
    );
    return issues;
  }

  /** Ссылочная часть: одна пачка на вид ссылки, затем `filterTree` только для новых ID. */
  private async checkReferences(
    accepted: ReadonlyArray<{ definition: DefinitionFacts; value: CustomFieldValue }>,
    allDefinitions: ReadonlyArray<DefinitionFacts>,
    tx?: TransactionClient,
    actor?: ProjectActor,
    opts?: ValidateValuesOptions,
  ): Promise<CustomFieldIssue[]> {
    const trusted = opts?.trusted === true;
    const trustedFieldIds = opts?.trustedFieldIds;
    const preservedIdsByField = opts?.preservedIdsByField;
    const isFieldTrusted = (fieldId: string): boolean =>
      trusted || Boolean(trustedFieldIds?.has(fieldId));
    const recordKinds = ['task', 'letter', 'node', 'project', 'registry_row'] as const;
    const recordIssues: CustomFieldIssue[] = [];
    const checkable = accepted.filter(({ definition, value }) => {
      if (!(recordKinds as readonly string[]).includes(definition.type)) return true;
      if (actor || isFieldTrusted(definition.id)) return true;
      // Если все переданные ID уже сохранены в записи — актёр для них не требуется.
      const preserved = preservedIdsByField?.get(definition.id);
      const ids = Array.isArray(value) ? value : [String(value)];
      if (preserved && ids.every((id) => preserved.has(id))) return true;
      recordIssues.push({
        fieldId: definition.id,
        reason: 'not_found',
        message: 'Record not found or not visible',
      });
      return false;
    });
    if (checkable.length === 0) return recordIssues;

    const { sets, registryChecks, scalarIds } = collectReferenceBatches(
      checkable,
      isFieldTrusted,
      preservedIdsByField,
    );

    if (Object.values(sets).every((s) => s.size === 0) && registryChecks.length === 0) {
      return recordIssues;
    }

    const idsOf = async <T extends { id: string; deleted: boolean }>(p: Promise<T[]>) =>
      new Set((await p).filter((r) => !r.deleted).map((r) => r.id));
    const empty = Promise.resolve(new Set<string>());

    const [
      userRefs,
      activeUserIds,
      departments,
      items,
      currencies,
      counterparties,
      visibleProjects,
      trustedProjects,
      visibleTasks,
      trustedTasks,
      visibleLetters,
      trustedLetters,
      visibleNodes,
      trustedNodes,
      visibleRegistryRows,
    ] = await Promise.all([
      this.users.findRefs([...sets.user], tx),
      this.users.filterActiveUserIds([...sets.user], tx),
      this.org.departmentRefs([...sets.dept], tx),
      this.dictionaries.itemRefs([...sets.item], tx),
      this.dictionaries.itemRefs([...sets.curr], tx),
      this.counterparties.activeRefs([...sets.cp]),
      sets.proj.size > 0 ? this.visibleProjectIds(actor) : empty,
      sets.tProj.size > 0 ? this.trustedProjectIds([...sets.tProj], tx) : empty,
      sets.task.size > 0 && actor ? this.tasks.visibleForMany([...sets.task], actor) : empty,
      sets.tTask.size > 0 ? idsOf(this.tasks.refs([...sets.tTask], tx)) : empty,
      sets.letter.size > 0 && actor ? this.letters.visibleForMany([...sets.letter], actor) : empty,
      sets.tLetter.size > 0 ? idsOf(this.letters.refs([...sets.tLetter], tx)) : empty,
      sets.node.size > 0 && actor
        ? this.nodes.visibleForMany([...sets.node], actor, { fresh: true })
        : empty,
      sets.tNode.size > 0 ? idsOf(this.nodes.refs([...sets.tNode], tx)) : empty,
      checkRegistryBatches(this.registries, registryChecks, isFieldTrusted, actor, tx),
    ]);

    const currencyDictionaries = await this.dictionaries.dictionaryRefs(
      [...new Set(currencies.map((row) => row.dictionaryId))],
      tx,
    );
    const currencyDictionaryIds = new Set(
      currencyDictionaries.filter((row) => row.code === CURRENCY_CODE).map((row) => row.id),
    );

    const filterMatchedByField = await evaluateFieldFilters({
      checkable,
      allDefinitions,
      isFieldTrusted,
      scalarIds,
      preservedIdsByField,
      actor,
      actorResolver: this.actorResolver,
      ports: {
        project: this.projects,
        task: this.tasks,
        letter: this.letters,
        counterparty: this.counterparties,
        user: this.employeeValues,
        node: this.nodes,
        registry_row: this.registries,
      },
      tx,
    });

    const facts = {
      scalarIds,
      knownUsers: new Set(userRefs.map((ref) => ref.id)),
      activeUsers: new Set(activeUserIds),
      departmentById: new Map(departments.map((row) => [row.id, row])),
      itemById: new Map(items.map((row) => [row.id, row])),
      currencyById: new Map(
        currencies
          .filter((row) => currencyDictionaryIds.has(row.dictionaryId))
          .map((row) => [row.id, row]),
      ),
      activeCounterparties: new Set(counterparties.map((ref) => ref.id)),
      visibleProjects,
      trustedProjects,
      visibleTasks,
      trustedTasks,
      visibleLetters,
      trustedLetters,
      visibleNodes,
      trustedNodes,
      trustedAll: trusted,
      trustedFieldIds,
      visibleRegistryRows,
      preservedIdsByField,
      filterMatchedByField,
    };

    const issues: CustomFieldIssue[] = [];
    for (const { definition, value } of checkable) {
      const issue = checkOne({ definition, value, ...facts });
      if (issue) issues.push({ fieldId: definition.id, ...issue });
    }
    return [...recordIssues, ...issues];
  }

  private async visibleProjectIds(actor: ProjectActor | undefined): Promise<ReadonlySet<string>> {
    if (!actor) return new Set();
    const scope = await this.projects.freshViewScopeFor(actor);
    return new Set(scope.visibleProjectIds);
  }

  /** Существующие проекты для доверенной записи (шаги маршрута, формулы). */
  private async trustedProjectIds(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>> {
    if (ids.length === 0) return new Set();
    if (typeof this.projects.projectTypesByIds === 'function') {
      return new Set((await this.projects.projectTypesByIds(ids, tx)).keys());
    }
    if (typeof this.projects.numberContext !== 'function') return new Set();
    const ctx = await this.projects.numberContext(ids, [], tx);
    return new Set(ctx.projects.map((p) => p.id));
  }
}

/** Зритель ссылки для порта (те же поля, что ProjectActor). */
export type { TaskRefViewer, LetterRefViewer };
