import { Permission } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LetterChatReaderProvider } from './letter-chat-reader.provider.js';

const LETTER = '00000000-0000-4000-8000-000000000301';
const ADDRESSEE = '00000000-0000-4000-8000-000000000302';
const REGISTRAR = '00000000-0000-4000-8000-000000000303';
const COLLEAGUE = '00000000-0000-4000-8000-000000000304';
const PROJECT = '00000000-0000-4000-8000-000000000305';
const EXECUTOR = '00000000-0000-4000-8000-000000000306';
const RESOLVER = '00000000-0000-4000-8000-000000000307';

function setup(
  row: {
    addresseeId: string | null;
    registeredAt: Date | null;
    executorId?: string | null;
    resolverId?: string | null;
  } | null,
  detail: Record<string, unknown> | null = null,
  deletedAt: Date | null = null,
) {
  const letters = {
    // Prisma-строка всегда несёт deletedAt; надгробие спама чат не открывает.
    chatRoster: vi.fn(async () =>
      row ? { executorId: null, resolverId: null, ...row, deletedAt } : null,
    ),
    findDetailById: vi.fn(async () => (detail ? { ...detail, deletedAt } : null)),
    participants: vi.fn(async (): Promise<{ userId: string; role: string }[]> => []),
  };
  const provider = new LetterChatReaderProvider(letters as never);
  return { provider, letters };
}

const participant = (userId: string, role = 'participant') => ({ userId, role });

describe('состав беседы письма (#55, Р10; редизайн #56)', () => {
  it('зарегистрированное: адресат — владелец, участники — члены', async () => {
    const { provider, letters } = setup({ addresseeId: ADDRESSEE, registeredAt: new Date() });
    letters.participants.mockResolvedValue([participant(REGISTRAR)]);
    const roster = await provider.roster(LETTER);
    expect(roster).toEqual({
      ownerId: ADDRESSEE,
      members: [{ userId: REGISTRAR, muted: false }],
    });
  });

  it('незарегистрированное с участниками: владелец — создатель (первый по времени)', async () => {
    const { provider, letters } = setup({ addresseeId: null, registeredAt: null });
    // Репозиторий отдаёт по createdAt asc — создатель обсуждения первый.
    letters.participants.mockResolvedValue([participant(REGISTRAR), participant(COLLEAGUE)]);
    const roster = await provider.roster(LETTER);
    expect(roster).toEqual({
      ownerId: REGISTRAR,
      members: [
        { userId: REGISTRAR, muted: false },
        { userId: COLLEAGUE, muted: false },
      ],
    });
  });

  it('незарегистрированное без участников и без письма — null', async () => {
    expect(
      await setup({ addresseeId: null, registeredAt: null }).provider.roster(LETTER),
    ).toBeNull();
    expect(await setup(null).provider.roster(LETTER)).toBeNull();
  });

  it('зарегистрированное без адресата — null', async () => {
    expect(
      await setup({ addresseeId: null, registeredAt: new Date() }).provider.roster(LETTER),
    ).toBeNull();
  });
});

describe('состав беседы с резолюцией (#463)', () => {
  it('исполнитель письма и расписавший входят в беседу; регистратор — нет', async () => {
    const { provider, letters } = setup({
      addresseeId: ADDRESSEE,
      registeredAt: new Date(),
      executorId: EXECUTOR,
      resolverId: RESOLVER,
    });
    letters.participants.mockResolvedValue([participant(REGISTRAR)]);
    const roster = await provider.roster(LETTER);
    expect(roster).toEqual({
      ownerId: ADDRESSEE,
      members: [
        { userId: EXECUTOR, muted: false },
        { userId: RESOLVER, muted: false },
        { userId: REGISTRAR, muted: false },
      ],
    });
  });

  it('все роли участников дают членство, дубли схлопываются', async () => {
    const { provider, letters } = setup({
      addresseeId: ADDRESSEE,
      registeredAt: new Date(),
      executorId: COLLEAGUE,
      resolverId: RESOLVER,
    });
    // Один человек в нескольких ролях — в составе он один; исполнитель письма
    // не дублируется своей же строкой участника.
    letters.participants.mockResolvedValue([
      participant(COLLEAGUE, 'participant'),
      participant(COLLEAGUE, 'task'),
      participant(REGISTRAR, 'reader'),
      participant(RESOLVER, 'observer'),
    ]);
    const roster = await provider.roster(LETTER);
    expect(roster?.members).toEqual([
      { userId: COLLEAGUE, muted: false },
      { userId: RESOLVER, muted: false },
      { userId: REGISTRAR, muted: false },
    ]);
  });
});

describe('видимость чата письма (#461, Р4)', () => {
  it('конфиденциальное: участник обсуждения чат видит, посторонний — нет', async () => {
    const { provider, letters } = setup(null, {
      registeredAt: new Date('2026-10-01T08:00:00Z'),
      confidential: true,
      registrarId: REGISTRAR,
      addresseeId: ADDRESSEE,
    });
    letters.participants.mockResolvedValue([participant(COLLEAGUE)]);
    expect(await provider.canView(LETTER, { id: COLLEAGUE, permissions: [] })).toBe(true);
    expect(await provider.canView(LETTER, { id: 'stranger', permissions: [] })).toBe(false);
    expect(await provider.canView(LETTER, { id: REGISTRAR, permissions: [] })).toBe(true);
  });

  it('неконфиденциальное зарегистрированное видят все; нет письма — false', async () => {
    const open = setup(null, {
      registeredAt: new Date('2026-10-01T08:00:00Z'),
      confidential: false,
      registrarId: REGISTRAR,
      addresseeId: ADDRESSEE,
    });
    expect(await open.provider.canView(LETTER, { id: 'stranger', permissions: [] })).toBe(true);
    expect(await setup(null).provider.canView(LETTER, { id: 'stranger', permissions: [] })).toBe(
      false,
    );
  });
});

describe('надгробие спама (#461)', () => {
  it('беседа и видимость письма закрыты, как карточка (Р13)', async () => {
    const deleted = setup(
      { addresseeId: ADDRESSEE, registeredAt: new Date() },
      null,
      new Date('2026-10-30T10:00:00Z'),
    );
    expect(await deleted.provider.roster(LETTER)).toBeNull();
    const detail = setup(null, {
      registeredAt: new Date('2026-10-01T08:00:00Z'),
      confidential: false,
      registrarId: REGISTRAR,
      addresseeId: ADDRESSEE,
    });
    // canView читает findDetailById (надгробие — false).
    expect(await detail.provider.canView(LETTER, { id: 'stranger', permissions: [] })).toBe(true);
  });
});

describe('поиск бесед писем по названию (#956)', () => {
  it('делегирует поиск id писем репозиторию', async () => {
    const letters = { findIdsBySearch: vi.fn(async () => [LETTER]) };
    const provider = new LetterChatReaderProvider(letters as never);
    await expect(provider.searchIds('Смета', 200)).resolves.toEqual([LETTER]);
    expect(letters.findIdsBySearch).toHaveBeenCalledWith('Смета', 200);
  });
});

describe('проект письма для канала записи (#634)', () => {
  it('делегирует чтение project_id репозиторию', async () => {
    const letters = { projectIdOf: vi.fn(async () => PROJECT) };
    const provider = new LetterChatReaderProvider(letters as never);
    await expect(provider.projectIdOf(LETTER)).resolves.toBe(PROJECT);
    expect(letters.projectIdOf).toHaveBeenCalledWith(LETTER);
  });

  it('письмо без проекта — null', async () => {
    const letters = { projectIdOf: vi.fn(async () => null) };
    const provider = new LetterChatReaderProvider(letters as never);
    await expect(provider.projectIdOf(LETTER)).resolves.toBeNull();
  });
});

describe('наблюдатели беседы письма и право приглашения (#440)', () => {
  const OBSERVER = '00000000-0000-4000-8000-000000000308';
  const AUTHOR = '00000000-0000-4000-8000-000000000309';

  it('чистый observer входит с muted: true; при совмещении с participant или executor — muted: false', async () => {
    const { provider, letters } = setup({
      addresseeId: ADDRESSEE,
      registeredAt: new Date('2026-10-01T08:00:00Z'),
      executorId: EXECUTOR,
      resolverId: null,
    });
    letters.participants.mockResolvedValue([
      participant(OBSERVER, 'observer'),
      participant(COLLEAGUE, 'observer'),
      participant(COLLEAGUE, 'participant'),
      participant(REGISTRAR, 'participant'),
      participant(REGISTRAR, 'observer'),
      participant(EXECUTOR, 'observer'),
    ]);

    expect((await provider.roster(LETTER))?.members).toEqual([
      { userId: EXECUTOR, muted: false },
      { userId: OBSERVER, muted: true },
      { userId: COLLEAGUE, muted: false },
      { userId: REGISTRAR, muted: false },
    ]);
  });

  it('canInviteObservers: обычное, конфиденциальное, черновик и удалённое письмо', async () => {
    const u = (id: string, permissions: Permission[] = []) => ({ id, permissions });
    const base = {
      direction: 'incoming',
      systemState: 'active',
      registeredAt: new Date('2026-10-01T08:00:00Z'),
      confidential: false,
      registrarId: REGISTRAR,
      addresseeId: ADDRESSEE,
      executorId: EXECUTOR,
      resolverId: RESOLVER,
    };

    // Отсутствующее и удалённое письмо — false.
    expect(await setup(null).provider.canInviteObservers(LETTER, u(ADDRESSEE))).toBe(false);
    const deleted = setup(null, base, new Date('2026-10-02T08:00:00Z'));
    expect(await deleted.provider.canInviteObservers(LETTER, u(ADDRESSEE))).toBe(false);

    // Обычное зарегистрированное: ответственные и канцелярия могут, посторонний — нет.
    const regular = setup(null, base);
    expect(await regular.provider.canInviteObservers(LETTER, u(ADDRESSEE))).toBe(true);
    expect(await regular.provider.canInviteObservers(LETTER, u(EXECUTOR))).toBe(true);
    expect(
      await regular.provider.canInviteObservers(
        LETTER,
        u(REGISTRAR, [Permission.CORRESPONDENCE_REGISTER]),
      ),
    ).toBe(true);
    expect(await regular.provider.canInviteObservers(LETTER, u(COLLEAGUE))).toBe(false);

    // Конфиденциальное: участник обсуждения видит письмо, но не приглашает;
    // канцелярия без view_confidential не видит и не приглашает.
    const secret = setup(null, { ...base, confidential: true });
    secret.letters.participants.mockResolvedValue([participant(COLLEAGUE, 'participant')]);
    expect(await secret.provider.canInviteObservers(LETTER, u(COLLEAGUE))).toBe(false);
    expect(
      await secret.provider.canInviteObservers(
        LETTER,
        u(REGISTRAR, [Permission.CORRESPONDENCE_REGISTER]),
      ),
    ).toBe(false);
    expect(
      await secret.provider.canInviteObservers(
        LETTER,
        u('u-conf', [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]),
      ),
    ).toBe(true);
    expect(await secret.provider.canInviteObservers(LETTER, u(RESOLVER))).toBe(true);

    // Черновик исходящего: автор может, приглашённый participant и канцелярия — нет.
    const draft = setup(null, {
      direction: 'outgoing',
      systemState: 'backlog',
      createdBy: AUTHOR,
      registeredAt: null,
      confidential: false,
      registrarId: null,
      addresseeId: null,
      executorId: null,
      resolverId: null,
      signedById: null,
    });
    draft.letters.participants.mockResolvedValue([participant(COLLEAGUE, 'participant')]);
    expect(await draft.provider.canInviteObservers(LETTER, u(AUTHOR))).toBe(true);
    expect(await draft.provider.canInviteObservers(LETTER, u(COLLEAGUE))).toBe(false);
    expect(
      await draft.provider.canInviteObservers(
        LETTER,
        u(REGISTRAR, [Permission.CORRESPONDENCE_REGISTER]),
      ),
    ).toBe(false);
  });
});

describe('батчи приватности писем для хранилища (#1709)', () => {
  it('letterPrivacyStates дедуплицирует id и возвращает карту состояний', async () => {
    const regAt = new Date('2026-12-01T08:00:00Z');
    const letters = {
      visibilityRows: vi.fn(async () => [
        {
          id: LETTER,
          confidential: false,
          registeredAt: regAt,
          deletedAt: null,
          projectId: PROJECT,
        },
      ]),
    };
    const provider = new LetterChatReaderProvider(letters as never);
    const tx = { marker: 'tx' } as never;

    expect(await provider.letterPrivacyStates([], tx)).toEqual(new Map());
    expect(letters.visibilityRows).not.toHaveBeenCalled();

    const states = await provider.letterPrivacyStates([LETTER, LETTER], tx);
    expect(letters.visibilityRows).toHaveBeenCalledWith([LETTER], tx);
    expect(states.get(LETTER)).toEqual({
      confidential: false,
      registeredAt: regAt,
      deletedAt: null,
      projectId: PROJECT,
    });
  });
});
