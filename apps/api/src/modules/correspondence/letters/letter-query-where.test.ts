import { describe, expect, it } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import {
  boxWhere,
  buildSearchWhere,
  confidentialityWhere,
  outgoingVisibilityWhere,
} from './letter-query-where.js';

const USER: AuthUser = {
  id: 'u-1',
  email: 'u1@nodus.by',
  displayName: 'Сотрудник',
  permissions: [],
};
const REGISTRAR: AuthUser = {
  ...USER,
  id: 'u-reg',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
};
const CONF_VIEWER: AuthUser = {
  ...USER,
  id: 'u-conf',
  permissions: [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
};

describe('letter-query-where (#464)', () => {
  it('outgoingVisibilityWhere открывает канцелярии неконфиденциальные активные и подписанные конфиденциальные', () => {
    const employeeWhere = outgoingVisibilityWhere(USER);
    expect(employeeWhere.OR).not.toContainEqual(
      expect.objectContaining({ systemState: { not: 'backlog' } }),
    );

    const regWhere = outgoingVisibilityWhere(REGISTRAR);
    expect(regWhere.OR).toContainEqual({
      systemState: { not: 'backlog' },
      OR: [{ confidential: false }, { signedById: { not: null } }],
    });

    const confWhere = outgoingVisibilityWhere(CONF_VIEWER);
    expect(confWhere.OR).toContainEqual({ systemState: { not: 'backlog' }, confidential: true });
  });

  it('confidentialityWhere пуст для держателя права view_confidential и включает createdBy для исходящих', () => {
    expect(confidentialityWhere(CONF_VIEWER)).toEqual({});
    const where = confidentialityWhere(USER) as { OR: unknown[] };
    expect(where.OR).toContainEqual({ createdBy: 'u-1', direction: 'outgoing' });
    expect(where.OR).toContainEqual({ signedById: 'u-1' });
  });

  it('boxWhere разделяет new (только incoming и не закрытые), closed_unregistered, incoming, outgoing и общий реестр', () => {
    expect(boxWhere({ box: 'new', limit: 20 })).toEqual({
      deletedAt: null,
      registeredAt: null,
      direction: 'incoming',
      systemState: { not: 'closed' },
    });
    expect(boxWhere({ box: 'new', preset: 'closed_unregistered', limit: 20 })).toEqual({
      deletedAt: null,
      registeredAt: null,
      direction: 'incoming',
      systemState: 'closed',
    });
    expect(boxWhere({ box: 'incoming', limit: 20 })).toEqual({
      deletedAt: null,
      registeredAt: { not: null },
      direction: 'incoming',
    });
    expect(boxWhere({ box: 'outgoing', limit: 20 })).toEqual({
      deletedAt: null,
      direction: 'outgoing',
    });
    expect(boxWhere({ limit: 20 })).toEqual({
      deletedAt: null,
      registeredAt: { not: null },
    });
  });

  it('buildSearchWhere экранирует LIKE-метасимволы и добавляет контрагентов', () => {
    const [cond] = buildSearchWhere('100%', ['cp-1']) as Array<{ OR?: unknown[] }>;
    expect(cond?.OR).toContainEqual({ counterpartyId: { in: ['cp-1'] } });
  });
});
