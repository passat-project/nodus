import { describe, expect, it } from 'vitest';

import { chatMessageBlockSchema } from './chat-block.schemas.js';
import { sendMessageBodySchema } from './chat.schemas.js';
import { pollCreateSchema, pollOptionAddSchema, pollVoteBodySchema } from './poll.schemas.js';

const validPoll = {
  question: 'Куда поедем?',
  options: ['Минск', 'Гомель'],
  multiple: false,
  anonymous: false,
  revote: true,
};

describe('pollCreateSchema (#1121)', () => {
  it('принимает минимальный опрос и ставит дефолты', () => {
    const parsed = pollCreateSchema.parse({ question: 'Да?', options: ['Да', 'Нет'] });
    expect(parsed.multiple).toBe(false);
    expect(parsed.anonymous).toBe(false);
    expect(parsed.revote).toBe(true);
    expect(parsed.allowAddOptions).toBe(false);
    expect(parsed.closesAt).toBeUndefined();
  });

  it('отклоняет один вариант, дубли и слишком длинный текст', () => {
    expect(pollCreateSchema.safeParse({ question: 'Да?', options: ['Да'] }).success).toBe(false);
    expect(pollCreateSchema.safeParse({ question: 'Да?', options: ['Да', 'да'] }).success).toBe(
      false,
    );
    expect(
      pollCreateSchema.safeParse({ question: 'Да?', options: ['Да', 'x'.repeat(101)] }).success,
    ).toBe(false);
  });

  it('ограничивает 12 вариантами', () => {
    const options = Array.from({ length: 13 }, (_, index) => `Вариант ${index + 1}`);
    expect(pollCreateSchema.safeParse({ question: 'Да?', options }).success).toBe(false);
  });

  it('сохраняет «№», дроби и составные эмодзи, удаляя только невидимые символы', () => {
    const parsed = pollCreateSchema.parse({
      question: 'Корпус № 1',
      options: ['½ ставки', '👨‍💻 Разработка', '❤️ Да', 'Да\u200B'],
    });
    expect(parsed.question).toBe('Корпус № 1');
    expect(parsed.options).toEqual(['½ ставки', '👨‍💻 Разработка', '❤️ Да', 'Да']);
  });

  it('вопрос из невидимых символов — пустой; дубли ловятся через NFKC и ZWSP', () => {
    expect(
      pollCreateSchema.safeParse({ question: '\u200B\u200B', options: ['Да', 'Нет'] }).success,
    ).toBe(false);
    // NFKC: «Ⅻ» и «XII» — один и тот же вариант.
    expect(pollCreateSchema.safeParse({ question: 'Да?', options: ['Ⅻ', 'XII'] }).success).toBe(
      false,
    );
    // Невидимый пробел внутри не делает вариант уникальным.
    expect(
      pollCreateSchema.safeParse({ question: 'Да?', options: ['Да', 'Д\u200Bа'] }).success,
    ).toBe(false);
  });
});

describe('pollVoteBodySchema (#1121)', () => {
  it('принимает уникальные варианты и отклоняет дубли', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(pollVoteBodySchema.safeParse({ optionIds: [id] }).success).toBe(true);
    expect(pollVoteBodySchema.safeParse({ optionIds: [id, id] }).success).toBe(false);
    expect(pollVoteBodySchema.safeParse({ optionIds: [] }).success).toBe(false);
  });
});

describe('pollOptionAddSchema (#1121)', () => {
  it('принимает текст варианта и обрезает пробелы', () => {
    expect(pollOptionAddSchema.parse({ text: '  Может быть  ' }).text).toBe('Может быть');
  });

  it('отклоняет пустой и слишком длинный текст', () => {
    expect(pollOptionAddSchema.safeParse({ text: '   ' }).success).toBe(false);
    expect(pollOptionAddSchema.safeParse({ text: 'x'.repeat(101) }).success).toBe(false);
  });
});

describe('sendMessageBodySchema: опрос (#1121)', () => {
  it('принимает опрос без текста', () => {
    expect(sendMessageBodySchema.safeParse({ poll: validPoll }).success).toBe(true);
  });

  it('запрещает смешивать опрос с вложением, стикером, ответом и тредом', () => {
    const base = { poll: validPoll };
    expect(
      sendMessageBodySchema.safeParse({
        ...base,
        attachmentIds: ['11111111-1111-4111-8111-111111111111'],
      }).success,
    ).toBe(false);
    expect(
      sendMessageBodySchema.safeParse({
        ...base,
        stickerId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
    expect(
      sendMessageBodySchema.safeParse({
        ...base,
        replyToId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
    expect(
      sendMessageBodySchema.safeParse({
        ...base,
        threadRootId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
  });
});

describe('chatMessageBlockSchema: poll (#1121)', () => {
  it('разбирает блок опроса', () => {
    const block = {
      kind: 'poll',
      pollId: '11111111-1111-4111-8111-111111111111',
      question: 'Да?',
      options: [
        { id: '22222222-2222-4222-8222-222222222222', text: 'Да' },
        { id: '33333333-3333-4333-8333-333333333333', text: 'Нет' },
      ],
      multiple: false,
      anonymous: false,
      revote: true,
      closesAt: null,
    };
    expect(chatMessageBlockSchema.parse(block)).toEqual({ ...block, allowAddOptions: true });
  });
});
