// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { MESSAGE_TEXT_MAX_LENGTH } from '@nodus/contracts';

import {
  MESSAGE_TEXT_COUNTER_FROM,
  MESSAGE_TEXT_LIMIT,
  messageLimitState,
} from './composer-submit.js';

/** Превалидация лимита 16 000: счётчик у черты, блокировка с понятным
 *  сообщением — текст не теряется (сервер 422 не наступает).
 *  Границы по контрактной семантике MESSAGE_TEXT_MAX_LENGTH. */

describe('messageLimitState', () => {
  it('далеко от лимита — без счётчика', () => {
    expect(messageLimitState(100)).toEqual({ over: false, counter: null });
    expect(messageLimitState(MESSAGE_TEXT_COUNTER_FROM)).toEqual({ over: false, counter: null });
  });

  it('у черты (15501..16000) — счётчик «N / 16000», не заблокировано', () => {
    expect(messageLimitState(15501)).toEqual({ over: false, counter: '15501 / 16000' });
    expect(messageLimitState(16000)).toEqual({ over: false, counter: '16000 / 16000' });
  });

  it('превышение (16001+) — заблокировано, счётчик виден', () => {
    expect(messageLimitState(16001)).toEqual({ over: true, counter: '16001 / 16000' });
    expect(messageLimitState(25000)).toEqual({ over: true, counter: '25000 / 16000' });
  });

  it('константа лимита соответствует контракту', () => {
    expect(MESSAGE_TEXT_LIMIT).toBe(16000);
    expect(MESSAGE_TEXT_LIMIT).toBe(MESSAGE_TEXT_MAX_LENGTH);
  });
});
