import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type CreateTaskTemplateBody, type TaskTemplate } from '@nodus/contracts';

import { TaskTemplatesService } from './task-templates.service.js';

/** Шаблоны задач у типа (#436): владелец — только живой тип задачи, шаблон
 *  правится целиком, удаление — архив. */

const TYPE = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const TX = { tx: true };

const template = (extra: Partial<TaskTemplate> = {}): TaskTemplate => ({
  id: TEMPLATE,
  typeId: TYPE,
  name: 'Задание сметчику',
  title: { kind: 'literal', value: 'Проверить смету' },
  fields: [],
  assignee: null,
  deadline: null,
  sortOrder: 0,
  archivedAt: null,
  ...extra,
});

const body = (): CreateTaskTemplateBody => ({
  name: 'Задание сметчику',
  title: { kind: 'literal', value: 'Проверить смету' },
  fields: [],
  assignee: null,
  deadline: null,
});

function setup(
  opts: {
    type?: Record<string, unknown> | null;
    template?: TaskTemplate | null;
  } = {},
) {
  const repo = {
    list: vi.fn(async () => [template()]),
    create: vi.fn(async () => template()),
    update: vi.fn(async () => template()),
    setArchived: vi.fn(async (_id: string, archived: boolean) =>
      template({ archivedAt: archived ? '2026-11-01T00:00:00.000Z' : null }),
    ),
    findById: vi.fn(async () => (opts.template === undefined ? template() : opts.template)),
  };
  const types = {
    findById: vi.fn(async () =>
      opts.type === undefined ? { id: TYPE, category: 'task', archivedAt: null } : opts.type,
    ),
  };
  const service = new TaskTemplatesService(
    { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)) } as never,
    repo as never,
    types as never,
  );
  return { service, repo, types };
}

describe('TaskTemplatesService — список (#436)', () => {
  it('живые шаблоны типа задачи', async () => {
    const { service, repo } = setup();
    await expect(service.list(TYPE, 'exclude')).resolves.toHaveLength(1);
    expect(repo.list).toHaveBeenCalledWith(TYPE, 'exclude');
  });

  it('archived=include отдаёт и архив', async () => {
    const { service, repo } = setup();
    await service.list(TYPE, 'include');
    expect(repo.list).toHaveBeenCalledWith(TYPE, 'include');
  });

  it('тип письма шаблонов не имеет — 404, репозиторий не тронут', async () => {
    const { service, repo } = setup({ type: { id: TYPE, category: 'letter', archivedAt: null } });
    await expect(service.list(TYPE, 'exclude')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.list).not.toHaveBeenCalled();
  });

  it('архивный тип и неизвестный тип — 404', async () => {
    const archived = setup({ type: { id: TYPE, category: 'task', archivedAt: new Date() } });
    await expect(archived.service.list(TYPE, 'exclude')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    const missing = setup({ type: null });
    await expect(missing.service.list(TYPE, 'exclude')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});

describe('TaskTemplatesService — создание и правка (#436)', () => {
  it('создание идёт транзакцией: тип + тело целиком', async () => {
    const { service, repo } = setup();
    const created = await service.create(TYPE, body());
    expect(created.id).toBe(TEMPLATE);
    expect(repo.create).toHaveBeenCalledWith(TX, { typeId: TYPE, ...body() });
  });

  it('создание у типа письма — 404, ничего не создаётся', async () => {
    const { service, repo } = setup({ type: { id: TYPE, category: 'letter', archivedAt: null } });
    await expect(service.create(TYPE, body())).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('правка шаблона передаёт только переданные поля', async () => {
    const { service, repo } = setup();
    await service.update(TEMPLATE, { name: 'Новое имя' });
    expect(repo.update).toHaveBeenCalledWith(TEMPLATE, { name: 'Новое имя' });
  });

  it('неизвестный шаблон — 404, репозиторий не пишет', async () => {
    const { service, repo } = setup({ template: null });
    await expect(service.update(TEMPLATE, { name: 'Новое имя' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.update).not.toHaveBeenCalled();
  });
});

describe('TaskTemplatesService — архив (#436)', () => {
  it('архив и возврат — один метод репозитория', async () => {
    const { service, repo } = setup();
    const archived = await service.setArchived(TEMPLATE, true);
    expect(archived.archivedAt).not.toBeNull();
    expect(repo.setArchived).toHaveBeenCalledWith(TEMPLATE, true);

    const restored = await service.setArchived(TEMPLATE, false);
    expect(restored.archivedAt).toBeNull();
    expect(repo.setArchived).toHaveBeenLastCalledWith(TEMPLATE, false);
  });

  it('неизвестный шаблон — 404', async () => {
    const { service, repo } = setup({ template: null });
    await expect(service.setArchived(TEMPLATE, true)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.setArchived).not.toHaveBeenCalled();
  });
});
