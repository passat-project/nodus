import { Injectable } from '@nestjs/common';
import { taskTemplateSchema, type TaskTemplate } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

type Row = {
  id: string;
  typeId: string;
  name: string;
  title: unknown;
  fields: unknown;
  assignee: unknown;
  deadline: unknown;
  sortOrder: number;
  archivedAt: Date | null;
};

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
}
