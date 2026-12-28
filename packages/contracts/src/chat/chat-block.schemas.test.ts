import { describe, expect, it } from 'vitest';

import {
  chatMessageBlockSchema,
  chatMessageKindSchema,
  lookupMessagesQuerySchema,
} from './chat-block.schemas.js';

const block = {
  kind: 'task_transition',
  taskId: crypto.randomUUID(),
  recordId: crypto.randomUUID(),
  transitionName: 'Приостановить',
  fromStageName: 'В работе',
  toStageName: 'Приостановлена',
  commentLabel: 'Причина приостановки',
  result: { fileCount: 2, messageCount: 1 },
};

describe('вид сообщения и блок перехода (#380)', () => {
  it('виды: text, task_transition и system (#313, #733), неизвестный отвергается', () => {
    expect(chatMessageKindSchema.parse('text')).toBe('text');
    expect(chatMessageKindSchema.parse('task_transition')).toBe('task_transition');
    expect(chatMessageKindSchema.parse('system')).toBe('system');
    expect(() => chatMessageKindSchema.parse('unknown_kind')).toThrow();
  });

  it('блок раздела перехода проходит; неизвестный вид отвергается', () => {
    expect(chatMessageBlockSchema.parse(block)).toEqual(block);
    expect(() => chatMessageBlockSchema.parse({ kind: 'system' })).toThrow();
  });

  it('лимиты блока: названия 32/40, подпись 60', () => {
    expect(() =>
      chatMessageBlockSchema.parse({ ...block, transitionName: 'я'.repeat(33) }),
    ).toThrow();
    expect(() =>
      chatMessageBlockSchema.parse({ ...block, fromStageName: 'я'.repeat(41) }),
    ).toThrow();
    expect(() =>
      chatMessageBlockSchema.parse({ ...block, commentLabel: 'я'.repeat(61) }),
    ).toThrow();
  });

  it('блок перехода письма (#55, Р10): цвет цели — ключ палитры, вид — letter_transition', () => {
    const letterBlock = {
      kind: 'letter_transition',
      letterId: crypto.randomUUID(),
      recordId: crypto.randomUUID(),
      transitionName: 'Закрыть без регистрации',
      fromStageName: 'Новое',
      toStageName: 'Не зарегистрировано',
      toStageColor: 'neutral',
      commentLabel: 'Причина',
    };
    expect(chatMessageKindSchema.parse('letter_transition')).toBe('letter_transition');
    expect(chatMessageBlockSchema.parse(letterBlock)).toEqual(letterBlock);
    expect(() =>
      chatMessageBlockSchema.parse({ ...letterBlock, toStageColor: '#ff0000' }),
    ).toThrow();
    expect(() => chatMessageBlockSchema.parse({ ...letterBlock, letterId: undefined })).toThrow();
  });

  it('блок действия без смены статуса (#633): имя действия и статус, стадии-цели нет', () => {
    const actionBlock = {
      kind: 'task_action',
      taskId: crypto.randomUUID(),
      recordId: crypto.randomUUID(),
      actionName: 'Добавить замечание',
      stageName: 'В работе',
      commentLabel: null,
      result: null,
    };
    expect(chatMessageKindSchema.parse('task_action')).toBe('task_action');
    expect(chatMessageBlockSchema.parse(actionBlock)).toEqual(actionBlock);
    expect(() =>
      chatMessageBlockSchema.parse({ ...actionBlock, actionName: 'я'.repeat(41) }),
    ).toThrow();
    expect(() => chatMessageBlockSchema.parse({ ...actionBlock, recordId: undefined })).toThrow();
  });

  it('блок отметки сбора (#434): pressed/returned, лимиты полей', () => {
    const pressBlock = {
      kind: 'task_press',
      taskId: crypto.randomUUID(),
      transitionName: 'Завершить',
      state: 'pressed',
      fileCount: 2,
      returnCount: null,
    };
    expect(chatMessageKindSchema.parse('task_press')).toBe('task_press');
    expect(chatMessageBlockSchema.parse(pressBlock)).toEqual(pressBlock);
    expect(() => chatMessageBlockSchema.parse({ ...pressBlock, state: 'waiting' })).toThrow();
  });

  it('сообщение шага «Написать в чат» (#634, #1966): текст, кнопка/правило, source и запись-источник', () => {
    const stepBlock = {
      kind: 'step_message',
      text: 'Комплект собран — проверьте состав',
      buttonName: 'Выдано в печать',
      sourceKind: 'task' as const,
      sourceId: crypto.randomUUID(),
    };
    expect(chatMessageKindSchema.parse('step_message')).toBe('step_message');
    // Обратная совместимость: старые блоки без `source` валидны.
    expect(chatMessageBlockSchema.parse(stepBlock)).toEqual(stepBlock);
    expect(chatMessageBlockSchema.parse({ ...stepBlock, source: 'step' })).toEqual({
      ...stepBlock,
      source: 'step',
    });
    expect(chatMessageBlockSchema.parse({ ...stepBlock, source: 'rule' })).toEqual({
      ...stepBlock,
      source: 'rule',
    });
    expect(() => chatMessageBlockSchema.parse({ ...stepBlock, source: 'manual' })).toThrow();
    expect(() => chatMessageBlockSchema.parse({ ...stepBlock, text: '' })).toThrow();
    expect(() =>
      chatMessageBlockSchema.parse({ ...stepBlock, buttonName: 'я'.repeat(61) }),
    ).toThrow();
    expect(() => chatMessageBlockSchema.parse({ ...stepBlock, sourceKind: 'project' })).toThrow();
    expect(() => chatMessageBlockSchema.parse({ ...stepBlock, sourceId: undefined })).toThrow();
  });

  it('ids lookup: 1..50 уникальных, разбор строки', () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    expect(lookupMessagesQuerySchema.parse({ ids: ids.join(',') }).ids).toEqual(ids);
    expect(() => lookupMessagesQuerySchema.parse({ ids: ids[0] })).not.toThrow();
    expect(() => lookupMessagesQuerySchema.parse({ ids: `${ids[0]},${ids[0]}` })).toThrow();
    expect(() => lookupMessagesQuerySchema.parse({ ids: '' })).toThrow();
    const many = Array.from({ length: 51 }, () => crypto.randomUUID());
    expect(() => lookupMessagesQuerySchema.parse({ ids: many.join(',') })).toThrow();
  });
});
