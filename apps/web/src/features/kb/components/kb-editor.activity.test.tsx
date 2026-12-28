// @vitest-environment jsdom
import { Activity, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { KbEditor } from './kb-editor.js';

/**
 * Проверка сохранности несохранённых правок `KbEditor` при скрытии и возврате
 * в React 19 `<Activity mode="hidden">` (#1992, `puckeditor/puck#1865`).
 */
describe('KbEditor внутри React <Activity>', () => {
  it('сохраняет несохранённые правки и не падает при переключении hidden → visible', async () => {
    const onSave = vi.fn<
      (payload: {
        title: string;
        contentMarkdown: string;
        changeNote: string | null;
        forceOverwrite?: boolean;
      }) => Promise<void>
    >(async () => undefined);

    function Harness() {
      const [visible, setVisible] = useState(true);
      return (
        <div>
          <button type="button" onClick={() => setVisible((v) => !v)}>
            toggle-activity
          </button>
          <Activity mode={visible ? 'visible' : 'hidden'}>
            <KbEditor
              initialTitle="Регламент"
              initialMarkdown="Исходный текст"
              attachments={[]}
              saving={false}
              conflict={null}
              onSave={onSave}
              onCancel={vi.fn()}
              onLoadFresh={vi.fn()}
              onUploadFile={vi.fn(async () => {
                throw new Error('not used');
              })}
            />
          </Activity>
        </div>
      );
    }

    render(<Harness />);

    // Переключаемся в режим Markdown, правим текст, возвращаемся в визуальный режим.
    const modeBtn = screen.getByRole('button', { name: /markdown/i });
    fireEvent.click(modeBtn);
    const textarea = await screen.findByRole('textbox', { name: 'Markdown' });
    fireEvent.change(textarea, { target: { value: 'Новый несохранённый абзац' } });

    // Повторный клик по переключателю режима возвращает визуальный режим (Tiptap).
    fireEvent.click(modeBtn);

    // Скрываем вкладку (Tiptap v3 запускает scheduleDestroy через 1мс), ждём, возвращаем.
    fireEvent.click(screen.getByRole('button', { name: 'toggle-activity' }));
    await new Promise((r) => setTimeout(r, 30));
    fireEvent.click(screen.getByRole('button', { name: 'toggle-activity' }));
    await new Promise((r) => setTimeout(r, 30));

    // Нажимаем «Сохранить» — должен уйти обновлённый текст, а не старый `initialMarkdown`.
    const saveBtn = screen.getByRole('button', { name: /сохранить/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0]?.[0]?.contentMarkdown).toContain('Новый несохранённый абзац');
  });
});
