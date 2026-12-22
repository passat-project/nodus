// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/** Правка описания задачи по клавиатуре (#1702): Enter на кнопках таблицы и
 *  ссылках — их собственное действие, а не вход в редактор. */

const spies = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('../api/task-edit-api.js', () => ({
  useUpdateTask: () => ({ mutate: spies.update, isPending: false }),
}));

// Прогреваем ленивые чанки RichTextTable/Editor и ставим полифил геометрии ProseMirror (#1431).
const EMPTY_RECTS = {
  length: 0,
  item: () => null,
  [Symbol.iterator]: [][Symbol.iterator],
} as unknown as DOMRectList;
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => EMPTY_RECTS;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = () => EMPTY_RECTS;
}
beforeAll(async () => {
  await import('../../../shared/rich-text/rich-text-editor-impl.js');
});

import { TaskDescription } from './task-description.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function task(overrides: Record<string, unknown> = {}): TaskDetail {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Покрасить стены',
    description: '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n[ссылка](https://example.com)',
    access: { canEdit: true, canManageParticipants: true },
    fieldLocks: [],
    participants: [],
    observers: [],
    assignee: null,
    ...overrides,
  } as unknown as TaskDetail;
}

describe('TaskDescription: клавиатура таблиц и ссылок (#1702)', () => {
  it('Enter на кнопке таблицы и ссылке не открывает правку, а на тексте — открывает', async () => {
    render(<TaskDescription task={task()} />);

    const editTitle = () => screen.getByTitle(ui.tasks.descriptionEdit);
    for (const target of [
      await screen.findByRole('button', { name: ui.richText.tableCopy }),
      screen.getByRole('link', { name: 'ссылка' }),
    ]) {
      target.focus();
      fireEvent.keyDown(target, { key: 'Enter' });
      expect(screen.queryByRole('textbox', { name: ui.tasks.description })).toBeNull();
      expect(editTitle()).toBeTruthy();
    }

    fireEvent.keyDown(editTitle(), { key: 'Enter' });
    expect(await screen.findByRole('textbox', { name: ui.tasks.description })).toBeTruthy();
  });
});
