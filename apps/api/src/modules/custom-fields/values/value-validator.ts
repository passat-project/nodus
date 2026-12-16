import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import type { CustomFieldDefinition, CustomFieldValue, CustomFieldValues } from '@nodus/contracts';
import { customFieldValueSchemaOf, CUSTOM_FIELD_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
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
import { checkOne } from './reference-check.js';

/** Что валидатору нужно знать об определении (DTO или строка репозитория). */
export type DefinitionFacts = Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>;

/** Причина отказа значения (Р2): код читает интерфейс, текст — i18n веба.
 *  `not_in_type` — атрибут не привязан к месту сущности (#631, Р3). */
export type CustomFieldIssueReason =
  'unknown' | 'invalid' | 'not_found' | 'inactive' | 'not_in_type';

export interface CustomFieldIssue {
  fieldId: string;
  reason: CustomFieldIssueReason;
  message: string;
}

/** Справочник валют — системный код (Р10). */
const CURRENCY_CODE = 'currency';

/**
 * Проверка значений атрибутов (#431, Р1/Р2; #631 — без областей и ссылок
 * на записи) — единственная точка серверной валидации. Грамматика типа
 * живёт в контрактах (`customFieldValueSchemaOf`), здесь — ссылки: активный
 * сотрудник, действующее подразделение, активный вариант справочника,
 * валюта из `currency`, действующий контрагент, видимый проект, задача/
 * письмо/папка (Р5: только видимые актёру — скрытый = несуществующий,
 * без оракула секретности). Ссылки читаются портами пачками (I3): только
 * по изменившимся значениям.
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
  ) {}

  /**
   * Проверяет значения. Пустой список определений — быстрый выход без
   * обращений к портам. `actor` — обязательный источник видимости ссылок
   * (проекты/задачи/письма/папки); без актёра (умолчания, глобальные
   * значения) ссылки-записи не принимаются — это всегда ручной ввод.
   */
  async validate(
    definitions: ReadonlyArray<DefinitionFacts>,
    values: CustomFieldValues,
    tx?: TransactionClient,
    actor?: ProjectActor,
    opts?: { trusted?: boolean; trustedFieldIds?: ReadonlySet<string> },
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
        tx,
        actor,
        opts?.trusted === true,
        opts?.trustedFieldIds,
      )),
    );
    return issues;
  }

  /** Ссылочная часть: одна пачка на вид ссылки, затем сверка (с разделением trusted/actor, #636). */
  private async checkReferences(
    accepted: ReadonlyArray<{ definition: DefinitionFacts; value: CustomFieldValue }>,
    tx?: TransactionClient,
    actor?: ProjectActor,
    trusted = false,
    trustedFieldIds?: ReadonlySet<string>,
  ): Promise<CustomFieldIssue[]> {
    const isFieldTrusted = (fieldId: string): boolean =>
      trusted || Boolean(trustedFieldIds?.has(fieldId));
    const recordKinds = ['task', 'letter', 'node', 'project', 'registry_row'] as const;
    const recordIssues: CustomFieldIssue[] = [];
    const checkable = accepted.filter(({ definition }) => {
      if (!(recordKinds as readonly string[]).includes(definition.type)) return true;
      if (actor || isFieldTrusted(definition.id)) return true;
      recordIssues.push({
        fieldId: definition.id,
        reason: 'not_found',
        message: 'Record not found or not visible',
      });
      return false;
    });
    if (checkable.length === 0) return recordIssues;

    const sets = {
      user: new Set<string>(),
      dept: new Set<string>(),
      item: new Set<string>(),
      curr: new Set<string>(),
      cp: new Set<string>(),
      proj: new Set<string>(),
      tProj: new Set<string>(),
      typedProj: new Set<string>(),
      task: new Set<string>(),
      tTask: new Set<string>(),
      letter: new Set<string>(),
      tLetter: new Set<string>(),
      node: new Set<string>(),
      tNode: new Set<string>(),
    };
    const registryChecks: Array<{ fieldId: string; rowId: string; registryId: string }> = [];
    const scalarIds = (value: CustomFieldValue): string[] =>
      Array.isArray(value) ? value : [String(value)];

    for (const { definition, value } of checkable) {
      const fTrusted = isFieldTrusted(definition.id);
      switch (definition.type) {
        case 'user':
        case 'users':
          for (const id of scalarIds(value)) sets.user.add(id);
          break;
        case 'department':
          sets.dept.add(String(value));
          break;
        case 'enum':
        case 'multienum':
          for (const id of scalarIds(value)) sets.item.add(id);
          break;
        case 'money':
          sets.curr.add((value as { currencyId: string }).currencyId);
          break;
        case 'counterparty':
          sets.cp.add(String(value));
          break;
        case 'project': {
          const projectId = String(value);
          (fTrusted ? sets.tProj : sets.proj).add(projectId);
          if ((definition.settings.projectTypeIds?.length ?? 0) > 0) {
            sets.typedProj.add(projectId);
          }
          break;
        }
        case 'task':
          (fTrusted ? sets.tTask : sets.task).add(String(value));
          break;
        case 'letter':
          (fTrusted ? sets.tLetter : sets.letter).add(String(value));
          break;
        case 'node':
          (fTrusted ? sets.tNode : sets.node).add(String(value));
          break;
        case 'registry_row':
          if (definition.settings.registryId) {
            registryChecks.push({
              fieldId: definition.id,
              rowId: String(value),
              registryId: definition.settings.registryId,
            });
          }
          break;
        default:
          break;
      }
    }

    if (Object.values(sets).every((s) => s.size === 0) && registryChecks.length === 0) {
      return recordIssues;
    }

    const idsOf = async <T extends { id: string; deleted: boolean }>(p: Promise<T[]>) =>
      new Set((await p).filter((r) => !r.deleted).map((r) => r.id));
    const empty = Promise.resolve(new Set<string>());

    const projectCtxIds = new Set([...sets.tProj, ...sets.typedProj]);
    const [
      userRefs,
      activeUserIds,
      departments,
      items,
      currencies,
      counterparties,
      visibleProjects,
      projectTypeById,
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
      projectCtxIds.size > 0
        ? this.projectTypesMap([...projectCtxIds], tx)
        : Promise.resolve(new Map<string, string>()),
      sets.task.size > 0 && actor ? this.tasks.visibleForMany([...sets.task], actor) : empty,
      sets.tTask.size > 0 ? idsOf(this.tasks.refs([...sets.tTask], tx)) : empty,
      sets.letter.size > 0 && actor ? this.letters.visibleForMany([...sets.letter], actor) : empty,
      sets.tLetter.size > 0 ? idsOf(this.letters.refs([...sets.tLetter], tx)) : empty,
      sets.node.size > 0 && actor
        ? this.nodes.visibleForMany([...sets.node], actor, { fresh: true })
        : empty,
      sets.tNode.size > 0 ? idsOf(this.nodes.refs([...sets.tNode], tx)) : empty,
      this.registries && registryChecks.length > 0
        ? Promise.all(
            registryChecks.map(async (item) => {
              const ok = isFieldTrusted(item.fieldId)
                ? Boolean(
                    await this.registries!.rowExistsInRegistry?.(item.rowId, item.registryId, tx),
                  )
                : actor
                  ? await this.registries!.rowVisibleFor(item.rowId, item.registryId, actor, tx)
                  : false;
              return ok ? `${item.fieldId}:${item.rowId}` : null;
            }),
          ).then((list) => new Set(list.filter((v): v is string => v !== null)))
        : empty,
    ]);

    const currencyDictionaries = await this.dictionaries.dictionaryRefs(
      [...new Set(currencies.map((row) => row.dictionaryId))],
      tx,
    );
    const currencyDictionaryIds = new Set(
      currencyDictionaries.filter((row) => row.code === CURRENCY_CODE).map((row) => row.id),
    );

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
      trustedProjects: new Set(projectTypeById.keys()),
      projectTypeById,
      visibleTasks,
      trustedTasks,
      visibleLetters,
      trustedLetters,
      visibleNodes,
      trustedNodes,
      trustedAll: trusted,
      trustedFieldIds,
      visibleRegistryRows,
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
    // Запись значения — без TTL-кэша scope (#646): проект, только что
    // ушедший в секретные, не должен приниматься из кэша. Тот же режим,
    // что у видимости папок (`visibleForMany(..., {fresh: true})`) — проект
    // и папка проверяются одинаково свежо.
    const scope = await this.projects.freshViewScopeFor(actor);
    return new Set(scope.visibleProjectIds);
  }

  /** Карта `projectId → typeId` для trusted-записи и проверки `settings.projectTypeIds` (#1616). */
  private async projectTypesMap(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0 || typeof this.projects.numberContext !== 'function') return new Map();
    const ctx = await this.projects.numberContext(ids, [], tx);
    return new Map(ctx.projects.map((p) => [p.id, p.typeId]));
  }
}

/** Зритель ссылки для порта (те же поля, что ProjectActor). */
export type { TaskRefViewer, LetterRefViewer };
