// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { resetSessionState } from '../../../shared/session-reset.js';
import {
  ASSISTANT_W_DEFAULT,
  ASSISTANT_W_MAX,
  ASSISTANT_W_MIN,
  assistantLiveBounds,
  clampStoredWidth,
  useAssistantStore,
} from './assistant-store.js';

/**
 * Стор окна ассистента (#895): геометрия (клампы ширины) и буфер живого
 * прогона — дельты, строки вызовов, финал. Отмена/ошибка не теряют
 * накопленный текст: сотрудник видит то, что успело прийти.
 */

describe('геометрия окна', () => {
  it('кламп сохранённой ширины: мусор → дефолт, край → в пределы', () => {
    expect(clampStoredWidth(null)).toBe(ASSISTANT_W_DEFAULT);
    expect(clampStoredWidth('мусор')).toBe(ASSISTANT_W_DEFAULT);
    expect(clampStoredWidth('10')).toBe(ASSISTANT_W_DEFAULT);
    expect(clampStoredWidth(String(ASSISTANT_W_MAX + 500))).toBe(ASSISTANT_W_MAX);
    expect(clampStoredWidth(String(ASSISTANT_W_MIN))).toBe(ASSISTANT_W_MIN);
  });

  it('живые пределы не больше 45% рамы', () => {
    const bounds = assistantLiveBounds(1200);
    expect(bounds.max).toBeLessThanOrEqual(Math.floor(1200 * 0.45));
    const narrow = assistantLiveBounds(400);
    expect(narrow.min).toBeLessThanOrEqual(narrow.max);
  });
});

describe('буфер прогона', () => {
  it('дельты текста и размышлений копятся раздельно', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-1', sessionId: 's-1', userText: 'вопрос', userMessageId: null });
    store.appendDelta('reasoning', 'думаю');
    store.appendDelta('text', 'Привет');
    store.appendDelta('text', ', мир');
    const live = useAssistantStore.getState().live;
    expect(live?.text).toBe('Привет, мир');
    expect(live?.reasoning).toBe('думаю');
  });

  it('строки вызовов обновляются по id, а не дублируются', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-2', sessionId: 's-1', userText: 'вопрос', userMessageId: null });
    store.upsertTool({
      id: 'call-1',
      toolId: 'tasks.list',
      title: 'Задачи: список',
      step: 1,
      status: 'running',
      args: null,
      resultPreview: null,
      durationMs: null,
      errorCode: null,
      href: null,
      hrefLabel: null,
    });
    store.upsertTool({
      id: 'call-1',
      toolId: 'tasks.list',
      title: 'Задачи: список',
      step: 1,
      status: 'done',
      args: null,
      resultPreview: '12 задач',
      durationMs: 20,
      errorCode: null,
      href: '?cards=task:1',
      hrefLabel: '№1 Тест',
    });
    const tools = useAssistantStore.getState().live?.tools ?? [];
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ status: 'done', href: '?cards=task:1' });
  });

  it('финал вызова не стирает аргументы и шаг, пришедшие со стартом (#1422)', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-2', sessionId: 's-1', userText: 'вопрос', userMessageId: null });
    const call = {
      id: 'call-1',
      toolId: 'tasks.list',
      title: 'Задачи: список',
      resultPreview: null,
      durationMs: null,
      errorCode: null,
      href: null,
      hrefLabel: null,
    };
    store.upsertTool({ ...call, step: 2, status: 'running', args: { scope: 'mine' } });
    // `tool.finished` не несёт ни аргументов, ни шага.
    store.upsertTool({ ...call, step: 0, status: 'done', args: null, durationMs: 20 });
    expect(useAssistantStore.getState().live?.tools[0]).toMatchObject({
      status: 'done',
      step: 2,
      args: { scope: 'mine' },
      durationMs: 20,
    });
  });

  it('реплика перед вызовами уходит из пузыря в ход работы (#1422)', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-6', sessionId: 's-1', userText: 'вопрос', userMessageId: null });
    store.appendDelta('text', 'Сейчас посмотрю.');
    store.commitNote({ step: 1, text: 'Сейчас посмотрю.' });
    expect(useAssistantStore.getState().live).toMatchObject({
      text: '',
      notes: [{ step: 1, text: 'Сейчас посмотрю.' }],
    });
    // Пузырь свободен: текст следующего шага не склеивается с репликой.
    store.appendDelta('text', 'Две задачи.');
    // Повтор события из журнала дубля не даёт и ответ не стирает.
    store.commitNote({ step: 1, text: 'Сейчас посмотрю.' });
    const live = useAssistantStore.getState().live;
    expect(live?.notes).toHaveLength(1);
    expect(live?.text).toBe('Две задачи.');
  });

  it('отмена сохраняет текст и закрывает приём дельт', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-3', sessionId: 's-2', userText: 'вопрос', userMessageId: null });
    store.appendDelta('text', 'Начал отвечать');
    store.finishLive('cancelled');
    store.appendDelta('text', ' — это уже не должно попасть');
    const live = useAssistantStore.getState().live;
    expect(live?.status).toBe('cancelled');
    expect(live?.text).toBe('Начал отвечать');
  });

  it('ошибка несёт код и сообщение для перевода в человеческий текст', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-4', sessionId: 's-3', userText: 'вопрос', userMessageId: null });
    store.finishLive('error', { code: 'provider_rate_limited', message: 'wait' });
    expect(useAssistantStore.getState().live).toMatchObject({
      status: 'error',
      errorCode: 'provider_rate_limited',
      errorMessage: 'wait',
    });
  });

  it('карточки действий живого прогона: добавление и обновление по id (Ф2)', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-5', sessionId: 's-4', userText: 'создай', userMessageId: null });
    store.patchLive({ messageId: 'm-1' }, 'run-5');
    const base = {
      id: 'a-1',
      messageId: 'm-1',
      toolId: 'tasks.create',
      title: 'Создать задачу',
      summary: 'Задача «Смета»',
      fields: [],
      consequences: 'Появится в портале',
      undoable: true,
      automatic: false,
      state: 'proposed' as const,
      resultPreview: null,
      href: null,
      hrefLabel: null,
      errorCode: null,
      createdAt: '2026-11-27T10:00:00.000Z',
      executedAt: null,
      undoneAt: null,
    };
    store.upsertAction(base, 's-4');
    store.upsertAction({ ...base, state: 'executed', resultPreview: 'Готово' }, 's-4');
    const actions = useAssistantStore.getState().live?.actions ?? [];
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ state: 'executed', resultPreview: 'Готово' });
  });

  it('upsertAction игнорирует карточки чужого сообщения, другой сессии и пустого messageId (W8-23)', () => {
    const store = useAssistantStore.getState();
    store.startLive({ runId: 'run-7', sessionId: 's-a', userText: 'создай', userMessageId: null });
    const base = {
      id: 'a-other',
      messageId: 'm-1',
      toolId: 'tasks.create',
      title: 'Создать задачу',
      summary: 'Задача',
      fields: [],
      consequences: 'Появится в портале',
      undoable: true,
      automatic: false,
      state: 'proposed' as const,
      resultPreview: null,
      href: null,
      hrefLabel: null,
      errorCode: null,
      createdAt: '2026-11-27T10:00:00.000Z',
      executedAt: null,
      undoneAt: null,
    };
    // Пока messageId у live не назначен — карточка не добавляется.
    store.upsertAction(base, 's-a');
    expect(useAssistantStore.getState().live?.actions).toEqual([]);

    // Назначаем messageId = 'm-2': карточка от сообщения 'm-1' или сессии 's-b' не попадает.
    store.patchLive({ messageId: 'm-2' }, 'run-7');
    store.upsertAction(base, 's-a');
    store.upsertAction({ ...base, id: 'a-foreign', messageId: 'm-2' }, 's-b');
    expect(useAssistantStore.getState().live?.actions).toEqual([]);

    // Карточка своего сообщения попадает, а её обновление проходит даже без messageId.
    store.upsertAction({ ...base, id: 'a-own', messageId: 'm-2' }, 's-a');
    store.upsertAction({ ...base, id: 'a-own', messageId: null, state: 'executed' }, 's-a');
    expect(useAssistantStore.getState().live?.actions).toHaveLength(1);
    expect(useAssistantStore.getState().live?.actions[0]?.state).toBe('executed');
  });

  it('операции живого буфера с чужим runId или после завершения игнорируются (W8-22)', () => {
    const store = useAssistantStore.getState();
    store.startLive({
      runId: 'run-cur',
      sessionId: 's-1',
      userText: 'вопрос',
      userMessageId: null,
    });
    store.appendDelta('text', 'Актуальный', 'run-cur');

    store.appendDelta('text', ' чужой', 'run-old');
    store.patchLive({ text: 'Переписано' }, 'run-old');
    store.commitNote({ step: 1, text: 'Чужая реплика' }, 'run-old');
    store.upsertTool(
      {
        id: 't-old',
        toolId: 'tasks.list',
        title: 'Задачи',
        step: 1,
        status: 'running',
        args: null,
        resultPreview: null,
        durationMs: null,
        errorCode: null,
        href: null,
        hrefLabel: null,
      },
      'run-old',
    );
    store.finishLive('error', { code: 'err', message: 'fail' }, 'run-old');

    expect(useAssistantStore.getState().live).toMatchObject({
      runId: 'run-cur',
      status: 'running',
      text: 'Актуальный',
      notes: [],
      tools: [],
    });

    store.finishLive('cancelled', undefined, 'run-cur');
    store.patchLive({ text: 'После отмены' }, 'run-cur');
    store.commitNote({ step: 2, text: 'После отмены' }, 'run-cur');
    expect(useAssistantStore.getState().live).toMatchObject({
      status: 'cancelled',
      text: 'Актуальный',
      notes: [],
    });
  });
});

describe('сброс сессии стора (W8-24)', () => {
  it('resetSessionState сбрасывает dragging, open, activeId, pending, live и bypass', () => {
    useAssistantStore.setState({
      open: true,
      dragging: true,
      activeId: 's-1',
      pending: { text: 'черновик', at: 1 },
      bypass: true,
    });
    useAssistantStore.getState().startLive({
      runId: 'r-1',
      sessionId: 's-1',
      userText: 'вопрос',
      userMessageId: null,
    });

    resetSessionState('user-1');

    expect(useAssistantStore.getState()).toMatchObject({
      open: false,
      dragging: false,
      activeId: null,
      pending: null,
      live: null,
      bypass: false,
    });
  });
});

describe('байпас подтверждений (ADR-0048)', () => {
  it('включается явно и сбрасывается закрытием окна', () => {
    const store = useAssistantStore.getState();
    store.setOpen(true);
    store.setBypass(true);
    expect(useAssistantStore.getState().bypass).toBe(true);

    store.setOpen(false);
    expect(useAssistantStore.getState().bypass).toBe(false);
  });

  it('resetBypass гасит режим (смена диалога делает хост)', () => {
    const store = useAssistantStore.getState();
    store.setBypass(true);
    store.resetBypass();
    expect(useAssistantStore.getState().bypass).toBe(false);
  });
});
