import { Injectable } from '@nestjs/common';
import { ErrorCode, taskTemplateSchema, type TaskTemplate } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';

type Row = {
  id: string;
  typeId: string;
  name: string;
  title: unknown;
  description: unknown;
  fields: unknown;
  assignee: unknown;
  deadline: unknown;
  sortOrder: number;
  archivedAt: Date | null;
};

/** Поля шаблона, которые пишет правка (тело уже проверено схемой контракта). */
export interface TaskTemplateWrite {
  name?: string;
  title?: unknown;
  description?: unknown;
  fields?: unknown;
  assignee?: unknown;
  deadline?: unknown;
}

/** Новый шаблон: остальные поля тела обязательны, описание необязательно
 *  (#463) — нет в теле, значит описания нет. */
export interface TaskTemplateCreate extends Required<Omit<TaskTemplateWrite, 'description'>> {
  description?: unknown;
}

/** JSONB шаблона → контракт; битая строка не исполняется (null). */
export function templateOf(row: Row): TaskTemplate | null {
  const parsed = taskTemplateSchema.safeParse({
    ...row,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  });
  return parsed.success ? parsed.data : null;
}

/** Шаблоны задач у типа (#436): чтение для исполнителя шагов и CRUD. */
@Injectable()
export class TaskTemplatesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string, tx?: TransactionClient): Promise<TaskTemplate | null> {
    const row = await (tx ?? this.prisma).taskTemplate.findUnique({ where: { id } });
    return row ? templateOf(row) : null;
  }

  /** Шаблоны типа по порядку показа: живые (по умолчанию) или с архивом.
   *  Битая строка (JSONB не по контракту) в списке не живёт: исполнитель
   *  шага её всё равно отвергнет. */
  async list(typeId: string, archived: 'exclude' | 'include'): Promise<TaskTemplate[]> {
    const rows = await this.prisma.taskTemplate.findMany({
      where: { typeId, ...(archived === 'include' ? {} : { archivedAt: null }) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(templateOf).filter((template): template is TaskTemplate => template !== null);
  }

  /** Все живые шаблоны живых типов задач (для выбора в настройке действий папок, #865). */
  async listAllLive(): Promise<TaskTemplate[]> {
    const rows = await this.prisma.taskTemplate.findMany({
      where: { archivedAt: null, type: { category: 'task', archivedAt: null } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(templateOf).filter((template): template is TaskTemplate => template !== null);
  }

  /** Новый шаблон — в конец списка типа: порядок считает репозиторий, чтобы
   *  клиенту не приходилось угадывать `sortOrder`. */
  async create(
    tx: TransactionClient,
    data: { typeId: string } & TaskTemplateCreate,
  ): Promise<TaskTemplate> {
    const last = await tx.taskTemplate.aggregate({
      where: { typeId: data.typeId },
      _max: { sortOrder: true },
    });
    const row = await tx.taskTemplate.create({
      data: {
        typeId: data.typeId,
        name: data.name,
        title: data.title as Prisma.InputJsonValue,
        description: jsonOf(data.description),
        fields: data.fields as Prisma.InputJsonValue,
        assignee: jsonOf(data.assignee),
        deadline: jsonOf(data.deadline),
        sortOrder: (last._max.sortOrder ?? -1) + 1,
      },
    });
    return parsed(row);
  }

  async update(id: string, data: TaskTemplateWrite, tx?: TransactionClient): Promise<TaskTemplate> {
    const row = await (tx ?? this.prisma).taskTemplate.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.title !== undefined ? { title: data.title as Prisma.InputJsonValue } : {}),
        ...(data.description !== undefined ? { description: jsonOf(data.description) } : {}),
        ...(data.fields !== undefined ? { fields: data.fields as Prisma.InputJsonValue } : {}),
        ...(data.assignee !== undefined ? { assignee: jsonOf(data.assignee) } : {}),
        ...(data.deadline !== undefined ? { deadline: jsonOf(data.deadline) } : {}),
      },
    });
    return parsed(row);
  }

  /** Удаление шаблона — архив: на него ссылаются кнопки и ветки. */
  async setArchived(id: string, archived: boolean, tx?: TransactionClient): Promise<TaskTemplate> {
    const row = await (tx ?? this.prisma).taskTemplate.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
    });
    return parsed(row);
  }
}

/** JSONB-поле шаблона: «не задано» — `DbNull` (Prisma не принимает `null`). */
function jsonOf(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue);
}

/** Строка шаблона по контракту: битая — 500, а не тихий `null` в ответе. */
function parsed(row: Row): TaskTemplate {
  const template = templateOf(row);
  if (!template) {
    throw new DomainException(ErrorCode.INTERNAL_ERROR, 'Task template row is invalid', {
      id: row.id,
    });
  }
  return template;
}
