import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, type CustomFieldValue } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type {
  StepExecutor,
  StepFieldValues,
  WorkflowStepTarget,
} from '../../../core/ports/workflow-step-target.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectValuesWriter } from '../project-values.writer.js';

/**
 * Цели шагов кнопок для проекта и папки дерева (#634, ADR-0037 п.6): движок
 * шагов меняет записи через порт `WorkflowStepTarget`, не зная таблиц
 * владельца (I3). Реализации находит `WorkflowStepTargetRegistry` по
 * `static readonly stepRecordKind` (тот же приём, что адаптер маршрута по
 * `workflowCategory`).
 *
 * Шаг пишет ОТ ИМЕНИ СИСТЕМЫ: права нажавшего на запись не проверяются, но
 * правила данных действуют — атрибут не у типа проекта/вида папки,
 * неактивный сотрудник и формульная ячейка отвергаются `DomainException`
 * реестра (нажатие откатывается целиком). Значения пишет штатный писатель:
 * замок строки (папки — структуры), слияние по ключам и события хоста — как
 * у обычной правки.
 */
@Injectable()
export class ProjectStepTarget implements WorkflowStepTarget {
  static readonly stepRecordKind = 'project' as const;
  readonly recordKind = 'project' as const;

  constructor(
    private readonly writer: ProjectValuesWriter,
    @Inject(FORMULA_CELLS) private readonly formulaCells: Pick<FormulaCells, 'lockedFieldIds'>,
  ) {}

  async writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void> {
    // Срока и приоритета у проекта нет: шаг с таким полем — ошибка настройки,
    // а не тихий пропуск (каталог шагов общий для всех записей).
    assertNoDeadlinePriority(values, 'Project');
    const customFields = values.customFields ?? {};
    if (Object.keys(customFields).length === 0) return;
    // Формульная ячейка руками не пишется (#632/#660): шаг пишет от имени
    // системы, но результат формулы ему не принадлежит — 422, как у PATCH.
    await assertCellsWritable(
      this.formulaCells,
      tx,
      'project',
      recordId,
      Object.keys(customFields),
    );
    for (const [fieldId, value] of Object.entries(customFields)) {
      await this.writer.writeProject(
        tx,
        by.actorId,
        recordId,
        fieldId,
        value as CustomFieldValue | null,
      );
    }
  }
}

/** Папка дерева проекта: те же значения атрибутов, место — вид папки. */
@Injectable()
export class NodeStepTarget implements WorkflowStepTarget {
  static readonly stepRecordKind = 'node' as const;
  readonly recordKind = 'node' as const;

  constructor(
    private readonly writer: ProjectValuesWriter,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly formulaCells: Pick<FormulaCells, 'lockedFieldIds'>,
  ) {}

  async writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void> {
    assertNoDeadlinePriority(values, 'Folder');
    const customFields = values.customFields ?? {};
    if (Object.keys(customFields).length === 0) return;
    // Писатель папки адресуется парой «проект + узел»: проект читаем по
    // узлу, отсутствующий узел — нечего писать (как `writeNode` → false).
    const node = await this.nodes.findById(recordId, tx);
    if (!node) return;
    await assertCellsWritable(this.formulaCells, tx, 'node', recordId, Object.keys(customFields));
    for (const [fieldId, value] of Object.entries(customFields)) {
      await this.writer.writeNode(
        tx,
        by.actorId,
        node.projectId,
        recordId,
        fieldId,
        value as CustomFieldValue | null,
      );
    }
  }
}

/** Срока и приоритета у проектов/папок нет — шаг с таким полем отвергается. */
function assertNoDeadlinePriority(values: StepFieldValues, label: string): void {
  if (values.deadline === undefined && values.priority === undefined) return;
  throw new DomainException(ErrorCode.VALIDATION_FAILED, `${label} has no deadline/priority`);
}

/** Формульная ячейка шагом не пишется (#632/#660): та же 422
 *  `FORMULA_CELL_LOCKED`, что у обычной правки проекта/папки. */
async function assertCellsWritable(
  formulaCells: Pick<FormulaCells, 'lockedFieldIds'>,
  tx: TransactionClient,
  hostKind: 'project' | 'node',
  hostId: string,
  fieldIds: readonly string[],
): Promise<void> {
  const locked = await formulaCells.lockedFieldIds(tx, hostKind, hostId, fieldIds);
  if (locked.size === 0) return;
  throw new DomainException(
    ErrorCode.FORMULA_CELL_LOCKED,
    'Formula cell value is computed by its formula',
    { fields: [...locked] },
    422,
  );
}
