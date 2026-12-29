import { DomainException } from '../errors/domain-exception.js';
import { RequestSecurityContext } from './request-security-context.js';

/**
 * Разбирает список email-адресов серверного надзора из `ADMIN_SUPERVISION_EMAILS` (#2018).
 * Все адреса приводятся к нижнему регистру без ведущих/хвостовых пробелов.
 */
export function parseSupervisionEmails(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );
}

/**
 * Проверяет по текущему `process.env.ADMIN_SUPERVISION_EMAILS`, относится ли `email`
 * к учётным записям с серверным надзором (#2018). Используется в модулях без прямой
 * зависимости от `AuthModule` (`directory`, `views`).
 */
export function isSupervisionEmailEnv(email: string | undefined | null): boolean {
  if (!email) return false;
  return parseSupervisionEmails(process.env.ADMIN_SUPERVISION_EMAILS).has(
    email.trim().toLowerCase(),
  );
}

/**
 * Защищает учётные записи из `ADMIN_SUPERVISION_EMAILS` от захвата обычным
 * администратором (#2018): сбрасывать пароль, создавать/приглашать или активировать
 * такую учётную запись может только администратор с активным серверным надзором.
 */
export function assertSupervisionEmailManageable(email: string | undefined | null): void {
  if (!isSupervisionEmailEnv(email)) return;
  const ctx = RequestSecurityContext.current();
  if (ctx?.adminMode === true && ctx.supervision === true) return;
  throw DomainException.forbidden(
    'Управлять учётной записью с серверным надзором может только администратор с правом серверного надзора',
  );
}
