import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  Permission,
  type CreateTaskTemplateBody,
  type TaskTemplate,
  type UpdateTaskTemplateBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { ProcessTypesRepository } from '../types/process-types.repository.js';
import { TaskTemplatesRepository } from './task-templates.repository.js';
import { filterAllowedTaskTemplatesForEditor } from './template-access.helper.js';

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
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly membership?: RoleMembershipReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly customFields?: CustomFieldRegistry,
  ) {}

  async list(typeId: string, archived: 'exclude' | 'include'): Promise<TaskTemplate[]> {
    await this.taskTypeOf(typeId);
    return this.repo.list(typeId, archived);
  }

  /**
   * Живые шаблоны живых типов задач (#865): для редактора без `workflow.manage`
   * (например, `project.setup.manage`) фильтруются по `view`+`create` на тип задачи
   * и правам на реестры в формулах шаблона (без утечки скрытых типов/реестров).
   */
  async listAllLive(actor?: ProjectActor): Promise<TaskTemplate[]> {
    const all = await this.repo.listAllLive();
    if (!actor) return all;
    // Fail-closed: без порта ролей не раскрываем шаблоны задач редактору без `workflow.manage`.
    if (!this.membership) {
      return actor.permissions.includes(Permission.WORKFLOW_MANAGE) ? all : [];
    }
    return filterAllowedTaskTemplatesForEditor(
      {
        types: this.types,
        membership: this.membership,
        registries: this.registries,
        customFields: this.customFields,
      },
      all,
      actor,
    );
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
