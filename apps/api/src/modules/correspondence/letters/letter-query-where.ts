import type { AuthUser, ListLettersQuery } from '@nodus/contracts';

import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import { canRegisterLetters, canViewConfidential } from '../access/letter-access.js';

/**
 * Чистые конструкторы Prisma `where`-условий для списков писем (#55, #461, #464):
 * вынесены из `LettersQueryService`, чтобы сервис оставался компактным (I5).
 */

/** Видимость незарегистрированных исходящих в реестре `box=outgoing` (#464):
 *  зарегистрированные видны всем (с учётом конфиденциальности), черновик —
 *  только автору и участникам, активное незарегистрированное — ещё и канцелярии
 *  (для конфиденциального — только после подписи или с правом view_confidential). */
export function outgoingVisibilityWhere(user: AuthUser) {
  const registrar = canRegisterLetters(user);
  const confAll = canViewConfidential(user);
  return {
    OR: [
      { registeredAt: { not: null } },
      { createdBy: user.id },
      { signedById: user.id },
      { participants: { some: { userId: user.id } } },
      ...(registrar
        ? [
            confAll
              ? { systemState: { not: 'backlog' } }
              : {
                  systemState: { not: 'backlog' },
                  OR: [{ confidential: false }, { signedById: { not: null } }],
                },
          ]
        : confAll
          ? [{ systemState: { not: 'backlog' }, confidential: true }]
          : []),
    ],
  };
}

/** Фильтр реестров: конфиденциальные — только участникам и держателям права
 *  (#461, #463, #464). Канцелярия видит подписанные незарегистрированные
 *  конфиденциальные исходящие (для регистрации). */
export function confidentialityWhere(user: AuthUser) {
  if (canViewConfidential(user)) return {};
  const registrar = canRegisterLetters(user);
  return {
    OR: [
      { confidential: false },
      { registrarId: user.id },
      { addresseeId: user.id },
      { executorId: user.id },
      { resolverId: user.id },
      { createdBy: user.id, direction: 'outgoing' },
      { signedById: user.id },
      { participants: { some: { userId: user.id } } },
      ...(registrar
        ? [
            {
              direction: 'outgoing',
              registeredAt: null,
              systemState: { not: 'backlog' },
              signedById: { not: null },
            },
          ]
        : []),
    ],
  };
}

/** Базовый фильтр по вкладке (`new` / `incoming` / `outgoing` / без `box`). */
export function boxWhere(q: ListLettersQuery) {
  const alive = { deletedAt: null };
  const registered = { registeredAt: { not: null } };
  switch (q.box) {
    case 'new':
      // «Новые» — только незарегистрированные ВХОДЯЩИЕ (#464: черновики
      // исходящих живут во вкладке «Исходящие»).
      return { ...alive, registeredAt: null, direction: 'incoming' };
    case 'incoming':
      return { ...alive, ...registered, direction: 'incoming' };
    case 'outgoing':
      return { ...alive, direction: 'outgoing' };
    default:
      return { ...alive, ...registered };
  }
}

/** Условие поиска по теме, рег. номеру, их номеру, приложенным письмам и контрагентам. */
export function buildSearchWhere(search: string, counterpartyIds: readonly string[]) {
  const needle = escapeLikePattern(search);
  return [
    {
      OR: [
        { subject: { contains: needle, mode: 'insensitive' as const } },
        { regNumber: { contains: needle, mode: 'insensitive' as const } },
        { theirNumber: { contains: needle, mode: 'insensitive' as const } },
        {
          attachedRefs: {
            some: { number: { contains: needle, mode: 'insensitive' as const } },
          },
        },
        ...(counterpartyIds.length > 0 ? [{ counterpartyId: { in: [...counterpartyIds] } }] : []),
      ],
    },
  ];
}
