import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AbsenceScope } from './absence-access.service.js';
import { AbsencesQueryService } from './absences-query.service.js';
import type { AbsenceRecord } from './absences.repository.js';

const ME = 'me';
const ANNA = 'anna';
const BORIS = 'boris';
const SUB = 'substitute';

const ACTOR = { id: ME, email: 'me@example.test', displayName: 'Тест Тест', permissions: [] };

const record = (patch: Partial<AbsenceRecord>): AbsenceRecord => ({
  id: 'a1',
  userId: ANNA,
  type: 'vacation',
  status: 'confirmed',
  startDate: '2026-12-01',
  endDate: '2026-12-14',
  startTime: null,
  endTime: null,
  comment: null,
  substituteId: null,
  createdById: null,
  createdAt: new Date('2026-11-20T08:00:00.000Z'),
  updatedAt: new Date('2026-11-20T08:00:00.000Z'),
  ...patch,
});

const scope = (patch: Partial<AbsenceScope> = {}): AbsenceScope => ({
  actorId: ME,
  all: false,
  subordinateIds: new Set(),
  ...patch,
});

describe('AbsencesQueryService (#1097)', () => {
  const repo = { findWindow: vi.fn() };
  const access = { scopeOf: vi.fn() };
  const profiles = { findRefs: vi.fn() };
  let service: AbsencesQueryService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.scopeOf.mockResolvedValue(scope());
    profiles.findRefs.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: `Имя ${id}`, avatarUrl: null })),
    );
    service = new AbsencesQueryService(
      repo as never,
      access as never,
      profiles as never,
      { list: vi.fn().mockResolvedValue([]) } as never,
    );
  });

  it('list: срез окна целиком, курсора нет, фильтр сотрудника уходит в репозиторий', async () => {
    repo.findWindow.mockResolvedValue([record({ substituteId: SUB })]);

    const result = await service.list(
      { from: '2026-12-01', to: '2026-12-31', userId: ANNA },
      ACTOR,
    );

    expect(repo.findWindow).toHaveBeenCalledWith('2026-12-01', '2026-12-31', { userId: ANNA });
    expect(result.nextCursor).toBeNull();
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.substitute?.id).toBe(SUB);
    expect(profiles.findRefs).toHaveBeenCalledWith([SUB], undefined);
  });

  it('list без записей не ходит за именами', async () => {
    repo.findWindow.mockResolvedValue([]);
    const result = await service.list({ from: '2026-12-01', to: '2026-12-31' }, ACTOR);
    expect(result).toEqual({ items: [], nextCursor: null });
    expect(profiles.findRefs).not.toHaveBeenCalled();
  });

  it('scope: область ведения отдаётся списком подчинённых', async () => {
    access.scopeOf.mockResolvedValue(scope({ subordinateIds: new Set([ANNA, BORIS]) }));
    expect(await service.scope(ACTOR)).toEqual({ all: false, subordinateIds: [ANNA, BORIS] });
    access.scopeOf.mockResolvedValue(scope({ all: true }));
    expect(await service.scope(ACTOR)).toEqual({ all: true, subordinateIds: [] });
  });

  it('current: «сегодня» — день компании, окно — на две недели вперёд', async () => {
    repo.findWindow.mockResolvedValue([]);
    // 09.12 22:30 UTC — в Минске уже 10 декабря.
    const result = await service.current(ACTOR, new Date('2026-12-09T22:30:00.000Z'));
    expect(result.today).toBe('2026-12-10');
    expect(repo.findWindow).toHaveBeenCalledWith('2026-12-10', '2026-12-24');
  });

  it('current: из действующих главное — по приоритету причины (больничный важнее отпуска)', async () => {
    repo.findWindow.mockResolvedValue([
      record({ id: 'vac', type: 'vacation', startDate: '2026-12-01', endDate: '2026-12-14' }),
      record({ id: 'sick', type: 'sick', startDate: '2026-12-08', endDate: null }),
    ]);
    const result = await service.current(ACTOR, new Date('2026-12-10T09:00:00.000Z'));
    expect(result.items).toEqual([
      {
        userId: ANNA,
        absenceId: 'sick',
        type: 'sick',
        startDate: '2026-12-08',
        endDate: null,
        state: 'active',
        substitute: null,
      },
    ]);
  });

  it('current: на месте сегодня — показываем ближайшее предстоящее', async () => {
    repo.findWindow.mockResolvedValue([
      record({ id: 'near', userId: BORIS, startDate: '2026-12-15', endDate: '2026-12-20' }),
      record({ id: 'far', userId: BORIS, startDate: '2026-12-22', endDate: '2026-12-30' }),
    ]);
    const result = await service.current(ACTOR, new Date('2026-12-10T09:00:00.000Z'));
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ absenceId: 'near', state: 'upcoming', userId: BORIS });
  });

  it('current: план «по графику» отсутствием не считается (значков не даёт)', async () => {
    repo.findWindow.mockResolvedValue([
      record({
        id: 'plan',
        userId: BORIS,
        status: 'planned',
        startDate: '2026-12-15',
        endDate: '2026-12-20',
      }),
      record({ id: 'sick', userId: BORIS, type: 'sick', startDate: '2026-12-16', endDate: null }),
    ]);
    const result = await service.current(ACTOR, new Date('2026-12-10T09:00:00.000Z'));
    // Запланированный отпуск не делает человека отсутствующим: показываем
    // только подтверждённый больничный (он начинается позже — «уходит»).
    expect(result.items.map((item) => item.absenceId)).toEqual(['sick']);
  });

  it('history: сотрудник без прав видит только себя, кадры — всех', async () => {
    const list = vi.fn().mockResolvedValue([]);
    const withHistory = new AbsencesQueryService(
      repo as never,
      access as never,
      profiles as never,
      { list } as never,
    );
    await withHistory.history({ from: '2026-11-01', to: '2026-11-30' }, ACTOR);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ userIds: [ME] }));

    access.scopeOf.mockResolvedValue(scope({ all: true }));
    await withHistory.history({ from: '2026-11-01', to: '2026-11-30' }, ACTOR);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ userIds: undefined }));
  });

  it('current: прогул постороннему — «Другое», отделу кадров — как есть; заместитель гидратируется', async () => {
    repo.findWindow.mockResolvedValue([
      record({
        type: 'absenteeism',
        startDate: '2026-12-10',
        endDate: '2026-12-10',
        substituteId: SUB,
      }),
    ]);
    const now = new Date('2026-12-10T09:00:00.000Z');

    const forStranger = await service.current(ACTOR, now);
    expect(forStranger.items[0]).toMatchObject({ type: 'other', state: 'active' });
    expect(forStranger.items[0]?.substitute?.id).toBe(SUB);

    access.scopeOf.mockResolvedValue(scope({ all: true }));
    const forHr = await service.current(ACTOR, now);
    expect(forHr.items[0]?.type).toBe('absenteeism');
  });
});
