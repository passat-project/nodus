import { Injectable } from '@nestjs/common';
import type {
  CreateTaskTemplateBody,
  TaskTemplate,
  UpdateTaskTemplateBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ProcessTypesRepository } from '../types/process-types.repository.js';
import { TaskTemplatesRepository } from './task-templates.repository.js';

/**
 * Шаблоны задач у типа (#436, ADR-0037 п.6): раздел «Шаблоны» настройки
 * типа задачи. Шаблон читают шаги «Создать задачи по шаблону»; правка —
 * право `workflow.manage` (гвард контроллера), как у настройки типа.
 *
 * Владелец — только тип задачи и только живой: шаблона у типа письма не
 * существует, а архивный тип вне употребления (как основа копии типа —
 * 404, а не раскрытие архива). Удаление шаблона — архив: на него
 * ссылаются кнопки и ветки схем, и ссылка должна пережить удаление.
 */
@Injectable()
export class TaskTemplatesService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: TaskTemplatesRepository,
    private readonly types: ProcessTypesRepository,
  ) {}

  async list(typeId: string, archived: 'exclude' | 'include'): Promise<TaskTemplate[]> {
    await this.taskTypeOf(typeId);
    return this.repo.list(typeId, archived);
  }

  /** Живые шаблоны всех живых типов задач (для настройки шагов действий папок, #865). */
  listAllLive(): Promise<TaskTemplate[]> {
    return this.repo.listAllLive();
  }

  async create(typeId: string, body: CreateTaskTemplateBody): Promise<TaskTemplate> {
    await this.taskTypeOf(typeId);
    // Порядок показа считается в транзакции вместе с вставкой: два шаблона
    // подряд не получают один `sortOrder`.
    return this.txRunner.run((tx) => this.repo.create(tx, { typeId, ...body }));
  }

  async update(id: string, body: UpdateTaskTemplateBody): Promise<TaskTemplate> {
    await this.templateOf(id);
    return this.repo.update(id, body);
  }

  async setArchived(id: string, archived: boolean): Promise<TaskTemplate> {
    await this.templateOf(id);
    return this.repo.setArchived(id, archived);
  }

  private async taskTypeOf(typeId: string): Promise<void> {
    const type = await this.types.findById(typeId);
    if (!type || type.category !== 'task' || type.archivedAt) {
      throw DomainException.notFound('Task process type not found');
    }
  }

  private async templateOf(id: string): Promise<TaskTemplate> {
    const template = await this.repo.findById(id);
    if (!template) throw DomainException.notFound('Task template not found');
    return template;
  }
}
