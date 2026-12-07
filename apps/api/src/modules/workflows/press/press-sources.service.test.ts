import { describe, expect, it, vi } from 'vitest';

import { PressSourcesService } from './press-sources.service.js';

/** Источники сбора в движке (#434, #463): порядок и дедупликация общие,
 *  роли/атрибуты/видимость — за хостом категории, «Сотрудники» и «Все
 *  сотрудники» движок разворачивает сам (профили — core-порт). */

const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'creator',
  systemState: 'active',
};

function service(hostOverrides: Record<string, unknown> = {}) {
  const host = {
    record: vi.fn(async () => RECORD),
    sourcePeople: vi.fn(async (_tx, _record, source: { kind: string }) => {
      if (source.kind === 'employees' || source.kind === 'all_employees') return null;
      if (source.kind === 'coexecutors') return ['co1', 'co2'];
      if (source.kind === 'role') return ['assignee', 'co2'];
      return ['u2', 'u1'];
    }),
    visibleOnly: vi.fn(async (_tx, _record, ids: string[]) => ids),
    ...hostOverrides,
  };
  const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
  const users = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
    listActiveIds: vi.fn(async () => ['u1', 'u2', 'creator']),
  };
  const sources = new PressSourcesService(hosts as never, users as never);
  return { sources, host, users, hosts };
}

const config = (sources: unknown[], excludeAuthor = true) =>
  ({ sources, quorum: { kind: 'all' }, order: 'parallel', excludeAuthor }) as never;

describe('PressSourcesService (#434)', () => {
  it('источники хоста сохраняют порядок, автор исключается', async () => {
    const { sources, host } = service();
    await expect(
      sources.resolve({} as never, 'task', 't1', config([{ kind: 'coexecutors' }])),
    ).resolves.toEqual([
      { userId: 'co1', order: 0 },
      { userId: 'co2', order: 1 },
    ]);
    expect(host.sourcePeople).toHaveBeenCalledWith(expect.anything(), RECORD, {
      kind: 'coexecutors',
    });
  });

  it('роль хоста и исключение автора', async () => {
    const { sources } = service({ record: vi.fn(async () => ({ ...RECORD, creatorId: 'co1' })) });
    await expect(
      sources.resolve(
        {} as never,
        'task',
        't1',
        config([{ kind: 'role', roles: ['assignee', 'coexecutor'] }]),
      ),
    ).resolves.toEqual([
      { userId: 'assignee', order: 0 },
      { userId: 'co2', order: 1 },
    ]);
  });

  it('дубликаты источников схлопываются по первому вхождению', async () => {
    const { sources } = service({
      sourcePeople: vi.fn(async (_tx, _record, source: { kind: string }) =>
        source.kind === 'coexecutors' ? ['u2', 'u1'] : ['u1', 'u3'],
      ),
    });
    await expect(
      sources.resolve(
        {} as never,
        'task',
        't1',
        config([{ kind: 'coexecutors' }, { kind: 'role', roles: ['assignee'] }], false),
      ),
    ).resolves.toEqual([
      { userId: 'u2', order: 0 },
      { userId: 'u1', order: 1 },
      { userId: 'u3', order: 2 },
    ]);
  });

  it('«Все сотрудники» — штат движка, видимость режет хост', async () => {
    const { sources, users, host } = service({
      visibleOnly: vi.fn(async (_tx, _record, ids: string[]) => ids.filter((id) => id !== 'u1')),
    });
    await expect(
      sources.resolve({} as never, 'task', 't1', config([{ kind: 'all_employees' }], false)),
    ).resolves.toEqual([
      { userId: 'u2', order: 0 },
      { userId: 'creator', order: 1 },
    ]);
    expect(users.listActiveIds).toHaveBeenCalled();
    expect(host.visibleOnly).toHaveBeenCalledWith(expect.anything(), RECORD, [
      'u1',
      'u2',
      'creator',
    ]);
  });

  it('конкретные сотрудники сохраняют порядок источника (очередь)', async () => {
    const { sources, users } = service();
    users.filterActiveUserIds.mockImplementation(async (ids: string[]) => [...ids].reverse());
    await expect(
      sources.resolve(
        {} as never,
        'task',
        't1',
        config([{ kind: 'employees', userIds: ['u2', 'u1'] }]),
      ),
    ).resolves.toEqual([
      { userId: 'u2', order: 0 },
      { userId: 'u1', order: 1 },
    ]);
  });

  it('записи нет — 404 (раунд не на что вешать)', async () => {
    const { sources } = service({ record: vi.fn(async () => null) });
    await expect(
      sources.resolve({} as never, 'task', 't1', config([{ kind: 'coexecutors' }])),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
