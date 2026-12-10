import { describe, expect, it } from 'vitest';
import type { ChatMessage, MessageAttachment } from '@nodus/contracts';

import { selectedDraftAttachments } from './draft-files.js';
import type { WindowDraft } from './use-window-draft.js';

/** Выбор файлов итога по вложениям (#965): одно сообщение — много файлов. */

const attachment = (id: string, kind: MessageAttachment['kind'] = 'image') =>
  ({ id, kind, name: id }) as MessageAttachment;

const message = (id: string, attachments: MessageAttachment[]) =>
  ({ id, attachments }) as ChatMessage;

const draft = (patch: Partial<WindowDraft>): WindowDraft =>
  ({
    fields: {
      description: '',
      deadline: null,
      assigneeId: null,
      plannedMinutes: null,
      customFields: {},
    },
    time: { hours: '', minutes: '', comment: '', date: '' },
    resultText: '',
    files: [],
    messages: [],
    carried: [],
    carriedAttachments: [],
    comment: '',
    registration: null,
    ...patch,
  }) as WindowDraft;

const MESSAGE = message('m1', [
  attachment('a1'),
  attachment('a2'),
  attachment('a3', 'file'),
  attachment('sticker', 'sticker'),
]);

describe('selectedDraftAttachments (#965)', () => {
  it('явный выбор — только выбранное вложение, а не всё сообщение', () => {
    expect(
      selectedDraftAttachments(draft({ files: [{ messageId: 'm1', attachmentId: 'a2' }] }), [
        MESSAGE,
      ]).map(({ attachment }) => attachment.id),
    ).toEqual(['a2']);
  });

  it('перенесённая ревизия без списка вложений — все файлы сообщения', () => {
    expect(
      selectedDraftAttachments(draft({ carried: ['m1'] }), [MESSAGE]).map(
        ({ attachment }) => attachment.id,
      ),
    ).toEqual(['a1', 'a2', 'a3']);
  });

  it('перенесённая ревизия со списком — только её вложения', () => {
    expect(
      selectedDraftAttachments(draft({ carried: ['m1'], carriedAttachments: ['a1', 'a3'] }), [
        MESSAGE,
      ]).map(({ attachment }) => attachment.id),
    ).toEqual(['a1', 'a3']);
  });

  it('стикеры не считаются файлами итога', () => {
    expect(
      selectedDraftAttachments(draft({ carried: ['m1'] }), [MESSAGE]).some(
        ({ attachment }) => attachment.id === 'sticker',
      ),
    ).toBe(false);
  });
});
