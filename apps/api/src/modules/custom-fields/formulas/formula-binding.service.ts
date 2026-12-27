import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { CustomFieldDefinition, FormulaHostKind, FormulaNode } from '@nodus/contracts';
import { ErrorCode, isMultipleCustomField } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { DefinitionMapper, type FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type { BindingRowKind } from '../definitions/binding-targets.js';
import { emitDefinitionChanged } from '../definitions/definition-events.js';
import { DefinitionsRepository } from '../definitions/definitions.repository.js';
import { FORMULA_ENGINE, type FormulaEngine } from '../ports/formula-engine.port.js';
import { formulaErrorCodeOf } from './formula-api.service.js';
import { findBindingFormulaCycle } from './formula-binding-cycle.helper.js';
import { assertFormulaRegistriesAccessible } from './formula-cells.support.js';
import { assertFormulaEmployeesAccessible } from './formula-context.employees.js';
import { FormulaMetaService } from './formula-meta.service.js';

/**
 * Формула места (#632, Р6): AST живёт на привязке «атрибут × тип/вид»
 * (`field_bindings.default_formula`) и вычисляется НА ЧТЕНИИ — у одного
 * атрибута в разных местах разные формулы. Право — `custom_field.manage`
 * (настройка реестра); смена формулы не требует пересчёта (stateless),
 * событие `definition_changed{fields:['defaultFormula']}` инвалидирует
 * определения на фронте.
 */
@Injectable()
export class FormulaBindingService {
  constructor(
    private readonly definitions: DefinitionsRepository,
    private readonly mapper: DefinitionMapper,
    private readonly meta: FormulaMetaService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FORMULA_ENGINE) private readonly engine: FormulaEngine,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    private readonly logger: PinoLogger,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
  ) {
    this.logger.setContext(FormulaBindingService.name);
  }

  /**
   * Замена всего набора формул места в транзакции вызывающего (#632):
   * ключи записи — формулы привязок, привязки без ключа лишаются формулы
   * (семантика тела PATCH/POST /custom-fields/definitions — фронт шлёт
   * набор целиком, как и `bindings`). Событие `definition_changed` эмитит
   * вызывающий своим списком полей (+'defaultFormula').
   */
  async applyWithinTx(
    tx: TransactionClient,
    row: Pick<FieldDefinitionRow, 'id' | 'isCompany' | 'type'>,
    formulas: Readonly<Record<string, FormulaNode>>,
    actorId: string,
    actor?: ProjectActor,
  ): Promise<void> {
    if (row.isCompany) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Company variable cannot have bindings',
        { definitionId: row.id },
      );
    }
    const fresh = (await this.definitions.findById(row.id, tx)) ?? null;
    if (!fresh) throw DomainException.notFound('Custom field not found', { definitionId: row.id });
    const bound = new Set(fresh.bindings.map((entry) => entry.targetId));
    const orphan = Object.keys(formulas).filter((targetId) => !bound.has(targetId));
    if (orphan.length > 0) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Formula for unbound target',
        { definitionId: row.id, targetIds: orphan },
      );
    }
    // Сначала все проверки, потом записи: половинный набор не остаётся.
    for (const binding of fresh.bindings) {
      const ast = formulas[binding.targetId];
      if (!ast) continue;
      const hostKind = await this.hostKindOf(binding.targetKind, binding.targetId, tx);
      await this.assertValid(
        ast,
        hostKind,
        fresh.type,
        isMultipleCustomField({
          type: fresh.type,
          settings: (fresh.settings ?? {}) as { multiple?: boolean },
        }),
        tx,
        actor,
        { targetId: binding.targetId, definitionId: row.id },
      );
    }
    for (const binding of fresh.bindings) {
      const ast = formulas[binding.targetId] ?? null;
      await this.definitions.setBindingFormula(
        row.id,
        binding.targetKind as BindingRowKind,
        binding.targetId,
        ast as never,
        tx,
      );
    }
    this.logger.debug({ definitionId: row.id, actorId }, 'Формулы привязок заменены');
  }

  /** Поставить/заменить формулу места. */
  async setFormula(
    definitionId: string,
    targetId: string,
    ast: FormulaNode,
    actorId: string,
    actor?: ProjectActor,
  ): Promise<CustomFieldDefinition> {
    return this.write(definitionId, targetId, ast, actorId, actor);
  }

  /** Снять формулу места: значения записей не трогаются (Р6). */
  async removeFormula(
    definitionId: string,
    targetId: string,
    actorId: string,
  ): Promise<CustomFieldDefinition> {
    return this.write(definitionId, targetId, null, actorId);
  }

  private async write(
    definitionId: string,
    targetId: string,
    ast: FormulaNode | null,
    actorId: string,
    actor?: ProjectActor,
  ): Promise<CustomFieldDefinition> {
    return this.txRunner.run(async (tx) => {
      await this.definitions.lockRegistry(tx);
      const lockedRow = await this.definitions.findById(definitionId, tx);
      if (!lockedRow) throw DomainException.notFound('Custom field not found', { definitionId });
      if (lockedRow.isCompany) {
        throw new DomainException(
          ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
          'Company variable cannot have bindings',
          { definitionId },
        );
      }
      const lockedBinding = lockedRow.bindings.find((entry) => entry.targetId === targetId);
      if (!lockedBinding) {
        throw DomainException.notFound('Field binding not found', { definitionId, targetId });
      }
      const hostKind = await this.hostKindOf(lockedBinding.targetKind, targetId, tx);
      if (ast !== null) {
        await this.assertValid(
          ast,
          hostKind,
          lockedRow.type,
          isMultipleCustomField({
            type: lockedRow.type,
            settings: (lockedRow.settings ?? {}) as { multiple?: boolean },
          }),
          tx,
          actor,
          { targetId, definitionId },
        );
      }
      const updated = await this.definitions.setBindingFormula(
        definitionId,
        lockedBinding.targetKind as BindingRowKind,
        targetId,
        ast as never,
        tx,
      );
      if (!updated) {
        throw DomainException.notFound('Field binding not found', { definitionId, targetId });
      }
      const fresh = await this.definitions.findById(definitionId, tx);
      if (!fresh) throw DomainException.notFound('Custom field not found', { definitionId });
      await emitDefinitionChanged(
        { eventBus: this.eventBus, logger: this.logger },
        tx,
        fresh,
        'updated',
        actorId,
        ['defaultFormula'],
      );
      return this.mapper.toDto(fresh, tx);
    });
  }

  /** Вид носителя по виду привязки: категория типа процесса решает (Р6). */
  private async hostKindOf(
    targetKind: string,
    targetId: string,
    tx?: TransactionClient,
  ): Promise<FormulaHostKind> {
    switch (targetKind) {
      case 'project_type':
        return 'project';
      case 'node_kind':
        return 'node';
      case 'registry_kind':
        return 'registry_row';
      case 'resource_type':
        // Формулы мест для типов ресурсов запрещены (#470): значения задаются вручную при бронировании.
        throw new DomainException(
          ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
          'Формулы мест не поддерживаются для типов ресурсов',
          { targetId },
        );
      case 'process_type': {
        const category = this.catalog.typeCategoryById
          ? await this.catalog.typeCategoryById(targetId, tx)
          : (await this.catalog.typeById(targetId))?.category;
        return category === 'letter' ? 'letter' : 'task';
      }
      default:
        throw DomainException.notFound('Field binding not found', { targetId });
    }
  }

  /** Формула места — без related, цепочки папок и межполевых циклов (Р6). */
  private async assertValid(
    ast: FormulaNode,
    hostKind: FormulaHostKind,
    fieldType: string,
    fieldMultiple: boolean,
    tx?: TransactionClient,
    actor?: ProjectActor,
    bindingTarget?: { targetId: string; definitionId: string },
  ): Promise<void> {
    const snapshot = await this.meta.snapshot(tx);
    const validation = this.engine.validate(ast, {
      hostKind,
      meta: snapshot.meta,
      targetFieldType: fieldType as never,
      ...(fieldMultiple ? { targetFieldMultiple: true } : {}),
      typeDefault: true,
    });
    const blocking = validation.issues.filter((issue) => issue.blocking);
    if (blocking.length > 0) {
      throw new DomainException(formulaErrorCodeOf(blocking[0]!.code), 'Formula is invalid', {
        issues: blocking,
      });
    }
    if (bindingTarget && snapshot.bindingFormulas) {
      const existing = snapshot.bindingFormulas.get(bindingTarget.targetId) ?? [];
      const candidateSlots = [
        ...existing.filter((slot) => slot.definitionId !== bindingTarget.definitionId),
        { definitionId: bindingTarget.definitionId, ast },
      ];
      const cycle = findBindingFormulaCycle(candidateSlots, snapshot, this.engine);
      if (cycle) {
        throw new DomainException(
          formulaErrorCodeOf('cycle'),
          'Formula cycle detected in place bindings',
          {
            definitionId: bindingTarget.definitionId,
            targetId: bindingTarget.targetId,
            cycle,
          },
          422,
        );
      }
    }
    await assertFormulaRegistriesAccessible(this.registries, ast, actor, tx);
    // Защита от утечки профилей через материализацию формул привязки без directory.read (W2-04-7).
    assertFormulaEmployeesAccessible(ast, snapshot, actor);
  }
}
