import { Inject, Injectable, Optional } from '@nestjs/common';
import type { CustomFieldUsage } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

import {
  CUSTOM_FIELD_VALUES_READER,
  type CustomFieldValuesReader,
} from '../../tasks/ports/custom-field-values.port.js';
import {
  LETTER_FIELD_VALUES_READER,
  type LetterFieldValuesReader,
} from '../../correspondence/ports/letter-field-values.port.js';
import {
  COUNTERPARTY_FIELD_VALUES_READER,
  type CounterpartyFieldValuesReader,
} from '../../crm/ports/counterparty-field-values.port.js';
import {
  PROJECT_FIELD_USAGE_READER,
  type ProjectFieldUsageReader,
} from '../../projects/ports/project-field-usage.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../projects/ports/field-binding-targets.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  RESOURCE_TYPE_READER,
  type ResourceTypeReader,
} from '../../calendar/ports/resource-type-reader.port.js';
import {
  EMPLOYEE_FIELD_VALUES_READER,
  type EmployeeFieldValuesReader,
} from '../../directory/ports/employee-field-values.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  WORKFLOW_FIELD_USAGE_READER,
  type WorkflowFieldUsageReader,
} from '../../workflows/ports/workflow-field-usage.port.js';
import { bindingsOf, type FieldDefinitionRow } from './definition.mapper.js';
import { FormulaCellsRepository } from '../formulas/formula-cells.repository.js';

/**
 * «Где используется атрибут» (Р8 #631) — агрегат последствий для окна
 * удаления: значения по видам сущностей (каждый владелец считает свой
 * JSONB, I3; контрагенты — порт crm, #646), формы (создания процессов,
 * включая непубликуемые черновики; типов проектов; видов папок),
 * опубликованные маршруты, привязки с именами целей и факт глобального
 * значения. Удаление разрешено всегда — usage информирует, не блокирует.
 */
@Injectable()
export class DefinitionsUsageService {
  constructor(
    @Inject(CUSTOM_FIELD_VALUES_READER) private readonly taskValues: CustomFieldValuesReader,
    @Inject(LETTER_FIELD_VALUES_READER) private readonly letterValues: LetterFieldValuesReader,
    @Inject(COUNTERPARTY_FIELD_VALUES_READER)
    private readonly counterpartyValues: CounterpartyFieldValuesReader,
    @Inject(PROJECT_FIELD_USAGE_READER) private readonly projectUsage: ProjectFieldUsageReader,
    @Inject(WORKFLOW_FIELD_USAGE_READER) private readonly workflows: WorkflowFieldUsageReader,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(FIELD_BINDING_TARGET_READER) private readonly targets: FieldBindingTargetReader,
    private readonly formulaCells: FormulaCellsRepository,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
    @Optional() @Inject(RESOURCE_TYPE_READER) private readonly resourceTypes?: ResourceTypeReader,
    @Optional()
    @Inject(EMPLOYEE_FIELD_VALUES_READER)
    private readonly employeeValues?: EmployeeFieldValuesReader,
  ) {}

  async usage(definition: FieldDefinitionRow): Promise<CustomFieldUsage> {
    const bindings = bindingsOf(definition);
    const [
      taskCount,
      letterCount,
      counterpartyCount,
      projectCount,
      nodeCount,
      registryRowCount,
      resourceBookingCount,
      processForms,
      projectForms,
      registryForms,
      resourceForms,
      workflows,
      processTypes,
      projectTypes,
      nodeKinds,
      registryRefs,
      resourceTypeRefs,
      ownCells,
      typeDefaults,
      windowSlots,
    ] = await Promise.all([
      this.taskValues.countValues(definition.id),
      this.letterValues.countValues(definition.id),
      this.counterpartyValues.countValues(definition.id),
      this.projectUsage.countValues('project', definition.id),
      this.projectUsage.countValues('node', definition.id),
      this.registries ? this.registries.countRowsWithField(definition.id) : Promise.resolve(0),
      this.resourceTypes
        ? this.resourceTypes.countBookingsWithField(definition.id)
        : Promise.resolve(0),
      this.workflows.creationFormsUsingField(definition.id),
      this.projectUsage.formsUsingField(definition.id),
      this.registries ? this.registries.listFormsUsingField(definition.id) : Promise.resolve([]),
      this.resourceTypes
        ? this.resourceTypes.listFormsUsingField(definition.id)
        : Promise.resolve([]),
      this.workflows.workflowsUsingField(definition.id),
      this.catalog.typeRefs(bindings.processTypeIds),
      this.targets.projectTypes(),
      this.targets.nodeKinds(),
      this.registries && bindings.registryIds.length > 0
        ? this.registries.listRefs(bindings.registryIds)
        : Promise.resolve([]),
      this.resourceTypes && bindings.resourceTypeIds.length > 0
        ? this.resourceTypes.listRefs(bindings.resourceTypeIds)
        : Promise.resolve([]),
      this.formulaCells.countByFieldId(definition.id),
      this.formulaCells.countTypeDefaults(definition.id),
      this.workflows.formulaSlotsUsingField(definition.id),
    ]);

    const nameById = (rows: { id: string; name: string }[], ids: readonly string[]) =>
      ids
        .map((id) => rows.find((row) => row.id === id))
        .filter((row): row is { id: string; name: string } => row !== undefined)
        .map((row) => ({ id: row.id, name: row.name }));

    return {
      values: {
        task: taskCount,
        letter: letterCount,
        counterparty: counterpartyCount,
        project: projectCount,
        node: nodeCount,
        employee: 0,
        registryRow: registryRowCount,
        resourceBooking: resourceBookingCount,
      },
      forms: [
        ...processForms,
        ...projectForms,
        ...registryForms.map((f) => ({
          kind: 'registry_kind' as const,
          name: f.name,
          draft: false,
        })),
        ...resourceForms.map((f) => ({
          kind: 'resource_type' as const,
          name: f.name,
          draft: false,
        })),
      ],
      workflows,
      bindings: {
        processTypes: nameById(processTypes, bindings.processTypeIds),
        projectTypes: nameById(projectTypes, bindings.projectTypeIds),
        nodeKinds: nameById(nodeKinds, bindings.nodeKindIds),
        registries: nameById(registryRefs, bindings.registryIds),
        resourceTypes: nameById(resourceTypeRefs, bindings.resourceTypeIds),
        employeeCard: bindings.employeeCard,
      },
      companyValue: definition.companyValue !== null,
      formulas: { ownCells, typeDefaults, windowSlots },
    };
  }

  /**
   * Суммарное число записей во всех владельцах (+ глобальное значение), где в массиве
   * данного атрибута лежит > 1 элемента — защита от потери данных при сужении `multiple` (#1748).
   * Выполняется последовательно на переданном `tx`, чтобы не порождать pool-starvation под advisory-локом.
   */
  async countMultiValues(
    definition: Pick<FieldDefinitionRow, 'id' | 'companyValue'>,
    tx?: TransactionClient,
  ): Promise<number> {
    let total =
      Array.isArray(definition.companyValue?.value) && definition.companyValue.value.length > 1
        ? 1
        : 0;
    total += (await this.taskValues.countMultiValues?.(definition.id, tx)) ?? 0;
    total += (await this.letterValues.countMultiValues?.(definition.id, tx)) ?? 0;
    total += (await this.counterpartyValues.countMultiValues?.(definition.id, tx)) ?? 0;
    total += (await this.projectUsage.countMultiValues?.('project', definition.id, tx)) ?? 0;
    total += (await this.projectUsage.countMultiValues?.('node', definition.id, tx)) ?? 0;
    total += (await this.employeeValues?.countMultiValues?.(definition.id, tx)) ?? 0;
    total += (await this.registries?.countRowsWithMultiField?.(definition.id, tx)) ?? 0;
    total += (await this.resourceTypes?.countBookingsWithMultiField?.(definition.id, tx)) ?? 0;
    return total;
  }

  /**
   * Нормализует `[x] → x` и удаляет `[]` во всех таблицах-владельцах при сужении
   * `settings.multiple: true → false` в той же транзакции под advisory-локом (#1748).
   */
  async normalizeSingleValues(fieldId: string, tx: TransactionClient): Promise<void> {
    await this.taskValues.normalizeSingleValues?.(fieldId, tx);
    await this.letterValues.normalizeSingleValues?.(fieldId, tx);
    await this.counterpartyValues.normalizeSingleValues?.(fieldId, tx);
    await this.projectUsage.normalizeSingleValues?.('project', fieldId, tx);
    await this.projectUsage.normalizeSingleValues?.('node', fieldId, tx);
    await this.employeeValues?.normalizeSingleValues?.(fieldId, tx);
    await this.registries?.normalizeRowsSingleField?.(fieldId, tx);
    await this.resourceTypes?.normalizeBookingsSingleField?.(fieldId, tx);
  }
}
