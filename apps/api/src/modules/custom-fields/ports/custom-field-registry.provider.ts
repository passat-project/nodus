import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
} from '@nodus/contracts';
import { ErrorCode, isDashOnlyMarker, isEmployeeOnlyCard } from '@nodus/contracts';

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
import { extractScalarIds } from '../values/reference-check.js';
import {
  CustomFieldValueValidator,
  type ValidateValuesOptions,
} from '../values/value-validator.js';
import {
  assertNoInput,
  canonical,
  createOrBindUserField,
  dashToNull,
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
    const all = await this.allDefinitions(tx);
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

  /** Весь реестр для внутренней валидации значений и ссылок (#814, Р16). */
  private allDefinitions(tx?: TransactionClient): Promise<CustomFieldDefinition[]> {
    return this.repository.list(tx).then((rows) => this.mapper.toDtos(rows, tx));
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
    const defaultNeedsFilter = Object.keys(candidates).some((fieldId) => {
      const def = definitions.find((d) => d.id === fieldId);
      return Boolean(def?.settings.filterTree && def.settings.filterTree.items.length > 0);
    });
    const defaultIssues = defaultNeedsFilter
      ? await this.validator.validate(definitions, candidates, tx, args.actor, {
          allDefinitions: all,
        })
      : await this.validator.validate(definitions, candidates, tx);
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
    return { ...cleanDefaults, ...input };
  }

  async prepareUpdate(
    args: PrepareUpdateArgs,
    tx?: TransactionClient,
  ): Promise<{ next: CustomFieldValues; changes: RegistryFieldChange[] }> {
    // Дефис-маркер «пусто» (—, –, ‐…) нормализуется в null при записи:
    // новые маркеры не попадают в БД — фильтры и формулы видят пусто (#632).
    const patch = Object.fromEntries(
      Object.entries(args.patch).map(([fieldId, value]) => [fieldId, dashToNull(value)]),
    );
    const changed: CustomFieldValues = {};
    for (const [fieldId, value] of Object.entries(patch)) {
      if (value === null) continue;
      if (canonical(args.current[fieldId]) !== canonical(value)) changed[fieldId] = value;
    }

    const all = await this.allDefinitions(tx);
    const definitions = valueDefinitions(all, args).filter((definition) => !definition.isCompany);
    // Номер счётчика руками не пишется (#630): PATCH значения — 422
    // NUMBER_CELL_IMMUTABLE, даже очистка (номер не переиспользуется).
    const counters = definitions.filter(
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
    const preservedIdsByField = new Map<string, ReadonlySet<string>>();
    for (const fieldId of Object.keys(changed)) {
      const existing = extractScalarIds(args.current[fieldId]);
      if (existing.length > 0) preservedIdsByField.set(fieldId, new Set(existing));
    }
    const needsFilterDefs = Object.keys(changed).some((fieldId) => {
      const def = definitions.find((d) => d.id === fieldId);
      return Boolean(def?.settings.filterTree && def.settings.filterTree.items.length > 0);
    });
    const hasOpts = Boolean(
      args.trusted || args.trustedFieldIds || preservedIdsByField.size > 0 || needsFilterDefs,
    );
    const validateOpts: ValidateValuesOptions | undefined = hasOpts
      ? {
          ...(args.trusted ? { trusted: true } : {}),
          ...(args.trustedFieldIds ? { trustedFieldIds: args.trustedFieldIds } : {}),
          ...(preservedIdsByField.size > 0 ? { preservedIdsByField } : {}),
          ...(needsFilterDefs ? { allDefinitions: all } : {}),
        }
      : undefined;
    const issues = validateOpts
      ? await this.validator.validate(definitions, changed, tx, args.actor, validateOpts)
      : await this.validator.validate(definitions, changed, tx, args.actor);
    if (issues.length > 0) throw invalidValues(issues);

    const next: CustomFieldValues = { ...args.current };
    const changes: RegistryFieldChange[] = [];
    for (const [fieldId, value] of Object.entries(patch)) {
      const before = (args.current[fieldId] ?? null) as CustomFieldValue | null;
      if (value === null) {
        if (before === null) continue;
        delete next[fieldId];
        changes.push({ fieldId, from: before, to: null });
        continue;
      }
      if (canonical(before) === canonical(value)) continue;
      next[fieldId] = value;
      changes.push({ fieldId, from: before, to: value });
    }
    return { next, changes };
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
