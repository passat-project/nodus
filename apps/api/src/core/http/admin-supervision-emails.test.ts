import { afterEach, describe, expect, it } from 'vitest';

import {
  assertSupervisionEmailManageable,
  isSupervisionEmailEnv,
  parseSupervisionEmails,
} from './admin-supervision-emails.js';
import { createEmptySecuritySlot, RequestSecurityContext } from './request-security-context.js';

/** Проверяет защиту учётных записей `ADMIN_SUPERVISION_EMAILS` от захвата обычным админом (#2018). */
describe('admin-supervision-emails (#2018)', () => {
  const prev = process.env.ADMIN_SUPERVISION_EMAILS;

  afterEach(() => {
    process.env.ADMIN_SUPERVISION_EMAILS = prev;
  });

  it('разбирает список email регистронезависимо и проверяет принадлежность', () => {
    process.env.ADMIN_SUPERVISION_EMAILS = ' Boss@Company.BY , sec@company.by ';
    expect([...parseSupervisionEmails(process.env.ADMIN_SUPERVISION_EMAILS)]).toEqual([
      'boss@company.by',
      'sec@company.by',
    ]);
    expect(isSupervisionEmailEnv('BOSS@company.by')).toBe(true);
    expect(isSupervisionEmailEnv('regular@company.by')).toBe(false);
    expect(isSupervisionEmailEnv(null)).toBe(false);
  });

  it('запрещает обычному админу (без supervision) управлять учёткой из ADMIN_SUPERVISION_EMAILS', () => {
    process.env.ADMIN_SUPERVISION_EMAILS = 'boss@company.by';

    // Обычный email — разрешён любому.
    expect(() => assertSupervisionEmailManageable('user@company.by')).not.toThrow();

    // Вне контекста или обычный админ без надзора — 403.
    expect(() => assertSupervisionEmailManageable('boss@company.by')).toThrow(/серверным надзором/);
    const regularAdminSlot = createEmptySecuritySlot();
    regularAdminSlot.userId = 'u-admin';
    regularAdminSlot.adminMode = true;
    regularAdminSlot.supervision = false;
    RequestSecurityContext.run(regularAdminSlot, () => {
      expect(() => assertSupervisionEmailManageable('boss@company.by')).toThrow(
        /серверным надзором/,
      );
    });

    // Администратор с активным серверным надзором — разрешено.
    const supervisionSlot = createEmptySecuritySlot();
    supervisionSlot.userId = 'u-boss';
    supervisionSlot.adminMode = true;
    supervisionSlot.supervision = true;
    RequestSecurityContext.run(supervisionSlot, () => {
      expect(() => assertSupervisionEmailManageable('BOSS@company.by')).not.toThrow();
    });
  });
});
