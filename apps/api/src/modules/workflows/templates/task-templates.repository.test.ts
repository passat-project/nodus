import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { TaskTemplatesRepository, templateOf } from './task-templates.repository.js';

/** Шаблоны задач у типа (#436): чтение для шага «Создать задачи по
 *  шаблону», порядок в списке считает репозиторий, JSONB — по контракту. */

const TPL = '00000000-0000-4000-8000-0000000000a1';
const TYPE = '00000000-0000-4000-8000-0000000000b1';
const TITLE = { kind: 'literal', value: 'Поручение' };
const DESCRIPTION = { kind: 'literal', value: 'Текст резолюции' };

const row = (patch: Record<string, unknown> = {}) => ({
  id: TPL,
  typeId: TYPE,
  name: 'Поручение',
  title: TITLE,
  description: null,
  fields: [],
  assignee: null,
  deadline: null,
  sortOrder: 0,
  archivedAt: null,
  ...patch,
});

function harness() {
  const prisma = {
    taskTemplate: {
      findUnique: vi.fn(async () => row()),
      findMany: vi.fn(async () => [row()]),
      aggregate: vi.fn(async () => ({ _max: { sortOrder: 4 } })),
      create: vi.fn(async () => row({ sortOrder: 5 })),
      update: vi.fn(async () => row({ name: 'Новое' })),
    },
  };
  return { prisma, repository: new TaskTemplatesRepository(prisma as never) };
}

describe('TaskTemplatesRepository — чтение шаблона (#436)', () => {
  it('по id: строка по контракту; неизвестный — null', async () => {
    const { prisma, repository } = harness();

    await expect(repository.findById(TPL)).resolves.toMatchObject({ id: TPL, name: 'Поручение' });
    prisma.taskTemplate.findUnique.mockResolvedValue(null as never);
    await expect(repository.findById(TPL)).resolves.toBeNull();
  });

  it('описание шаблона читается из колонки (#463); null — описания нет', async () => {
    const { prisma, repository } = harness();
    await expect(repository.findById(TPL)).resolves.toMatchObject({ description: null });

    prisma.taskTemplate.findUnique.mockResolvedValue(row({ description: DESCRIPTION }));
    await expect(repository.findById(TPL)).resolves.toMatchObject({ description: DESCRIPTION });
  });

  it('внутри транзакции читает её клиента', async () => {
    const { repository } = harness();
    const tx = { taskTemplate: { findUnique: vi.fn(async () => row()) } };

    await repository.findById(TPL, tx as never);
    expect(tx.taskTemplate.findUnique).toHaveBeenCalledWith({ where: { id: TPL } });
  });

  it('список: живые по умолчанию, с архивом — по запросу', async () => {
    const { prisma, repository } = harness();

    await repository.list(TYPE, 'exclude');
    expect(prisma.taskTemplate.findMany).toHaveBeenCalledWith({
      where: { typeId: TYPE, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });

    await repository.list(TYPE, 'include');
    expect(prisma.taskTemplate.findMany).toHaveBeenLastCalledWith({
      where: { typeId: TYPE },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  });

  it('битая строка JSONB в списке не живёт', async () => {
    const { prisma, repository } = harness();
    prisma.taskTemplate.findMany.mockResolvedValue([row(), row({ title: { kind: 'нет' } })]);

    const templates = await repository.list(TYPE, 'exclude');
    expect(templates.map((template) => template.id)).toEqual([TPL]);
  });

  it('битая строка по контракту — 500, а не тихий null в ответе', () => {
    expect(templateOf(row())).toMatchObject({ id: TPL });
    expect(templateOf(row({ title: { kind: 'нет' } }))).toBeNull();
  });
});

describe('TaskTemplatesRepository — правки шаблона (#436)', () => {
  it('создание: порядок считает репозиторий, пустые правила — DbNull', async () => {
    const { prisma, repository } = harness();

    await repository.create({ taskTemplate: prisma.taskTemplate } as never, {
      typeId: TYPE,
      name: 'Поручение',
      title: TITLE,
      description: null,
      fields: [],
      assignee: null,
      deadline: null,
    });

    expect(prisma.taskTemplate.create).toHaveBeenCalledWith({
      data: {
        typeId: TYPE,
        name: 'Поручение',
        title: TITLE,
        description: Prisma.DbNull,
        fields: [],
        assignee: Prisma.DbNull,
        deadline: Prisma.DbNull,
        sortOrder: 5,
      },
    });
  });

  it('правка: пишутся только переданные поля', async () => {
    const { prisma, repository } = harness();

    await repository.update(TPL, { name: 'Новое' });
    expect(prisma.taskTemplate.update).toHaveBeenCalledWith({
      where: { id: TPL },
      data: { name: 'Новое' },
    });

    // «Не задано» (null) — DbNull: Prisma не принимает null в JSONB.
    await repository.update(TPL, { deadline: null });
    expect(prisma.taskTemplate.update).toHaveBeenLastCalledWith({
      where: { id: TPL },
      data: { deadline: Prisma.DbNull },
    });

    // Описание шаблона (#463): формула пишется в колонку, null — снимается.
    await repository.update(TPL, { description: DESCRIPTION });
    expect(prisma.taskTemplate.update).toHaveBeenLastCalledWith({
      where: { id: TPL },
      data: { description: DESCRIPTION },
    });
    await repository.update(TPL, { description: null });
    expect(prisma.taskTemplate.update).toHaveBeenLastCalledWith({
      where: { id: TPL },
      data: { description: Prisma.DbNull },
    });
  });

  it('удаление — архив: дата или её снятие', async () => {
    const { prisma, repository } = harness();

    await repository.setArchived(TPL, true);
    expect(prisma.taskTemplate.update).toHaveBeenCalledWith({
      where: { id: TPL },
      data: { archivedAt: expect.any(Date) as Date },
    });

    await repository.setArchived(TPL, false);
    expect(prisma.taskTemplate.update).toHaveBeenLastCalledWith({
      where: { id: TPL },
      data: { archivedAt: null },
    });
  });

  it('битая строка после правки — 500 с id строки', async () => {
    const { prisma, repository } = harness();
    prisma.taskTemplate.update.mockResolvedValue(row({ title: { kind: 'нет' } }));

    await expect(repository.update(TPL, { name: 'Новое' })).rejects.toMatchObject({
      code: ErrorCode.INTERNAL_ERROR,
      details: { id: TPL },
    });
    await expect(repository.update(TPL, { name: 'Новое' })).rejects.toBeInstanceOf(DomainException);
  });
});
