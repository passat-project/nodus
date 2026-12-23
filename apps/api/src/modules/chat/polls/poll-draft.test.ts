import { describe, expect, it } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { buildPollBlock, buildPollDraft } from './poll-draft.js';

const body = {
  question: '  Куда поедем?  ',
  options: ['  Минск ', 'Гомель'],
  multiple: false,
  anonymous: true,
  revote: true,
  allowAddOptions: true,
  closesAt: null,
};

describe('buildPollDraft (#1121)', () => {
  it('обрезает тексты, выдаёт ID и сохраняет настройки', () => {
    const draft = buildPollDraft(body);
    expect(draft.question).toBe('Куда поедем?');
    expect(draft.options.map((option) => option.text)).toEqual(['Минск', 'Гомель']);
    expect(new Set(draft.options.map((option) => option.id)).size).toBe(2);
    expect(draft.anonymous).toBe(true);
    expect(draft.pollId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('в анонимном опросе allowAddOptions принудительно выключается', () => {
    const draft = buildPollDraft(body);
    expect(draft.anonymous).toBe(true);
    expect(draft.allowAddOptions).toBe(false);
  });

  it('дата закрытия должна быть в будущем', () => {
    expect(() =>
      buildPollDraft({ ...body, closesAt: new Date(Date.now() - 1000).toISOString() }),
    ).toThrow(DomainException);
  });

  it('блок payload совпадает с черновиком', () => {
    const draft = buildPollDraft({
      ...body,
      closesAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const block = buildPollBlock(draft);
    expect(block.kind).toBe('poll');
    expect(block.pollId).toBe(draft.pollId);
    expect(block.question).toBe(draft.question);
    expect(block.options).toEqual(draft.options);
    expect(block.anonymous).toBe(true);
    expect(block.closesAt).toBe(draft.closesAt?.toISOString());
  });
});
