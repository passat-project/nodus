import { describe, expect, it } from 'vitest';

import {
  isFailClosedConversation,
  mapMessageRowToSearchDocuments,
  type MessageSearchRow,
  type ParentPrivacySets,
} from './message-search-source.helpers.js';

const EMPTY_PARENTS: ParentPrivacySets = {
  confidentialLetters: new Set(),
  deletedLetters: new Set(),
  confidentialTasks: new Set(),
  deletedTasks: new Set(),
  deniedFileIds: new Set(),
};

/** Создаёт тестовую строку сообщения с заданным типом беседы для проверок ADR-0050. */
function makeRow(type: string): MessageSearchRow {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq: 1n,
    authorId: 'user-1',
    text: 'Обсуждение сметы секретного объекта',
    threadRootId: null,
    createdAt: new Date('2026-12-10T10:00:00.000Z'),
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    conversation: { type, letterId: null, taskId: null },
    attachments: [],
  };
}

describe('isFailClosedConversation (#456, ADR-0050)', () => {
  it('считает project_chat и project_node fail-closed до реализации #1269', () => {
    expect(isFailClosedConversation({ type: 'project_chat', letterId: null, taskId: null })).toBe(
      true,
    );
    expect(isFailClosedConversation({ type: 'project_node', letterId: null, taskId: null })).toBe(
      true,
    );
    expect(isFailClosedConversation({ type: 'group', letterId: null, taskId: null })).toBe(false);
    expect(isFailClosedConversation({ type: 'direct', letterId: null, taskId: null })).toBe(false);
  });

  it('маркирует документы сообщений project_chat и project_node как confidential=true', () => {
    for (const type of ['project_chat', 'project_node'] as const) {
      const docs = mapMessageRowToSearchDocuments(makeRow(type), new Map(), EMPTY_PARENTS);
      expect(docs).toHaveLength(1);
      const doc = docs[0]!;
      expect('deleted' in doc).toBe(false);
      if (!('deleted' in doc)) {
        expect(doc.confidential).toBe(true);
        expect(doc.attachmentFileIds).toEqual([]);
      }
    }
  });
});
