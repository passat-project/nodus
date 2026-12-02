import { describe, expect, it, vi } from 'vitest';

import { LetterWorkflowAdapter } from './letter-workflow.adapter.js';

/**
 * Люди ролей письма (#463, ADR-0026 п.2) — обратная сторона `subject().roles`:
 * держатели «требует моего действия» и источник сбора `role`. Только
 * действующие сотрудники.
 */

const LETTER = '46300000-0000-4000-8000-000000000901';
const ACTOR = '46300000-0000-4000-8000-000000000902';
const ADDRESSEE = '46300000-0000-4000-8000-000000000903';
const EXECUTOR = '46300000-0000-4000-8000-000000000904';
const READER_1 = '46300000-0000-4000-8000-000000000905';
const READER_2 = '46300000-0000-4000-8000-000000000906';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: LETTER,
    direction: 'incoming',
    createdBy: ACTOR,
    registrarId: null,
    addresseeId: null,
    executorId: null,
    resolverId: null,
    ...overrides,
  };
}

function setup(
  overrides: Record<string, unknown> = {},
  participants: { userId: string; role: string }[] = [],
) {
  const letters = {
    findDetailById: vi.fn(async (): Promise<Record<string, unknown> | null> => row(overrides)),
    participants: vi.fn(async () => participants),
  };
  const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  // Сбор отметок (#463): люди ролей читаются без раунда — порт пустой.
  const press = {
    submittableTransitionIds: vi.fn(async () => new Set<string>()),
    hasOpenRound: vi.fn(async () => false),
  };
  const adapter = new LetterWorkflowAdapter(
    letters as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    profiles as never,
    press as never,
  );
  return { adapter, letters, profiles, press };
}

describe('адаптер письма: люди ролей (#463)', () => {
  it('адресат, исполнитель письма и получатели ознакомления', async () => {
    const { adapter, profiles } = setup({ addresseeId: ADDRESSEE, executorId: EXECUTOR }, [
      { userId: READER_1, role: 'reader' },
      { userId: READER_2, role: 'reader' },
      { userId: ACTOR, role: 'observer' },
    ]);
    const people = await adapter.peopleOfRoles({} as never, LETTER, [
      'addressee',
      'executor',
      'reader',
    ]);
    expect(people).toEqual([ADDRESSEE, EXECUTOR, READER_1, READER_2]);
    expect(profiles.filterActiveUserIds).toHaveBeenCalledWith(
      [ADDRESSEE, EXECUTOR, READER_1, READER_2],
      {},
    );
  });

  it('уволенный сотрудник держателем не становится', async () => {
    const { adapter, profiles } = setup({ addresseeId: ADDRESSEE, executorId: EXECUTOR });
    profiles.filterActiveUserIds.mockResolvedValueOnce([ADDRESSEE]);
    expect(await adapter.peopleOfRoles({} as never, LETTER, ['addressee', 'executor'])).toEqual([
      ADDRESSEE,
    ]);
  });

  it('людей нет — порт активности не спрашивается; письма нет — пусто', async () => {
    const empty = setup();
    expect(await empty.adapter.peopleOfRoles({} as never, LETTER, ['reader'])).toEqual([]);
    expect(empty.profiles.filterActiveUserIds).not.toHaveBeenCalled();

    const gone = setup();
    gone.letters.findDetailById.mockResolvedValueOnce(null);
    expect(await gone.adapter.peopleOfRoles({} as never, LETTER, ['addressee'])).toEqual([]);
  });
});
