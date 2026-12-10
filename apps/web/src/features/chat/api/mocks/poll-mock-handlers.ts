import type { ChatMessage, PollCreateBody, PollView } from '@nodus/contracts';
import { ErrorCode, ui } from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';

/**
 * Опросы в MSW-моке (#1121): без них карточка при отправке мелькала и
 * превращалась в текст (снимок опроса терялся). Создание живёт в общем
 * обработчике сообщений, здесь — голос/свой вариант/закрытие/выгрузка.
 */
/** Создание опроса в моке: состав беседы нужен для знаменателя «X из Y». */
export function applyMockPollForSend(
  message: ChatMessage,
  body: PollCreateBody,
  conversationId: string,
): void {
  const conversation = demoConversations.find((item) => item.id === conversationId);
  applyMockPoll(message, body, conversation?.membersCount ?? 2);
}

export function applyMockPoll(
  message: ChatMessage,
  body: PollCreateBody,
  membersCount: number,
): void {
  const pollId = crypto.randomUUID();
  const options = body.options.map((text) => ({
    id: crypto.randomUUID(),
    text,
    votes: 0,
    mine: false,
    sampleVoters: [],
  }));
  const allowAddOptions = body.anonymous ? false : Boolean(body.allowAddOptions);
  message.text = body.question;
  message.kind = 'poll';
  message.attachments = [];
  message.block = {
    kind: 'poll',
    pollId,
    question: body.question,
    options: options.map((option) => ({ id: option.id, text: option.text })),
    multiple: body.multiple,
    anonymous: body.anonymous,
    revote: body.revote,
    allowAddOptions,
    closesAt: body.closesAt ?? null,
  };
  message.poll = {
    pollId,
    question: body.question,
    options,
    multiple: body.multiple,
    anonymous: body.anonymous,
    revote: body.revote,
    allowAddOptions,
    closesAt: body.closesAt ?? null,
    closedAt: null,
    closed: false,
    totalVoters: 0,
    totalVotes: 0,
    recentVoters: [],
    resultsVisible: true,
    membersCount,
    myOptionIds: [],
    canVote: true,
    canClose: true,
    canEdit: true,
    canExport: true,
    canAddOption: allowAddOptions,
  };
}

function pollMessage(conversationId: string, messageId: string): ChatMessage | undefined {
  return demoMessages.find((m) => m.id === messageId && m.conversationId === conversationId);
}

function notFound() {
  return HttpResponse.json(
    { code: ErrorCode.NOT_FOUND, message: 'Poll not found' },
    { status: 404 },
  );
}

function withPoll(message: ChatMessage | undefined): ChatMessage | undefined {
  return message?.poll ? message : undefined;
}

/** Пересчитать счётчики и «мой голос» после изменения выборов. */
function recount(poll: PollView): void {
  poll.totalVoters = poll.myOptionIds.length > 0 ? 1 : 0;
  poll.totalVotes = poll.options.reduce((sum, option) => sum + option.votes, 0);
}

export const pollMockHandlers = [
  http.post(
    '/api/v1/chat/conversations/:id/messages/:messageId/poll/vote',
    async ({ params, request }) => {
      const message = withPoll(pollMessage(String(params.id), String(params.messageId)));
      if (!message?.poll) return notFound();
      const body = (await request.json()) as { optionIds?: string[] };
      const next = new Set(body.optionIds ?? []);
      for (const option of message.poll.options) {
        const wasMine = option.mine;
        option.mine = next.has(option.id);
        if (wasMine && !option.mine) option.votes = Math.max(0, option.votes - 1);
        if (!wasMine && option.mine) option.votes += 1;
      }
      message.poll.myOptionIds = [...next];
      message.poll.resultsVisible = true;
      message.poll.canEdit = false;
      recount(message.poll);
      return HttpResponse.json(message);
    },
  ),

  http.delete('/api/v1/chat/conversations/:id/messages/:messageId/poll/vote', ({ params }) => {
    const message = withPoll(pollMessage(String(params.id), String(params.messageId)));
    if (!message?.poll) return notFound();
    for (const option of message.poll.options) {
      if (option.mine) option.votes = Math.max(0, option.votes - 1);
      option.mine = false;
    }
    message.poll.myOptionIds = [];
    recount(message.poll);
    return HttpResponse.json(message);
  }),

  http.post(
    '/api/v1/chat/conversations/:id/messages/:messageId/poll/options',
    async ({ params, request }) => {
      const message = withPoll(pollMessage(String(params.id), String(params.messageId)));
      if (!message?.poll) return notFound();
      const body = (await request.json()) as { text?: string };
      const text = body.text?.trim();
      if (!text) {
        return HttpResponse.json(
          { code: ErrorCode.VALIDATION_FAILED, message: 'Option text required' },
          { status: 422 },
        );
      }
      if (
        message.poll.options.some(
          (option) => option.text.toLocaleLowerCase('ru-RU') === text.toLocaleLowerCase('ru-RU'),
        )
      ) {
        return HttpResponse.json(
          { code: ErrorCode.CHAT_POLL_OPTION_DUPLICATE, message: ui.chat.poll.optionDuplicate },
          { status: 409 },
        );
      }
      const option = { id: crypto.randomUUID(), text, votes: 0, mine: false, sampleVoters: [] };
      message.poll.options.push(option);
      if (message.block?.kind === 'poll') {
        message.block.options.push({ id: option.id, text });
      }
      return HttpResponse.json(message);
    },
  ),

  http.post('/api/v1/chat/conversations/:id/messages/:messageId/poll/close', ({ params }) => {
    const message = withPoll(pollMessage(String(params.id), String(params.messageId)));
    if (!message?.poll) return notFound();
    message.poll.closed = true;
    message.poll.closedAt = new Date().toISOString();
    message.poll.resultsVisible = true;
    message.poll.canVote = false;
    message.poll.canClose = false;
    message.poll.canEdit = false;
    return HttpResponse.json(message);
  }),

  http.get('/api/v1/chat/conversations/:id/messages/:messageId/poll/voters', ({ params }) => {
    const message = withPoll(pollMessage(String(params.id), String(params.messageId)));
    if (!message?.poll) return notFound();
    return HttpResponse.json({ items: [], total: 0, nonVoters: [] });
  }),

  http.get('/api/v1/chat/conversations/:id/messages/:messageId/poll/export.xlsx', () => {
    // Моку достаточно отдать файл-заглушку: проверяется путь «Blob → файл».
    return new HttpResponse(
      new Blob(['mock xlsx'], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      {
        status: 200,
        headers: {
          'content-disposition':
            'attachment; filename="poll.xlsx"; filename*=UTF-8\'\'%D0%9E%D0%BF%D1%80%D0%BE%D1%81.xlsx',
        },
      },
    );
  }),
];
