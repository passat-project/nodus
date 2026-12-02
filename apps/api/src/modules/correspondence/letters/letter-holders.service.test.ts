import { describe, expect, it, vi } from 'vitest';

import { LetterHoldersService } from './letter-holders.service.js';

/** Пересчёт держателей письма (#463, ADR-0026 п.2): движок решает, модуль пишет. */

const LETTER = '46300000-0000-4000-8000-000000000601';
const USER = '46300000-0000-4000-8000-000000000602';
const TX = { id: 'tx' };

function setup(letter: { deletedAt: Date | null } | null = { deletedAt: null }) {
  const letters = { findDetailById: vi.fn(async () => letter) };
  const holders = {
    replaceHolders: vi.fn(async () => ({ added: [USER], removed: [] as string[] })),
  };
  const engine = { awaiting: vi.fn(async () => [USER]) };
  const service = new LetterHoldersService(letters as never, holders as never, engine as never);
  return { service, letters, holders, engine };
}

describe('LetterHoldersService.recompute (#463)', () => {
  it('зовёт awaiting движка и пишет дифф', async () => {
    const kit = setup();
    expect(await kit.service.recompute(TX as never, LETTER)).toEqual({
      added: [USER],
      removed: [],
    });
    expect(kit.engine.awaiting).toHaveBeenCalledWith(TX, LETTER, 'letter');
    expect(kit.holders.replaceHolders).toHaveBeenCalledWith(TX, LETTER, [USER]);
  });

  it('удалённое письмо держателей не имеет — очистка без движка', async () => {
    const kit = setup({ deletedAt: new Date('2026-12-07T00:00:00Z') });
    await kit.service.recompute(TX as never, LETTER);
    expect(kit.engine.awaiting).not.toHaveBeenCalled();
    expect(kit.holders.replaceHolders).toHaveBeenCalledWith(TX, LETTER, []);
  });

  it('письма нет — таблицу не трогаем', async () => {
    const kit = setup(null);
    expect(await kit.service.recompute(TX as never, LETTER)).toEqual({ added: [], removed: [] });
    expect(kit.engine.awaiting).not.toHaveBeenCalled();
    expect(kit.holders.replaceHolders).not.toHaveBeenCalled();
  });
});
