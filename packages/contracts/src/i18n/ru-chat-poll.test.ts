import { describe, expect, it } from 'vitest';

import { pollStrings } from './ru-chat-poll.js';

describe('строки опроса (#1121): склонения и подписи', () => {
  it('голоса: формы для 1, 2, 5, 11, 21', () => {
    expect(pollStrings.votes(1)).toBe('1 голос');
    expect(pollStrings.votes(2)).toBe('2 голоса');
    expect(pollStrings.votes(5)).toBe('5 голосов');
    expect(pollStrings.votes(11)).toBe('11 голосов');
    expect(pollStrings.votes(21)).toBe('21 голос');
    expect(pollStrings.votes(111)).toBe('111 голосов');
  });

  it('подписи срока и числа проголосовавших', () => {
    expect(pollStrings.closesAt('02.12.2026 18:00')).toBe('До 02.12.2026 18:00');
    expect(pollStrings.votedCount(3)).toBe('Проголосовали 3');
    expect(pollStrings.viewVotes(3)).toBe('Посмотреть голоса (3)');
  });
});
