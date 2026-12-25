import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { buildTypingLabel } from './typing-label.js';

const ME = 'user-me';
const CONVERSATION = {
  type: 'group' as const,
  membersPreview: [
    { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
    { id: 'u2', displayName: 'Петров Пётр Петрович', avatarUrl: null },
    { id: 'u3', displayName: 'Сидоров Сидор Сидорович', avatarUrl: null },
    { id: ME, displayName: 'Я Сам', avatarUrl: null },
  ],
};

const now = 1_000_000;

function entries(...users: string[]): Record<string, number> {
  return Object.fromEntries(users.map((id) => [id, now + 1_000]));
}

describe('buildTypingLabel (#1838)', () => {
  it('1 печатающий: группа — имя без отчества, direct — без имени', () => {
    expect(buildTypingLabel(entries('u1'), { conversation: CONVERSATION, meId: ME, now })).toBe(
      `Иванов Иван ${ui.chat.typing}`,
    );
    expect(
      buildTypingLabel(entries('u1'), {
        conversation: { ...CONVERSATION, type: 'direct' },
        meId: ME,
        now,
      }),
    ).toBe(ui.chat.typing);
  });

  it('2 печатающих: «Имя1 и Имя2 печатают…»', () => {
    expect(
      buildTypingLabel(entries('u1', 'u2'), { conversation: CONVERSATION, meId: ME, now }),
    ).toBe(`Иванов Иван ${ui.chat.andConjunction} Петров Пётр ${ui.chat.typingMany}`);
  });

  it('3 и более печатающих — только число и глагол', () => {
    expect(
      buildTypingLabel(entries('u1', 'u2', 'u3'), { conversation: CONVERSATION, meId: ME, now }),
    ).toBe(`3 ${ui.chat.typingMany}`);
    expect(
      buildTypingLabel(entries('u1', 'u2', 'u3', 'u4', 'u5'), {
        conversation: CONVERSATION,
        meId: ME,
        now,
      }),
    ).toBe(`5 ${ui.chat.typingMany}`);
  });

  it('тред: те же правила с «в обсуждении…»', () => {
    expect(
      buildTypingLabel(entries('u1'), {
        conversation: CONVERSATION,
        meId: ME,
        thread: true,
        now,
      }),
    ).toBe(`Иванов Иван ${ui.chat.typingThread}`);
    expect(
      buildTypingLabel(entries('u1', 'u2'), {
        conversation: CONVERSATION,
        meId: ME,
        thread: true,
        now,
      }),
    ).toBe(`Иванов Иван ${ui.chat.andConjunction} Петров Пётр ${ui.chat.typingThreadMany}`);
    expect(
      buildTypingLabel(entries('u1', 'u2', 'u3'), {
        conversation: CONVERSATION,
        meId: ME,
        thread: true,
        now,
      }),
    ).toBe(`3 ${ui.chat.typingThreadMany}`);
  });

  it('неизвестное имя — отображение по количеству', () => {
    expect(buildTypingLabel(entries('u404'), { conversation: CONVERSATION, meId: ME, now })).toBe(
      ui.chat.typing,
    );
    expect(
      buildTypingLabel(entries('u1', 'u404'), { conversation: CONVERSATION, meId: ME, now }),
    ).toBe(`2 ${ui.chat.typingMany}`);
    expect(
      buildTypingLabel(entries('u1', 'u404'), {
        conversation: CONVERSATION,
        meId: ME,
        thread: true,
        now,
      }),
    ).toBe(`2 ${ui.chat.typingThreadMany}`);
  });

  it('свой ввод и просроченные записи отфильтровываются', () => {
    expect(buildTypingLabel(undefined, { conversation: CONVERSATION, meId: ME, now })).toBeNull();
    expect(buildTypingLabel(entries(ME), { conversation: CONVERSATION, meId: ME, now })).toBeNull();
    expect(
      buildTypingLabel({ u1: now - 1 }, { conversation: CONVERSATION, meId: ME, now }),
    ).toBeNull();
    expect(
      buildTypingLabel({ u1: now - 1, u2: now + 1 }, { conversation: CONVERSATION, meId: ME, now }),
    ).toBe(`Петров Пётр ${ui.chat.typing}`);
  });
});
