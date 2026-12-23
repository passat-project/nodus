import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { CustomFieldDefinition, CustomFieldRef, CustomFieldValues } from '@nodus/contracts';
import {
  CUSTOM_FIELD_LIMITS,
  ErrorCode,
  isDashOnlyMarker,
  isEmployeeOnlyCard,
  normalizeCustomFieldValues,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import { DefinitionMapper } from '../definitions/definition.mapper.js';
import { DefinitionsRepository } from '../definitions/definitions.repository.js';
import { CustomFieldDefaults } from '../values/defaults.js';
import { CustomFieldRefsHydrator } from '../values/refs-hydrator.js';
import {
  CustomFieldValueValidator,
  type ValidateValuesOptions,
} from '../values/value-validator.js';
import {
  applyUpdatePatch,
  buildUpdateValidateOpts,
  normalizeUpdatePatch,
  validateDefaultCandidatesChunked,
} from './custom-field-registry-defaults.js';
import {
  assertNoInput,
  createOrBindUserField,
  dropIssues,
  invalidValues,
  unboundIssues,
} from './custom-field-registry.helpers.js';
export { invalidValues } from './custom-field-registry.helpers.js';
import { boundTo, valueDefinitions } from './registry-scoping.helper.js';
import { extractSearchableAttrsBatch } from './searchable-attrs.helper.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type {
  CustomFieldRegistry,
  PlaceTarget,
  PrepareCreateArgs,
  PrepareUpdateArgs,
  RegistryFieldChange,
  RegistryQuery,
  RegistryTarget,
  SearchableCustomAttrsResult,
} from './custom-field-registry.port.js';

/**
 * Реализация порта реестра атрибутов (#431, Р2; #631 — скопинг по месту):
 * единственная точка динамической валидации значений и умолчаний. Реестр
 * портала ≤ 1000 строк читается одним запросом без кэша.
 *
 * Каноническое сравнение значений — по стабильной строке: PostgreSQL
 * переставляет ключи JSONB, а `{amount, currencyId}` и `{currencyId, amount}`
 * — одно значение (gotcha «jsonb переставляет ключи»).
 */
@Injectable()
export class CustomFieldRegistryProvider implements CustomFieldRegistry {
  constructor(
    private readonly repository: DefinitionsRepository,
    private readonly mapper: DefinitionMapper,
    private readonly validator: CustomFieldValueValidator,
    private readonly defaults: CustomFieldDefaults,
    private readonly hydrator: CustomFieldRefsHydrator,
    private readonly logger: PinoLogger,
    @Optional() @Inject(DICTIONARY_READER) private readonly dictionaryReader?: DictionaryReader,
  ) {
    this.logger.setContext(CustomFieldRegistryProvider.name);
  }

  async definitions(
    opts: RegistryQuery = {},
    tx?: TransactionClient,
  ): Promise<CustomFieldDefinition[]> {
    const all = await this.allDefinitions(tx, opts.includeNumbering === true);
    // Публичный реестр без места — только атрибуты записей и глобальные:
    // employee-only не должен попадать в маршруты, формы, формулы и реестры
    // «всего портала» (Р16 #814). Атрибут с галочкой «Карточка сотрудника» И
    // местом-записью — обычный: формы/формулы задач его видят. Значения
    // валидируются приватным `allDefinitions` — иначе PATCH получал бы
    // `unknown` (C24).
    if (opts.target === undefined) {
      return opts.includeEmployeeOnly
        ? all
        : all.filter((definition) => !isEmployeeOnlyCard(definition));
    }
    if (opts.target.kind === 'employee') {
      return all.filter((definition) => definition.bindings.employeeCard);
    }
    return all.filter(boundTo(opts.target));
  }

  /**
   * Весь реестр для системных и write-путей (#814, Р16).
   * По умолчанию использует легковесный `toCoreDefinitions` (1 SQL-запрос без
   * `COUNT(*)` по таблицам-носителям и гидрации ссылок); полная гидрация `toDtos`
   * включается только при явном `includeNumbering = true`.
   */
  private allDefinitions(
    tx?: TransactionClient,
    includeNumbering = false,
  ): Promise<CustomFieldDefinition[]> {
    return this.repository
      .list(tx)
      .then((rows) =>
        includeNumbering
          ? this.mapper.toDtos(rows, tx)
          : typeof this.mapper.toCoreDefinitions === 'function'
            ? this.mapper.toCoreDefinitions(rows)
            : this.mapper.toDtos(rows, tx),
      );
  }

  lockRegistry(tx: TransactionClient): Promise<void> {
    return this.repository.lockRegistry(tx);
  }

  async prepareCreate(args: PrepareCreateArgs, tx?: TransactionClient): Promise<CustomFieldValues> {
    // Весь реестр — чтобы отличить «нет такого атрибута» от «есть, но не
    // привязан к месту» (Р8/Р3): второе — отдельная причина.
    const all = await this.allDefinitions(tx);
    // Глобальная переменная не принимает значений у записей — даже если
    // скопинг не задан (target-less вызов не должен открывать эту дверь).
    const definitions = valueDefinitions(all, args).filter((definition) => !definition.isCompany);
    const unbound = unboundIssues(all, definitions, args.input);
    if (unbound.length > 0) throw invalidValues(unbound);
    if (definitions.length === 0) {
      assertNoInput(args.input);
      return {};
    }

    // Формула места подавляет статическое умолчание (#632, Р6): иначе
    // значение «заморозит» формулу с рождения записи. У атрибута сотрудника
    // (#814) формул привязок нет — слот-цели не существует.
    const targetId = args.target && args.target.kind !== 'employee' ? args.target.id : null;
    const formulaBound = new Set(
      targetId === null
        ? []
        : definitions
            .filter((definition) => definition.bindingFormulas?.[targetId] !== undefined)
            .map((definition) => definition.id),
    );
    // Формульная ячейка руками не пишется (решение владельца по #660):
    // введённое в окне создания значение атрибута с формулой места не
    // сохраняется — считаться будет формула. Номер счётчика (#630) в теле
    // создания отбрасывается молча: выдаёт движок, ручной записи нет.
    const counterIds = new Set(
      definitions.filter((definition) => definition.type === 'counter').map(({ id }) => id),
    );
    const input = Object.fromEntries(
      Object.entries(args.input).filter(
        ([fieldId, value]) =>
          !formulaBound.has(fieldId) && !counterIds.has(fieldId) && !isDashOnlyMarker(value),
      ),
    );
    const candidates = await this.defaults.resolve(
      definitions.filter((definition) => !formulaBound.has(definition.id)),
      args.authorId,
      tx,
    );
    const defaultIssues = await validateDefaultCandidatesChunked(
      this.validator,
      definitions,
      all,
      candidates,
      tx,
      args.actor,
    );
    const cleanDefaults = dropIssues(candidates, defaultIssues);
    if (defaultIssues.length > 0) {
      this.logger.warn(
        { fieldIds: defaultIssues.map((issue) => issue.fieldId) },
        'Умолчания атрибутов пропущены: ссылки недействительны',
      );
    }

    const needsFilterDefs = Object.keys(input).some((fieldId) => {
      const def = definitions.find((d) => d.id === fieldId);
      return Boolean(def?.settings.filterTree && def.settings.filterTree.items.length > 0);
    });
    const hasOpts = Boolean(args.trusted || args.trustedFieldIds || needsFilterDefs);
    const validateOpts: ValidateValuesOptions | undefined = hasOpts
      ? {
          ...(args.trusted ? { trusted: true } : {}),
          ...(args.trustedFieldIds ? { trustedFieldIds: args.trustedFieldIds } : {}),
          ...(needsFilterDefs ? { allDefinitions: all } : {}),
        }
      : undefined;
    const issues = validateOpts
      ? await this.validator.validate(definitions, input, tx, args.actor, validateOpts)
      : await this.validator.validate(definitions, input, tx, args.actor);
    if (issues.length > 0) throw invalidValues(issues);
    const normalizedInput = normalizeCustomFieldValues(definitions, input);
    return { ...cleanDefaults, ...normalizedInput };
  }

  async prepareUpdate(
    args: PrepareUpdateArgs,
    tx?: TransactionClient,
  ): Promise<{ next: CustomFieldValues; changes: RegistryFieldChange[] }> {
    if (Object.keys(args.patch).length > CUSTOM_FIELD_LIMITS.changes) {
      throw invalidValues([
        {
          fieldId: '',
          reason: 'invalid',
          message: `more than ${CUSTOM_FIELD_LIMITS.changes} fields`,
        },
      ]);
    }
    const all = await this.allDefinitions(tx);
    const { patch, changed } = normalizeUpdatePatch(all, args.current, args.patch);

    const definitions = valueDefinitions(all, args).filter((definition) => !definition.isCompany);
    // Номер счётчика руками не пишется (#630): PATCH значения — 422
    // NUMBER_CELL_IMMUTABLE, даже очистка и даже для отвязанного от типа счётчика.
    const counters = all.filter(
      (definition) => definition.type === 'counter' && definition.id in patch,
    );
    if (counters.length > 0) {
      throw new DomainException(
        ErrorCode.NUMBER_CELL_IMMUTABLE,
        'Counter value is assigned by the workflow engine',
        { fieldIds: counters.map((definition) => definition.id) },
      );
    }
    // Запись непривязанного — ошибка; очистка (`null`) разрешена всегда:
    // снятие привязки не должно блокировать уборку старого значения (Р8).
    const unbound = unboundIssues(all, definitions, changed);
    if (unbound.length > 0) throw invalidValues(unbound);
    const validateOpts = buildUpdateValidateOpts(args, all, definitions, changed);
    const issues = validateOpts
      ? await this.validator.validate(definitions, changed, tx, args.actor, validateOpts)
      : await this.validator.validate(definitions, changed, tx, args.actor);
    if (issues.length > 0) throw invalidValues(issues);
    return applyUpdatePatch(args.current, patch);
  }

  async refs(
    values: CustomFieldValues,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<CustomFieldRef[]> {
    return this.refsMany([values], actor, tx);
  }

  async refsMany(
    valuesList: readonly CustomFieldValues[],
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<CustomFieldRef[]> {
    if (valuesList.every((values) => Object.keys(values).length === 0)) return [];
    const definitions = await this.allDefinitions(tx);
    return this.hydrator.hydrateMany(definitions, valuesList, actor, tx);
  }

  async syncPlaceBindings(
    target: PlaceTarget,
    fieldIds: readonly string[],
    removedFieldIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void> {
    // Инвариант держится на одном слое (#814): «Карточка сотрудника» — не
    // цель формы, строк field_bindings у неё нет; слот формы ей не ставится.
    if ((target as { kind: string }).kind === 'employee') {
      throw new Error('employee card has no place bindings');
    }
    if (target.kind === 'process_type') {
      throw new Error('process_type has no form slots');
    }
    await this.repository.syncTargets(target.kind, target.id, fieldIds, removedFieldIds, tx);
  }

  /** Идемпотентная допривязка системных атрибутов (в т.ч. к `process_type`, #464). */
  async ensureBindings(
    target: RegistryTarget,
    fieldIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void> {
    if (target.kind === 'employee') {
      throw new Error('employee card has no place bindings');
    }
    await this.repository.ensureBindings(target.kind, target.id, fieldIds, tx);
  }

  /** Идемпотентная допривязка атрибутов с опциональными `numberOnCreate` и `defaultFormula` (#557). */
  async ensureBindingConfigs(
    target: RegistryTarget,
    configs: readonly { fieldId: string; numberOnCreate?: boolean; defaultFormula?: unknown }[],
    tx?: TransactionClient,
  ): Promise<void> {
    if (target.kind === 'employee') {
      throw new Error('employee card has no place bindings');
    }
    await this.repository.ensureBindingConfigs(target.kind, target.id, configs, tx);
  }

  /** Копирует привязки места (включая `defaultFormula` и `numberOnCreate`) при копировании типа. */
  async copyPlaceBindings(
    from: PlaceTarget,
    to: PlaceTarget,
    tx?: TransactionClient,
  ): Promise<void> {
    if ((from as { kind: string }).kind === 'employee' || from.kind !== to.kind) {
      throw new Error('incompatible place binding copy targets');
    }
    if (from.kind === 'process_type') {
      throw new Error('process_type uses copyTypeBindings');
    }
    await this.repository.copyBindings(from.kind, from.id, to.id, tx);
  }

  /** Создаёт (или привязывает существующий типа `user`) атрибут для роли типа проекта (#38 п.13). */
  createUserFieldForPlace(
    args: { name: string; target: PlaceTarget; actorId: string },
    tx: TransactionClient,
  ): Promise<CustomFieldDefinition> {
    return createOrBindUserField(this.repository, this.mapper, args, tx);
  }

  /** Извлекает безопасные не-ссылочные кастомные атрибуты пачкой для поисковой проекции (#1395). */
  async extractSearchableAttrs(
    valuesList: readonly CustomFieldValues[],
    tx?: TransactionClient,
  ): Promise<SearchableCustomAttrsResult[]> {
    if (valuesList.length === 0) return [];
    if (valuesList.every((values) => Object.keys(values).length === 0)) {
      return valuesList.map(() => ({ keywords: '', attrs: [] }));
    }
    const definitions = await this.allDefinitions(tx);
    return extractSearchableAttrsBatch(definitions, valuesList, this.dictionaryReader, tx);
  }
}
