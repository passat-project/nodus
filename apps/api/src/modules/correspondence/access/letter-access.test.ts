import { Permission } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import {
  canInviteLetterParticipants,
  canViewConfidential,
  canViewLetter,
  letterAccessOf,
} from './letter-access.js';

const REGISTRAR = { id: 'u1', permissions: [Permission.CORRESPONDENCE_REGISTER] };
const EMPLOYEE = { id: 'u2', permissions: [] as string[] };
const CONFIDENTIAL_READER = {
  id: 'u5',
  permissions: [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
};
const REGISTERED = {
  registeredAt: new Date('2026-10-01T08:00:00.000Z'),
  systemState: 'active',
  addresseeId: 'u2',
  registrarId: 'u1',
  executorId: null,
  resolverId: null,
  confidential: false,
};
const NEW = {
  registeredAt: null,
  systemState: 'backlog',
  addresseeId: null,
  registrarId: null,
  executorId: null,
  resolverId: null,
  confidential: false,
};
const SECRET = {
  registeredAt: new Date('2026-10-01T08:00:00.000Z'),
  systemState: 'active',
  addresseeId: 'u3',
  registrarId: 'u1',
  executorId: null,
  resolverId: null,
  confidential: true,
};

describe('видимость письма (#55, Р7)', () => {
  it('зарегистрированное видят все, незарегистрированное — только канцелярия', () => {
    expect(canViewLetter(EMPLOYEE, REGISTERED)).toBe(true);
    expect(canViewLetter(EMPLOYEE, NEW)).toBe(false);
    expect(canViewLetter(REGISTRAR, NEW)).toBe(true);
  });
});

describe('конфиденциальное письмо (#461, Р4, В3)', () => {
  it('видят регистратор, адресат, участники и держатель права — прочим 404', () => {
    expect(canViewLetter(REGISTRAR, SECRET)).toBe(true);
    expect(canViewLetter({ id: 'u3', permissions: [] }, SECRET)).toBe(true);
    expect(canViewLetter({ id: 'u4', permissions: [] }, SECRET, new Set(['u4']))).toBe(true);
    expect(canViewLetter(EMPLOYEE, SECRET)).toBe(false);
    // Администратор без отдельного права — тоже не видит (В3).
    expect(canViewLetter({ id: 'admin', permissions: [Permission.CORE_ADMIN] }, SECRET)).toBe(
      false,
    );
    expect(canViewConfidential(CONFIDENTIAL_READER)).toBe(true);
    expect(canViewLetter(CONFIDENTIAL_READER, SECRET)).toBe(true);
  });

  it('«Присоединиться» к конфиденциальному — регистратор ЭТОГО письма или право', () => {
    // Прочая канцелярия письма не видит — 404; регистратор может.
    expect(letterAccessOf(REGISTRAR, SECRET, false).canJoin).toBe(true);
    expect(
      letterAccessOf({ id: 'u7', permissions: [Permission.CORRESPONDENCE_REGISTER] }, SECRET, false)
        .canJoin,
    ).toBe(false);
    expect(letterAccessOf(CONFIDENTIAL_READER, SECRET, false).canJoin).toBe(true);
    // Участнику присоединяться незачем.
    expect(letterAccessOf({ id: 'u3', permissions: [] }, SECRET, false).canJoin).toBe(false);
  });
});

describe('резолюция письма (#463): круг видимости конфиденциального', () => {
  const RESOLVED = { ...SECRET, executorId: 'u6', resolverId: 'u7' };

  it('исполнитель письма и расписавший видят конфиденциальное', () => {
    expect(canViewLetter({ id: 'u6', permissions: [] }, RESOLVED)).toBe(true);
    expect(canViewLetter({ id: 'u7', permissions: [] }, RESOLVED)).toBe(true);
  });

  it('чужой не видит — прочая канцелярия без участия тоже', () => {
    expect(canViewLetter(EMPLOYEE, RESOLVED)).toBe(false);
    expect(
      canViewLetter({ id: 'u8', permissions: [Permission.CORRESPONDENCE_REGISTER] }, RESOLVED),
    ).toBe(false);
  });

  it('участник любой роли — reader (ознакомление) и task (поручение) — видит', () => {
    // Роль не сужает видимость: строка любой роли даёт участие (видимость —
    // по составу, а не по роли).
    const members = new Set(
      [
        { userId: 'u9', role: 'reader' },
        { userId: 'u10', role: 'task' },
      ].map((row) => row.userId),
    );
    expect(canViewLetter({ id: 'u9', permissions: [] }, RESOLVED, members)).toBe(true);
    expect(canViewLetter({ id: 'u10', permissions: [] }, RESOLVED, members)).toBe(true);
  });
});

describe('права карточки письма (#55, Р11/Р12/Р10; редизайн #56)', () => {
  it('канцелярия правит и зарегистрированное, и «Новое»; спам — только из «Нового»', () => {
    expect(letterAccessOf(REGISTRAR, REGISTERED, false)).toMatchObject({
      canEdit: true,
      canDeleteSpam: false,
      canJoin: true,
    });
    expect(letterAccessOf(REGISTRAR, NEW, false)).toMatchObject({
      canEdit: true,
      canDeleteSpam: true,
      // «Начать обсуждение» незарегистрированного — тоже канцелярия.
      canJoin: true,
    });
  });

  it('сотрудник не правит и не начинает обсуждение «Нового»', () => {
    expect(letterAccessOf(EMPLOYEE, REGISTERED, false)).toMatchObject({
      canEdit: false,
      canDeleteSpam: false,
      canJoin: false,
      isParticipant: true,
    });
    expect(letterAccessOf(EMPLOYEE, NEW, false)).toMatchObject({
      canEdit: false,
      canJoin: false,
      isParticipant: false,
    });
    expect(letterAccessOf(REGISTRAR, { ...REGISTERED, addresseeId: 'u9' }, true)).toMatchObject({
      canJoin: false,
      isParticipant: true,
    });
  });

  it('закрытое незарегистрированное не удаляется как спам', () => {
    expect(letterAccessOf(REGISTRAR, { ...NEW, systemState: 'closed' }, false).canDeleteSpam).toBe(
      false,
    );
  });
});

describe('видимость и права исходящих писем (#464 security)', () => {
  const OUT_DRAFT = {
    direction: 'outgoing',
    createdBy: 'u-author',
    registeredAt: null,
    systemState: 'backlog',
    addresseeId: null,
    registrarId: null,
    executorId: null,
    resolverId: null,
    signedById: null,
    confidential: false,
  };
  const OUT_CONF_ACTIVE = {
    ...OUT_DRAFT,
    systemState: 'active',
    confidential: true,
  };

  it('черновик исходящего видит только автор и участники — канцелярия и view_confidential не видят', () => {
    expect(canViewLetter({ id: 'u-author', permissions: [] }, OUT_DRAFT)).toBe(true);
    expect(canViewLetter(EMPLOYEE, OUT_DRAFT, new Set(['u2']))).toBe(true);
    expect(canViewLetter(REGISTRAR, OUT_DRAFT)).toBe(false);
    expect(canViewLetter(CONFIDENTIAL_READER, OUT_DRAFT)).toBe(false);
    // Правка черновика — только автор/участник обсуждения, не канцелярия со стороны.
    expect(letterAccessOf(REGISTRAR, OUT_DRAFT, false, false).canEdit).toBe(false);
    expect(
      letterAccessOf({ id: 'u-author', permissions: [] }, OUT_DRAFT, true, true),
    ).toMatchObject({ canEdit: true, canEditFiles: true, canInvite: true });
  });

  it('конфиденциальное незарегистрированное исходящее: канцелярия видит только после подписи', () => {
    expect(canViewLetter(REGISTRAR, OUT_CONF_ACTIVE)).toBe(false);
    expect(canViewLetter(CONFIDENTIAL_READER, OUT_CONF_ACTIVE)).toBe(true);
    expect(canViewLetter(REGISTRAR, { ...OUT_CONF_ACTIVE, signedById: 'u-dir' })).toBe(true);
  });
});

describe('матрица приглашения участников и наблюдателей (#440)', () => {
  /** Зарегистрированное обычное входящее с адресатом, расписавшим и исполнителем. */
  const REG_INCOMING = {
    ...REGISTERED,
    direction: 'incoming',
    addresseeId: 'u-addr',
    resolverId: 'u-res',
    executorId: 'u-exec',
    confidential: false,
  };
  /** Зарегистрированное конфиденциальное входящее с адресатом, расписавшим и исполнителем. */
  const CONF_INCOMING = {
    ...REG_INCOMING,
    confidential: true,
  };
  /** Черновик исходящего письма до регистрации. */
  const OUT_DRAFT = {
    direction: 'outgoing',
    createdBy: 'u-author',
    registeredAt: null,
    systemState: 'backlog',
    addresseeId: null,
    executorId: null,
    resolverId: null,
    confidential: false,
  };
  /** Зарегистрированное обычное исходящее письмо. */
  const OUT_REGISTERED = {
    ...OUT_DRAFT,
    registeredAt: new Date('2026-10-01T08:00:00.000Z'),
    systemState: 'active',
  };

  it("role='participant': только канцелярия и автор черновика исходящего", () => {
    expect(canInviteLetterParticipants(REGISTRAR, REG_INCOMING, 'participant')).toBe(true);
    expect(
      canInviteLetterParticipants({ id: 'u-addr', permissions: [] }, REG_INCOMING, 'participant'),
    ).toBe(false);
    expect(
      canInviteLetterParticipants({ id: 'u-res', permissions: [] }, REG_INCOMING, 'participant'),
    ).toBe(false);
    expect(
      canInviteLetterParticipants({ id: 'u-exec', permissions: [] }, REG_INCOMING, 'participant'),
    ).toBe(false);
    expect(canInviteLetterParticipants(EMPLOYEE, REG_INCOMING, 'participant')).toBe(false);

    // Черновик исходящего: только автор может приглашать, посторонний регистратор — нет.
    expect(
      canInviteLetterParticipants({ id: 'u-author', permissions: [] }, OUT_DRAFT, 'participant'),
    ).toBe(true);
    expect(canInviteLetterParticipants(REGISTRAR, OUT_DRAFT, 'participant')).toBe(false);
    expect(canInviteLetterParticipants(EMPLOYEE, OUT_DRAFT, 'participant')).toBe(false);
    // Конфиденциальное письмо: регистратор ЭТОГО письма может, сторонний регистратор без view_confidential — нет.
    expect(canInviteLetterParticipants(REGISTRAR, CONF_INCOMING, 'participant')).toBe(true);
    expect(
      canInviteLetterParticipants(
        { id: 'u-other-reg', permissions: [Permission.CORRESPONDENCE_REGISTER] },
        { ...CONF_INCOMING, registrarId: 'u-reg' },
        'participant',
      ),
    ).toBe(false);
    expect(
      canInviteLetterParticipants(
        { id: 'u-reg', permissions: [Permission.CORRESPONDENCE_REGISTER] },
        { ...CONF_INCOMING, registrarId: 'u-reg' },
        'participant',
      ),
    ).toBe(true);
    expect(
      canInviteLetterParticipants(
        {
          id: 'u-conf-reg',
          permissions: [
            Permission.CORRESPONDENCE_REGISTER,
            Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
          ],
        },
        CONF_INCOMING,
        'participant',
      ),
    ).toBe(true);
    // После выхода из черновика автор уже не приглашает полных участников.
    expect(
      canInviteLetterParticipants(
        { id: 'u-author', permissions: [] },
        OUT_REGISTERED,
        'participant',
      ),
    ).toBe(false);
  });

  it("role='observer' на незарегистрированном: только канцелярия и автор черновика", () => {
    expect(canInviteLetterParticipants(REGISTRAR, NEW, 'observer')).toBe(true);
    expect(canInviteLetterParticipants(EMPLOYEE, NEW, 'observer')).toBe(false);
    expect(
      canInviteLetterParticipants({ id: 'u-author', permissions: [] }, OUT_DRAFT, 'observer'),
    ).toBe(true);
    expect(canInviteLetterParticipants(REGISTRAR, OUT_DRAFT, 'observer')).toBe(false);
    expect(canInviteLetterParticipants(EMPLOYEE, OUT_DRAFT, 'observer')).toBe(false);
    // Незарегистрированное исходящее уже на регистрации (не черновик) — автор не может.
    expect(
      canInviteLetterParticipants(
        { id: 'u-author', permissions: [] },
        { ...OUT_DRAFT, systemState: 'active' },
        'observer',
      ),
    ).toBe(false);
  });

  it("role='observer' на зарегистрированном обычном: ответственные, автор исходящего и канцелярия", () => {
    expect(
      canInviteLetterParticipants({ id: 'u-addr', permissions: [] }, REG_INCOMING, 'observer'),
    ).toBe(true);
    expect(
      canInviteLetterParticipants({ id: 'u-res', permissions: [] }, REG_INCOMING, 'observer'),
    ).toBe(true);
    expect(
      canInviteLetterParticipants({ id: 'u-exec', permissions: [] }, REG_INCOMING, 'observer'),
    ).toBe(true);
    expect(
      canInviteLetterParticipants({ id: 'u-author', permissions: [] }, OUT_REGISTERED, 'observer'),
    ).toBe(true);
    expect(canInviteLetterParticipants(REGISTRAR, REG_INCOMING, 'observer')).toBe(true);
    expect(canInviteLetterParticipants(EMPLOYEE, REG_INCOMING, 'observer')).toBe(false);
  });

  it("role='observer' на зарегистрированном конфиденциальном: ответственные/view_confidential — true, канцелярия без права — false", () => {
    expect(
      canInviteLetterParticipants({ id: 'u-addr', permissions: [] }, CONF_INCOMING, 'observer'),
    ).toBe(true);
    expect(
      canInviteLetterParticipants({ id: 'u-res', permissions: [] }, CONF_INCOMING, 'observer'),
    ).toBe(true);
    expect(
      canInviteLetterParticipants({ id: 'u-exec', permissions: [] }, CONF_INCOMING, 'observer'),
    ).toBe(true);
    expect(canInviteLetterParticipants(CONFIDENTIAL_READER, CONF_INCOMING, 'observer')).toBe(true);
    expect(canInviteLetterParticipants(REGISTRAR, CONF_INCOMING, 'observer')).toBe(false);
    expect(canInviteLetterParticipants(EMPLOYEE, CONF_INCOMING, 'observer')).toBe(false);
  });
});
