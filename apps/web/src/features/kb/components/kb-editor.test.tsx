// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { KbEditor } from './kb-editor.js';

/**
 * Юнит-тесты визуального редактора `KbEditor` (Tiptap v3 + `@tiptap/markdown`) (#1208):
 * загрузка Markdown с заголовками/таблицей/выноской, переключение в режим Markdown
 * и сохранение обновлённого текста с комментарием к правке.
 */
describe('KbEditor', () => {
  it('открывает Markdown в визуальном режиме, переключается в Markdown и сохраняет правку', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    const onDirtyChange = vi.fn();

    render(
      <KbEditor
        initialTitle="Тестовая статья"
        initialMarkdown={
          '## Глава\n\n> [!TIP]\n> Совет по работе\n\n| Поле | Значение |\n| --- | --- |\n| А | Б |'
        }
        attachments={[]}
        saving={false}
        conflict={null}
        onSave={onSave}
        onCancel={onCancel}
        onLoadFresh={vi.fn()}
        onUploadFile={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    );

    // Переключение Редактор ↔ Markdown без единой правки НЕ должно помечать документ изменённым.
    fireEvent.click(screen.getByRole('button', { name: ui.kb.modeMarkdown }));
    const textarea = screen.getByRole('textbox', {
      name: ui.kb.modeMarkdown,
    }) as HTMLTextAreaElement;
    expect(textarea.value).toContain('Глава');
    expect(textarea.value).toContain('[!TIP]');
    expect(textarea.value).toContain('| Поле | Значение |');
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);

    // После правки заголовка и текста редактор становится dirty и сохраняет новые данные.
    const titleInput = screen.getByPlaceholderText(ui.kb.titlePlaceholder) as HTMLInputElement;
    expect(titleInput.value).toBe('Тестовая статья');
    fireEvent.change(titleInput, { target: { value: 'Обновлённая статья' } });
    fireEvent.change(textarea, { target: { value: '## Новая глава\n\nТекст после правки' } });
    await waitFor(() => {
      expect(onDirtyChange).toHaveBeenCalledWith(true);
    });

    fireEvent.click(screen.getByRole('button', { name: ui.kb.save }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        title: 'Обновлённая статья',
        contentMarkdown: '## Новая глава\n\nТекст после правки',
        changeNote: null,
        forceOverwrite: false,
      });
    });
  });
});
