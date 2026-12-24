import { describe, expect, it } from 'vitest';

import {
  collectLinkedAttachmentFileIds,
  isFailClosedConversation,
  mapMessageRowToSearchDocuments,
  type MessageSearchRow,
  type ParentPrivacySets,
} from './message-search-source.helpers.js';

const OPEN_PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const SECRET_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const PDF_FILE_ID = '33333333-3333-4333-8333-333333333333';
const STICKER_FILE_ID = '44444444-4444-4444-8444-444444444444';

const EMPTY_PARENTS: ParentPrivacySets = {
  confidentialLetters: new Set(),
  deletedLetters: new Set(),
  confidentialTasks: new Set(),
  deletedTasks: new Set(),
  secretProjects: new Set([SECRET_PROJECT_ID]),
  deniedFileIds: new Set(),
};

/** Создаёт тестовую строку сообщения с заданным типом беседы и проектом для проверок ADR-0050 (#1833). */
function makeRow(
  type: string,
  opts?: {
    projectId?: string | null;
    text?: string;
    attachments?: MessageSearchRow['attachments'];
  },
): MessageSearchRow {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq: 1n,
    authorId: 'user-1',
    text: opts?.text ?? 'Предоставьте подтверждающие материалы',
    threadRootId: null,
    createdAt: new Date('2026-12-24T10:00:00.000Z'),
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    conversation: {
      type,
      letterId: null,
      taskId: null,
      projectId: opts?.projectId ?? null,
    },
    attachments: opts?.attachments ?? [],
  };
}

describe('isFailClosedConversation и видимость проектных бесед (#1833, ADR-0050)', () => {
  it('считает project_chat и project_node без projectId fail-closed, а с projectId — проверяемыми по проекту', () => {
    expect(isFailClosedConversation({ type: 'project_chat', letterId: null, taskId: null })).toBe(
      true,
    );
    expect(isFailClosedConversation({ type: 'project_node', letterId: null, taskId: null })).toBe(
      true,
    );
    expect(
      isFailClosedConversation({
        type: 'project_chat',
        letterId: null,
        taskId: null,
        projectId: OPEN_PROJECT_ID,
      }),
    ).toBe(false);
    expect(
      isFailClosedConversation({
        type: 'project_node',
        letterId: null,
        taskId: null,
        projectId: OPEN_PROJECT_ID,
      }),
    ).toBe(false);
  });

  it('разрешает самостоятельные project_channel без projectId (напр. «Замечания Нодуса») и обычные чаты', () => {
    expect(
      isFailClosedConversation({
        type: 'project_channel',
        letterId: null,
        taskId: null,
        projectId: null,
      }),
    ).toBe(false);
    expect(isFailClosedConversation({ type: 'group', letterId: null, taskId: null })).toBe(false);
    expect(isFailClosedConversation({ type: 'direct', letterId: null, taskId: null })).toBe(false);
    expect(isFailClosedConversation({ type: 'unknown', letterId: null, taskId: null })).toBe(true);
  });

  it('открытые project_chat, project_node и самостоятельный project_channel индексируются с confidential=false', () => {
    const cases = [
      makeRow('project_chat', { projectId: OPEN_PROJECT_ID }),
      makeRow('project_node', { projectId: OPEN_PROJECT_ID }),
      makeRow('project_channel', { projectId: OPEN_PROJECT_ID }),
      makeRow('project_channel', { projectId: null }),
    ];
    for (const row of cases) {
      const docs = mapMessageRowToSearchDocuments(row, new Map(), EMPTY_PARENTS);
      expect(docs).toHaveLength(1);
      const doc = docs[0]!;
      expect('deleted' in doc).toBe(false);
      if (!('deleted' in doc)) {
        expect(doc.confidential).toBe(false);
        expect(doc.aiExcluded).toBe(false);
      }
    }
  });

  it('секретный проект и битые project_chat/project_node без projectId остаются confidential=true без OCR', () => {
    const cases = [
      makeRow('project_chat', {
        projectId: SECRET_PROJECT_ID,
        attachments: [
          {
            fileId: PDF_FILE_ID,
            name: 'secret.pdf',
            kind: 'file',
            mime: 'application/pdf',
            transcriptText: null,
          },
        ],
      }),
      makeRow('project_node', { projectId: SECRET_PROJECT_ID }),
      makeRow('project_channel', { projectId: SECRET_PROJECT_ID }),
      makeRow('project_chat', { projectId: null }),
      makeRow('project_node', { projectId: null }),
    ];
    for (const row of cases) {
      const docs = mapMessageRowToSearchDocuments(
        row,
        new Map([[PDF_FILE_ID, 'Секретный текст PDF']]),
        EMPTY_PARENTS,
      );
      expect(docs).toHaveLength(1);
      const doc = docs[0]!;
      if (!('deleted' in doc)) {
        expect(doc.confidential).toBe(true);
        expect(doc.aiExcluded).toBe(true);
        expect(doc.attachmentFileIds).toEqual([]);
        expect(doc.keywords).not.toContain('Секретный текст PDF');
      }
    }
  });

  it('разделяет текст сообщения (body, вес B) и имена/OCR вложений (keywords, вес C) + заполняет linkedFileIds', () => {
    const row = makeRow('project_channel', {
      projectId: null,
      text: 'Предоставьте подтверждающие материалы',
      attachments: [
        {
          fileId: PDF_FILE_ID,
          name: 'Akt_KS2.pdf',
          kind: 'file',
          mime: 'application/pdf',
          transcriptText: null,
        },
        {
          fileId: STICKER_FILE_ID,
          name: 'st.webp',
          kind: 'sticker',
          mime: 'image/webp',
          transcriptText: null,
        },
      ],
    });
    const docs = mapMessageRowToSearchDocuments(
      row,
      new Map([[PDF_FILE_ID, 'Материалы на объекте 2025']]),
      EMPTY_PARENTS,
    );
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    if (!('deleted' in doc)) {
      expect(doc.body).toBe('Предоставьте подтверждающие материалы');
      expect(doc.body).not.toContain('Akt_KS2.pdf');
      expect(doc.body).not.toContain('Материалы на объекте 2025');
      expect(doc.keywords).toContain('Akt_KS2.pdf');
      expect(doc.keywords).toContain('Материалы на объекте 2025');
      expect(doc.attachmentFileIds).toEqual([PDF_FILE_ID]);
      expect(doc.linkedFileIds).toEqual([PDF_FILE_ID]);
    }
    expect(
      collectLinkedAttachmentFileIds([
        { fileId: PDF_FILE_ID, kind: 'file' },
        { fileId: STICKER_FILE_ID, kind: 'sticker' },
        { fileId: '55555555-5555-4555-8555-555555555555', kind: 'voice' },
      ]),
    ).toEqual([PDF_FILE_ID]);
  });
});
