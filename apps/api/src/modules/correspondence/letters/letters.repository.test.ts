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

describe('LettersRepository.findIdsBySearch (#956, #1964)', () => {
  it('ищет живые письма умным SQL с экранированием LIKE, ё↔е и снятием дефисов', async () => {
    const $queryRaw = vi.fn(async (...args: unknown[]) => {
      expect(args.length).toBe(1);
      return [{ id: 'letter-1' }];
    });
    const repo = new LettersRepository({ $queryRaw } as never);

    await expect(repo.findIdsBySearch('Вх-100% Семёнов', 200)).resolves.toEqual(['letter-1']);
    const sqlArg = $queryRaw.mock.calls[0]?.[0] as { sql: string; values: unknown[] };
    expect(sqlArg.sql).toContain('deleted_at IS NULL');
    expect(sqlArg.sql).toContain("replace(lower(COALESCE(reg_number, '')), 'ё', 'е') LIKE");
    expect(sqlArg.sql).toContain("ESCAPE '\\'");
    expect(sqlArg.values).toContain('%вх-100\\%%');
    expect(sqlArg.values).toContain('%вх100%');
    expect(sqlArg.values).toContain('%семенов%');
    expect(sqlArg.values).toContain(200);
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

describe('LettersRepository.bodyPdfBacklog', () => {
  it('читает кандидатов строго из таблиц модуля без JOIN file_objects, с mail_body_pdf_issue = false и LIMIT', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      { letter_id: 'letter-1', body_file_id: 'file-1' },
      { letter_id: 'letter-2', body_file_id: 'file-2' },
    ]);
    const repo = new LettersRepository({ $queryRaw: queryRaw } as never);

    await expect(repo.bodyPdfBacklog()).resolves.toEqual([
      { letterId: 'letter-1', bodyFileId: 'file-1' },
      { letterId: 'letter-2', bodyFileId: 'file-2' },
    ]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [sqlStrings, ...values] = queryRaw.mock.calls[0] as [readonly string[], ...unknown[]];
    const sql = sqlStrings.join('?');
    expect(sql).not.toContain('file_objects');
    expect(sql).toContain('l.mail_body_pdf_issue = false');
    expect(sql).toContain('LIMIT ?');
    expect(values).toEqual([500]);
  });
});
