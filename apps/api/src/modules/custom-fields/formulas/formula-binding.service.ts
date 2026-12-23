import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { CustomFieldDefinition, FormulaHostKind, FormulaNode } from '@nodus/contracts';
import { ErrorCode, isMultipleCustomField } from '@nodus/contracts';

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
import { DefinitionMapper, type FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type { BindingRowKind } from '../definitions/binding-targets.js';
import { emitDefinitionChanged } from '../definitions/definition-events.js';
import { DefinitionsRepository } from '../definitions/definitions.repository.js';
import { FORMULA_ENGINE, type FormulaEngine } from '../ports/formula-engine.port.js';
import { formulaErrorCodeOf } from './formula-api.service.js';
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
      const hostKind = await this.hostKindOf(binding.targetKind, binding.targetId);
      await this.assertValid(
        ast,
        hostKind,
        fresh.type,
        isMultipleCustomField({
          type: fresh.type,
          settings: (fresh.settings ?? {}) as { multiple?: boolean },
        }),
        tx,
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
  ): Promise<CustomFieldDefinition> {
    return this.write(definitionId, targetId, ast, actorId);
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
  ): Promise<CustomFieldDefinition> {
    const row = await this.definitions.findById(definitionId);
    if (!row) throw DomainException.notFound('Custom field not found', { definitionId });
    if (row.isCompany) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Company variable cannot have bindings',
        { definitionId },
      );
    }
    const binding = row.bindings.find((entry) => entry.targetId === targetId);
    if (!binding) {
      throw DomainException.notFound('Field binding not found', { definitionId, targetId });
    }
    const hostKind = await this.hostKindOf(binding.targetKind, targetId);
    if (ast !== null) {
      await this.assertValid(
        ast,
        hostKind,
        row.type,
        isMultipleCustomField({
          type: row.type,
          settings: (row.settings ?? {}) as { multiple?: boolean },
        }),
      );
    }

    return this.txRunner.run(async (tx) => {
      await this.definitions.lockRegistry(tx);
      const updated = await this.definitions.setBindingFormula(
        definitionId,
        binding.targetKind as BindingRowKind,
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
  private async hostKindOf(targetKind: string, targetId: string): Promise<FormulaHostKind> {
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
        const type = await this.catalog.typeById(targetId);
        return type?.category === 'letter' ? 'letter' : 'task';
      }
      default:
        throw DomainException.notFound('Field binding not found', { targetId });
    }
  }

  /** Формула места — без related и цепочки папок (стоимость on-read, Р6). */
  private async assertValid(
    ast: FormulaNode,
    hostKind: FormulaHostKind,
    fieldType: string,
    fieldMultiple: boolean,
    tx?: TransactionClient,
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
    if (blocking.length === 0) return;
    throw new DomainException(formulaErrorCodeOf(blocking[0]!.code), 'Formula is invalid', {
      issues: blocking,
    });
  }
}
