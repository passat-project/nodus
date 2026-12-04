import { describe, expect, it, vi } from 'vitest';

import { LetterHoldersRepository } from './letter-holders.repository.js';

/** Держатели «требует моего действия» (#463, ADR-0026 п.2): дифф набора. */

const LETTER = '46300000-0000-4000-8000-000000000501';

function setup(existing: string[] = []) {
  const tx = {
    letterActionHolder: {
      findMany: vi.fn(async () => existing.map((userId) => ({ userId }))),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  return { repo: new LetterHoldersRepository({} as never), tx };
}

describe('LetterHoldersRepository.replaceHolders (#463)', () => {
  it('пишет дифф: лишние уходят, недостающие приходят', async () => {
    const { repo, tx } = setup(['old', 'kept']);
    const diff = await repo.replaceHolders(tx as never, LETTER, ['kept', 'new']);
    expect(diff).toEqual({ added: ['new'], removed: ['old'] });
    expect(tx.letterActionHolder.deleteMany).toHaveBeenCalledWith({
      where: { letterId: LETTER, userId: { in: ['old'] } },
    });
    expect(tx.letterActionHolder.createMany).toHaveBeenCalledWith({
      data: [{ letterId: LETTER, userId: 'new' }],
      skipDuplicates: true,
    });
  });

  it('набор не изменился — ни одной записи', async () => {
    const { repo, tx } = setup(['a', 'b']);
    const diff = await repo.replaceHolders(tx as never, LETTER, ['b', 'a']);
    expect(diff).toEqual({ added: [], removed: [] });
    expect(tx.letterActionHolder.deleteMany).not.toHaveBeenCalled();
    expect(tx.letterActionHolder.createMany).not.toHaveBeenCalled();
  });

  it('дубли входа схлопываются; пустой набор очищает держателей', async () => {
    const { repo, tx } = setup(['a']);
    expect(await repo.replaceHolders(tx as never, LETTER, ['a', 'a'])).toEqual({
      added: [],
      removed: [],
    });
    const cleared = await repo.replaceHolders(tx as never, LETTER, []);
    expect(cleared).toEqual({ added: [], removed: ['a'] });
    expect(tx.letterActionHolder.createMany).not.toHaveBeenCalled();
  });
});

describe('LetterHoldersRepository.holdersOf (#463)', () => {
  it('собирает держателей пачкой по письмам; пустой вход — без запроса', async () => {
    const findMany = vi.fn(async () => [
      { letterId: 'l1', userId: 'u1' },
      { letterId: 'l1', userId: 'u2' },
      { letterId: 'l2', userId: 'u1' },
    ]);
    const repo = new LetterHoldersRepository({ letterActionHolder: { findMany } } as never);
    const holders = await repo.holdersOf(['l1', 'l2']);
    expect(holders.get('l1')).toEqual(['u1', 'u2']);
    expect(holders.get('l2')).toEqual(['u1']);
    expect(holders.get('l3')).toBeUndefined();

    await expect(repo.holdersOf([])).resolves.toEqual(new Map());
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
