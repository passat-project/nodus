import { describe, expect, it, vi } from 'vitest';

import { LettersRepository } from './letters.repository.js';

/** #582: уборка ключа удалённого атрибута из `letters.custom_fields`. */

const FIELD = '58200000-0000-4000-8000-000000000001';

function makeRepo() {
  const prisma = { $executeRaw: vi.fn() };
  const repo = new LettersRepository(prisma as never);
  return { repo, prisma };
}

describe('LettersRepository.removeCustomFieldValues (#582)', () => {
  it('чистит пачками, пока есть строки; возвращает общее число', async () => {
    const { repo, prisma } = makeRepo();
    prisma.$executeRaw.mockResolvedValueOnce(2).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    expect(await repo.removeCustomFieldValues(FIELD)).toBe(3);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it('значений нет — один запрос и 0', async () => {
    const { repo, prisma } = makeRepo();
    prisma.$executeRaw.mockResolvedValue(0);
    expect(await repo.removeCustomFieldValues(FIELD)).toBe(0);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe('LettersRepository.findIdsBySearch (#956)', () => {
  it('ищет живые письма по номеру/теме, экранирует LIKE-метасимволы', async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 'letter-1' }]);
    const repo = new LettersRepository({ letter: { findMany } } as never);

    await expect(repo.findIdsBySearch('100%', 200)).resolves.toEqual(['letter-1']);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          OR: [
            { regNumber: { contains: '100\\%', mode: 'insensitive' } },
            { subject: { contains: '100\\%', mode: 'insensitive' } },
          ],
        },
        take: 200,
      }),
    );
  });
});

describe('LettersRepository.participantsOf (#463)', () => {
  it('схлопывает пару письмо+сотрудник: несколько ролей — одна запись', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { letterId: 'l1', userId: 'u1' },
      { letterId: 'l1', userId: 'u1' },
      { letterId: 'l1', userId: 'u2' },
      { letterId: 'l2', userId: 'u1' },
    ]);
    const repo = new LettersRepository({ letterParticipant: { findMany } } as never);

    await expect(repo.participantsOf(['l1', 'l2'])).resolves.toEqual([
      { letterId: 'l1', userId: 'u1' },
      { letterId: 'l1', userId: 'u2' },
      { letterId: 'l2', userId: 'u1' },
    ]);
  });

  it('писем нет — запрос не нужен', async () => {
    const findMany = vi.fn();
    const repo = new LettersRepository({ letterParticipant: { findMany } } as never);

    await expect(repo.participantsOf([])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('LettersRepository.replaceParticipants (#463)', () => {
  const LETTER = '46300000-0000-4000-8000-000000000001';

  function makeTx(existing: readonly string[]) {
    const findMany = vi.fn(async () => existing.map((userId) => ({ userId })));
    const deleteMany = vi.fn(async () => ({ count: 0 }));
    const createMany = vi.fn(async () => ({ count: 0 }));
    const tx = { letterParticipant: { findMany, deleteMany, createMany } };
    return { tx, findMany, deleteMany, createMany };
  }

  it('дифф роли: лишние удаляются, недостающие вставляются, дубли входа схлопнуты', async () => {
    const { tx, deleteMany, createMany } = makeTx(['u1', 'u2']);
    const repo = new LettersRepository({} as never);

    await expect(
      repo.replaceParticipants(tx as never, LETTER, 'task', ['u2', 'u3', 'u3']),
    ).resolves.toEqual({ added: ['u3'], removed: ['u1'] });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { letterId: LETTER, role: 'task', userId: { in: ['u1'] } },
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [{ letterId: LETTER, userId: 'u3', role: 'task' }],
      skipDuplicates: true,
    });
  });

  it('состав не изменился — записи не трогаются', async () => {
    const { tx, deleteMany, createMany } = makeTx(['u1', 'u2']);
    const repo = new LettersRepository({} as never);

    await expect(
      repo.replaceParticipants(tx as never, LETTER, 'reader', ['u2', 'u1']),
    ).resolves.toEqual({ added: [], removed: [] });
    expect(deleteMany).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
  });

  it('пустой набор снимает всю роль', async () => {
    const { tx, deleteMany, createMany } = makeTx(['u1', 'u2']);
    const repo = new LettersRepository({} as never);

    await expect(repo.replaceParticipants(tx as never, LETTER, 'observer', [])).resolves.toEqual({
      added: [],
      removed: ['u1', 'u2'],
    });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { letterId: LETTER, role: 'observer', userId: { in: ['u1', 'u2'] } },
    });
    expect(createMany).not.toHaveBeenCalled();
  });
});

describe('LettersRepository.projectIdOf (#634)', () => {
  const PROJECT = '63400000-0000-4000-8000-000000000001';

  it('живое письмо отдаёт project_id', async () => {
    const findUnique = vi.fn().mockResolvedValue({ projectId: PROJECT, deletedAt: null });
    const repo = new LettersRepository({ letter: { findUnique } } as never);

    await expect(repo.projectIdOf('letter-1')).resolves.toBe(PROJECT);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'letter-1' },
      select: { projectId: true, deletedAt: true },
    });
  });

  it('надгробие и отсутствующее письмо — null (канала нет)', async () => {
    const deleted = vi.fn().mockResolvedValue({ projectId: PROJECT, deletedAt: new Date() });
    await expect(
      new LettersRepository({ letter: { findUnique: deleted } } as never).projectIdOf('letter-1'),
    ).resolves.toBeNull();
    const missing = vi.fn().mockResolvedValue(null);
    await expect(
      new LettersRepository({ letter: { findUnique: missing } } as never).projectIdOf('letter-1'),
    ).resolves.toBeNull();
  });
});
