import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { DirectoryDashboardProvider } from './directory-dashboard.provider.js';

const viewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Сотрудник',
  permissions: [Permission.DIRECTORY_READ],
};

const restrictedViewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'guest@nodus.local',
  displayName: 'Подрядчик',
  permissions: [],
};

/** Фабрика провайдера справочника с изолированными моками Prisma и подписанных URL. */
function makeProvider(overrides?: {
  userCount?: ReturnType<typeof vi.fn>;
  userGroupBy?: ReturnType<typeof vi.fn>;
  userFindMany?: ReturnType<typeof vi.fn>;
  departmentFindMany?: ReturnType<typeof vi.fn>;
}) {
  const prisma = {
    user: {
      count: overrides?.userCount ?? vi.fn().mockResolvedValue(0),
      groupBy: overrides?.userGroupBy ?? vi.fn().mockResolvedValue([]),
      findMany: overrides?.userFindMany ?? vi.fn().mockResolvedValue([]),
    },
    department: {
      findMany: overrides?.departmentFindMany ?? vi.fn().mockResolvedValue([]),
    },
  } as unknown as PrismaService;
  const signedUrls = {
    fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?sig=ok`),
  } as unknown as SignedUrlService;
  return { provider: new DirectoryDashboardProvider(prisma, signedUrls), prisma };
}

/** Юнит-тесты BI-провайдера `directory` (#1201): штат, удалённые, отделы и дни рождения без года (#342). */
describe('DirectoryDashboardProvider (#1201)', () => {
  it('всегда доступен (ядровой модуль без фичефлага)', async () => {
    const { provider } = makeProvider();
    expect(await provider.isAvailable()).toBe(true);
  });

  it('возвращает no_access без права directory.read и не обращается к БД (S1A-10)', async () => {
    const userCount = vi.fn().mockResolvedValue(170);
    const { provider } = makeProvider({ userCount });

    const res = await provider.execute(
      { kind: 'birthdays', daysAhead: 14, limit: 8 },
      restrictedViewer,
    );

    expect(res.status).toBe('no_access');
    expect(res.data).toBeNull();
    expect(userCount).not.toHaveBeenCalled();
  });

  it('считает активный штат и удалённых сотрудников', async () => {
    const userCount = vi.fn().mockResolvedValueOnce(170).mockResolvedValueOnce(14);
    const { provider } = makeProvider({ userCount });

    const active = await provider.execute(
      { kind: 'kpi', source: 'directory', metric: 'employees_active', period: '30d' },
      viewer,
    );
    const remote = await provider.execute(
      { kind: 'kpi', source: 'directory', metric: 'employees_remote', period: '30d' },
      viewer,
    );

    expect(active.status).toBe('ok');
    expect(active.data).toMatchObject({ kind: 'kpi', value: 170 });
    expect(remote.status).toBe('ok');
    expect(remote.data).toMatchObject({ kind: 'kpi', value: 14 });
    expect(userCount).toHaveBeenNthCalledWith(1, { where: { status: 'active' } });
    expect(userCount).toHaveBeenNthCalledWith(2, { where: { status: 'active', isRemote: true } });
  });

  it('строит график и рейтинг по подразделениям, включая сотрудников без отдела', async () => {
    const userGroupBy = vi.fn().mockResolvedValue([
      { departmentId: 'd-1', _count: { _all: 42 } },
      { departmentId: null, _count: { _all: 5 } },
    ]);
    const departmentFindMany = vi
      .fn()
      .mockResolvedValue([{ id: 'd-1', name: 'Конструкторский отдел' }]);
    const { provider } = makeProvider({ userGroupBy, departmentFindMany });

    const chart = await provider.execute(
      { kind: 'chart', source: 'directory', metric: 'employees_by_department', period: '30d' },
      viewer,
    );
    const board = await provider.execute(
      {
        kind: 'leaderboard',
        source: 'directory',
        metric: 'employees_by_department',
        period: '30d',
        limit: 5,
      },
      viewer,
    );

    expect(chart.data).toMatchObject({
      kind: 'chart',
      total: 47,
      points: [
        { key: 'd-1', label: 'Конструкторский отдел', value: 42 },
        { key: 'no-department', label: 'Без подразделения', value: 5 },
      ],
    });
    expect(board.data).toMatchObject({
      kind: 'leaderboard',
      unit: 'чел.',
      rows: [
        {
          id: 'd-1',
          label: 'Конструкторский отдел',
          value: 42,
          linkTo: '/employees?view=structure',
        },
        { id: 'no-department', label: 'Без подразделения', value: 5 },
      ],
    });
  });

  it('отдаёт ближайшие дни рождения без раскрытия года рождения (#342) и сортирует по близости', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-02T10:00:00.000Z') });
    const userFindMany = vi.fn().mockResolvedValue([
      {
        id: 'u1',
        displayName: 'Ян Петров',
        avatarFileId: 'f-1',
        birthDate: new Date('1987-12-02T00:00:00Z'),
      },
      {
        id: 'u2',
        displayName: 'Анна Иванова',
        avatarFileId: null,
        birthDate: new Date('1994-12-05T00:00:00Z'),
      },
      {
        id: 'u3',
        displayName: 'Далеко Сидоров',
        avatarFileId: null,
        birthDate: new Date('1980-06-15T00:00:00Z'),
      },
    ]);
    const { provider } = makeProvider({ userFindMany });

    const res = await provider.execute({ kind: 'birthdays', daysAhead: 14, limit: 8 }, viewer);
    vi.useRealTimers();

    expect(res.status).toBe('ok');
    expect(res.data).toMatchObject({
      kind: 'birthdays',
      items: [
        {
          user: {
            id: 'u1',
            displayName: 'Ян Петров',
            avatarUrl: '/api/v1/files/f-1/content?sig=ok',
          },
          date: '2026-12-02',
          isToday: true,
        },
        {
          user: { id: 'u2', displayName: 'Анна Иванова', avatarUrl: null },
          date: '2026-12-05',
          isToday: false,
        },
      ],
    });
    expect(JSON.stringify(res)).not.toContain('1987');
    expect(JSON.stringify(res)).not.toContain('1994');
  });

  it('возвращает empty для неподдерживаемой комбинации вида/метрики', async () => {
    const { provider } = makeProvider();
    const res = await provider.execute(
      { kind: 'kpi', source: 'directory', metric: 'tasks_active', period: '30d' },
      viewer,
    );
    expect(res.status).toBe('empty');
    expect(res.data).toBeNull();
  });
});
