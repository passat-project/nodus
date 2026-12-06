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
