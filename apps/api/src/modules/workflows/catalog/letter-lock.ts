import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

/**
 * Замок каталога писем (#55, Р4/O4): пока направление заперто, его типы и
 * маршруты — только просмотр. Правка поставила бы `customizedAt` и навсегда
 * отключила ревизии каталога: заготовка маршрута перестала бы дополняться
 * вместе с задачей резолюции.
 *
 * Входящие открыты в #463 (резолюция, поручения, ознакомление); исходящие
 * остаются под замком до #464. Снятие — удаление направления из множества
 * (не «флаг»): открытие одного не должно открывать другое.
 */
export const LOCKED_LETTER_DIRECTIONS = new Set(['outgoing']);

/** Направление письма под замком (null/чужое направление — не письмо). */
export function isLetterCatalogLocked(direction: string | null | undefined): boolean {
  return direction !== null && direction !== undefined && LOCKED_LETTER_DIRECTIONS.has(direction);
}

/** 409 `PROCESS_TYPE_SYSTEM_LOCKED {reason:'letter_catalog'}` для письма. */
export function assertLetterCatalogEditable(type: {
  category: string;
  direction: string | null;
}): void {
  if (type.category === 'letter' && isLetterCatalogLocked(type.direction)) {
    throw new DomainException(
      ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED,
      'Letter catalog is locked until outgoing letters issue',
      { reason: 'letter_catalog', direction: type.direction },
    );
  }
}
