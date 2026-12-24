import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../projects/ports/field-binding-targets.port.js';
import {
  FIELD_BINDING_FORM_CLEANER,
  type FieldBindingFormCleaner,
} from '../../projects/ports/field-binding-form-cleaner.port.js';
import {
  PROCESS_TYPE_FORM_CLEANER,
  type ProcessTypeFormCleaner,
} from '../../workflows/ports/process-type-form-cleaner.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  RESOURCE_TYPE_READER,
  type ResourceTypeReader,
} from '../../calendar/ports/resource-type-reader.port.js';
import { DefinitionMapper, bindingsOf, type FieldDefinitionRow } from './definition.mapper.js';
import { emitDefinitionChanged } from './definition-events.js';
import { CounterRuleService } from './counter-rule.service.js';
import {
  assertTargetsBindable,
  bindingRowKind,
  type BindingTargetKind,
} from './binding-targets.js';
import { DefinitionsRepository } from './definitions.repository.js';

/**
 * Точечные привязки «Где используется» (Р3 #631): PUT/DELETE
 * `/definitions/:id/bindings/:kind/:targetId`. Вынесено из DefinitionsService,
 * чтобы реестр оставался в лимите строк (I5). Обе операции идемпотентны:
 * повтор — не ошибка, событие всё равно уходит — кэши владельцев сходятся.
 *
 * Снятие привязки разрешено ВСЕГДА (О3 #631): заполненные значения не
 * стираются, опубликованные маршруты с ключом продолжают работать
 * (толерантность unknown-ключа), повторная публикация с непривязанным
 * ключом — ошибка `custom_field_not_in_type` как раньше.
 */
@Injectable()
export class DefinitionsBindingService {
  constructor(
    private readonly definitions: DefinitionsRepository,
    private readonly mapper: DefinitionMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(FIELD_BINDING_TARGET_READER) private readonly targets: FieldBindingTargetReader,
    @Inject(FIELD_BINDING_FORM_CLEANER) private readonly formCleaner: FieldBindingFormCleaner,
    @Inject(PROCESS_TYPE_FORM_CLEANER)
    private readonly processTypeCleaner: ProcessTypeFormCleaner,
    private readonly logger: PinoLogger,
    private readonly counterRules: CounterRuleService,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => RESOURCE_TYPE_READER))
    private readonly resourceTypes?: ResourceTypeReader,
  ) {
    this.logger.setContext(DefinitionsBindingService.name);
  }

  async bind(
    id: string,
    kind: BindingTargetKind,
    targetId: string,
    actorId: string,
  ): Promise<CustomFieldDefinition> {
    const definition = await this.require(id);
    assertNotCompany(definition, kind, targetId);
    assertCounterBindingAllowed(definition, kind, targetId);
    await assertTargetsBindable(this.catalog, this.targets, kind, [targetId], {
      registries: this.registries,
      resourceTypes: this.resourceTypes,
    });
    return this.txRunner.run(async (tx) => {
      // Перечитываем под локом реестра (#646): конкурентное удаление между
      // require и bindTarget давало FK-ошибку → 500 вместо 404.
      await this.definitions.lockRegistry(tx);
      const fresh = await this.definitions.findById(id, tx);
      if (!fresh) throw DomainException.notFound('Custom field not found', { definitionId: id });
      assertNotCompany(fresh, kind, targetId);
      assertCounterBindingAllowed(fresh, kind, targetId);
      // Повторная проверка цели ПОД локом (#646): между внешней проверкой и
      // записью цель могли удалить/архивировать — привязка-сирота или
      // FK-ошибка вместо 404/422. Лок реестра сериализует с определением,
      // а справочники мест читаются заново.
      await assertTargetsBindable(this.catalog, this.targets, kind, [targetId], {
        registries: this.registries,
        resourceTypes: this.resourceTypes,
        tx,
      });
      // Для счётчика проверяем достижимость и триггеры через CounterRuleService;
      // проектам, папкам и реестрам сразу ставим `numberOnCreate = true`.
      let counterOnCreateTargets: string[] | null = null;
      if (fresh.type === 'counter' && fresh.numberSeriesId) {
        const rule = await this.counterRules.ruleOf(tx, fresh.numberSeriesId);
        if (rule) {
          const nextBindings = withAddedBinding(bindingsOf(fresh), kind, targetId);
          await this.counterRules.assertReachable(rule, nextBindings);
          const needsOnCreate =
            kind === 'project-type' || kind === 'node-kind' || kind === 'registry-kind';
          const currentOnCreate = fresh.bindings
            .filter((binding) => binding.numberOnCreate === true)
            .map((binding) => binding.targetId);
          const nextOnCreate = needsOnCreate
            ? [...new Set([...currentOnCreate, targetId])]
            : currentOnCreate;
          await this.counterRules.assertTriggers(rule, nextOnCreate, nextBindings);
          if (needsOnCreate) counterOnCreateTargets = nextOnCreate;
        }
      }
      await this.definitions.bindTarget(id, bindingRowKind(kind), targetId, tx);
      if (counterOnCreateTargets !== null) {
        await this.counterRules.applyOnCreate(tx, id, counterOnCreateTargets);
      }
      return this.afterChange(tx, id, actorId);
    });
  }

  async unbind(
    id: string,
    kind: BindingTargetKind,
    targetId: string,
    actorId: string,
  ): Promise<CustomFieldDefinition> {
    const definition = await this.require(id);
    assertNotCompany(definition, kind, targetId);
    // Снятие разрешено ВСЕГДА (О3): цель могла быть заархивирована или
    // удалена — привязка-сирота не должна блокировать уборку (N-5 #646).
    return this.txRunner.run(async (tx) => {
      await this.definitions.lockRegistry(tx);
      const freshBefore = await this.definitions.findById(id, tx);
      if (!freshBefore) {
        throw DomainException.notFound('Custom field not found', { definitionId: id });
      }
      assertNotCompany(freshBefore, kind, targetId);
      await this.definitions.unbindTarget(id, bindingRowKind(kind), targetId, tx);
      const rowKind = bindingRowKind(kind);
      if (rowKind === 'process_type') {
        // Отвязка от типа процесса снимает слот из формы создания маршрута
        // (#646): иначе required-слот отвязанного атрибута блокирует
        // создание задачи типа, а подать значение уже нельзя (not_in_type).
        // Слот маршрутов, у которых остался другой привязанный тип, не
        // трогаем: иначе отвязка от одного типа снимала бы поле у соседнего.
        const fresh = await this.definitions.findById(id, tx);
        const keep = (fresh?.bindings ?? [])
          .filter((binding) => binding.targetKind === 'process_type')
          .map((binding) => binding.targetId);
        await this.processTypeCleaner.removeFieldFromCreationForms(id, actorId, tx, keep);
      } else if (rowKind === 'registry_kind') {
        await this.registries?.removeFieldFromForms(id, [targetId], tx);
      } else if (rowKind === 'resource_type') {
        await this.resourceTypes?.removeFieldFromForms(id, [targetId], tx);
      } else {
        await this.formCleaner.removeFieldFromForm(
          { kind: rowKind, id: targetId },
          id,
          actorId,
          tx,
        );
      }
      return this.afterChange(tx, id, actorId);
    });
  }

  private async require(id: string): Promise<FieldDefinitionRow> {
    const row = await this.definitions.findById(id);
    if (!row) throw DomainException.notFound('Custom field not found', { definitionId: id });
    return row;
  }

  private async afterChange(
    tx: TransactionClient,
    id: string,
    actorId: string,
  ): Promise<CustomFieldDefinition> {
    const row = await this.definitions.findById(id, tx);
    if (!row) throw DomainException.notFound('Custom field not found', { definitionId: id });
    await emitDefinitionChanged(
      { eventBus: this.eventBus, logger: this.logger },
      tx,
      row,
      'updated',
      actorId,
      ['bindings'],
    );
    return this.mapper.toDto(row, tx);
  }
}

function assertNotCompany(
  definition: FieldDefinitionRow,
  kind: BindingTargetKind,
  targetId: string,
): void {
  // Глобальная переменная привязок не имеет. «Карточка сотрудника» (#814) —
  // обычное место использования: точечные PUT/DELETE целей ей разрешены.
  if (definition.isCompany) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Company variable cannot have bindings',
      { targetKind: kind, targetId },
    );
  }
}

/** Возвращает копию привязок с добавленной целью для проверки правил счётчика. */
function withAddedBinding(
  base: ReturnType<typeof bindingsOf>,
  kind: BindingTargetKind,
  targetId: string,
): ReturnType<typeof bindingsOf> {
  const add = (list: readonly string[] | undefined) => [...new Set([...(list ?? []), targetId])];
  if (kind === 'process-type') return { ...base, processTypeIds: add(base.processTypeIds) };
  if (kind === 'project-type') return { ...base, projectTypeIds: add(base.projectTypeIds) };
  if (kind === 'node-kind') return { ...base, nodeKindIds: add(base.nodeKindIds) };
  if (kind === 'registry-kind') return { ...base, registryIds: add(base.registryIds) };
  return { ...base, resourceTypeIds: add(base.resourceTypeIds) };
}

/** Запрещает точечную привязку атрибута-счётчика к типу ресурса (#470). */
function assertCounterBindingAllowed(
  definition: FieldDefinitionRow,
  kind: BindingTargetKind,
  targetId: string,
): void {
  if (definition.type === 'counter' && kind === 'resource-type') {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Счётчик нельзя привязать к типу ресурса',
      { targetKind: kind, targetId },
    );
  }
}
