// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KB_FILE_TOKEN_PREFIX, ui } from '@nodus/contracts';

import { KbBubbleMenu } from './kb-bubble-menu.js';
import { KbEditor } from './kb-editor.js';

/**
 * Юнит-тесты визуального редактора `KbEditor` (Tiptap v3 + `@tiptap/markdown`) (#1208):
 * загрузка Markdown с заголовками/таблицей/выноской, переключение в режим Markdown без ложного dirty,
 * блокировка внешних/data: изображений (ADR-0059), меню действий таблицы и плавающая панель на выделении.
 */
describe('KbEditor', () => {
  afterEach(() => cleanup());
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
    const mdToggle = screen.getByRole('button', { name: ui.kb.modeMarkdown });
    fireEvent.click(mdToggle);
    const textarea = screen.getByRole('textbox', {
      name: ui.kb.modeMarkdown,
    }) as HTMLTextAreaElement;
    expect(textarea.value).toContain('Глава');
    expect(textarea.value).toContain('[!TIP]');
    expect(textarea.value).toContain('| Поле | Значение |');
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    // Обратный возврат в визуальный режим и снова в Markdown тоже сохраняет чистый статус.
    fireEvent.click(mdToggle);
    fireEvent.click(mdToggle);
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    const textareaAgain = screen.getByRole('textbox', {
      name: ui.kb.modeMarkdown,
    }) as HTMLTextAreaElement;

    // После правки заголовка и текста редактор становится dirty и сохраняет новые данные.
    const titleInput = screen.getByPlaceholderText(ui.kb.titlePlaceholder) as HTMLInputElement;
    expect(titleInput.value).toBe('Тестовая статья');
    fireEvent.change(titleInput, { target: { value: 'Обновлённая статья' } });
    fireEvent.change(textareaAgain, { target: { value: '## Новая глава\n\nТекст после правки' } });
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

  it('блокирует внешние и data: изображения в визуальном редакторе, но рендерит подтверждённое вложение', async () => {
    const fileId = '00000000-0000-4000-8000-00000000f101';
    const signedUrl = `/api/v1/files/${fileId}/content?exp=100&sig=ok`;
    const md = [
      `![Своя](${KB_FILE_TOKEN_PREFIX}${fileId})`,
      '![Внешняя](https://evil.example/pixel.png)',
      '![SVG](data:image/svg+xml;base64,PHN2Zz4=)',
    ].join('\n\n');

    const { container } = render(
      <KbEditor
        initialTitle="Картинки"
        initialMarkdown={md}
        attachments={[
          {
            fileId,
            token: `${KB_FILE_TOKEN_PREFIX}${fileId}`,
            name: 'ok.png',
            mime: 'image/png',
            size: 120,
            url: signedUrl,
            createdAt: '2026-12-02T10:00:00.000Z',
          },
        ]}
        saving={false}
        conflict={null}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onLoadFresh={vi.fn()}
        onUploadFile={vi.fn()}
      />,
    );

    await waitFor(() => {
      const imgs = container.querySelectorAll('img');
      expect(imgs).toHaveLength(1);
      expect(imgs[0]?.getAttribute('src')).toBe(signedUrl);
    });
    expect(container.querySelectorAll('[data-kb-blocked-image="true"]').length).toBe(2);
  });

  it('оставляет «+ » текстом, экранирует его при сохранении и не теряет # в БЗ (#1790)', async () => {
    const { container } = render(
      <KbEditor
        initialTitle="Символы"
        initialMarkdown={'+ Плюс\n\n- Минус\n\n# Глава'}
        attachments={[]}
        saving={false}
        conflict={null}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onLoadFresh={vi.fn()}
        onUploadFile={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector('h1')?.textContent).toBe('Глава');
      expect(container.querySelectorAll('li')).toHaveLength(1);
    });
    expect(container.textContent).toContain('+ Плюс');
    expect(container.querySelector('li')?.textContent).toBe('Минус');

    fireEvent.click(screen.getByRole('button', { name: ui.kb.modeMarkdown }));
    const textarea = screen.getByRole('textbox', {
      name: ui.kb.modeMarkdown,
    }) as HTMLTextAreaElement;
    expect(textarea.value).toContain('\\+ Плюс');
    expect(textarea.value).toContain('- Минус');
    expect(textarea.value).toContain('# Глава');

    fireEvent.click(screen.getByRole('button', { name: ui.kb.modeMarkdown }));
    await waitFor(() => {
      expect(container.textContent).toContain('+ Плюс');
      expect(container.querySelectorAll('li')).toHaveLength(1);
    });
  });

  it('активирует меню строк/столбцов таблицы и плавающую панель при перемещении выделения', async () => {
    const { container } = render(
      <KbEditor
        initialTitle="Таблица"
        initialMarkdown={'Абзац для выделения\n\n| Поле | Значение |\n| --- | --- |\n| А | Б |'}
        attachments={[]}
        saving={false}
        conflict={null}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onLoadFresh={vi.fn()}
        onUploadFile={vi.fn()}
      />,
    );

    // Проверяем, что таблица отрендерилась и выбор ячейки обновляет состояние тулбара (shouldRerenderOnTransaction).
    const cell = await waitFor(() => {
      const td = container.querySelector('td');
      expect(td).not.toBeNull();
      return td!;
    });

    // Устанавливаем DOM-выделение внутрь ячейки таблицы и уведомляем ProseMirror.
    const range = document.createRange();
    range.selectNodeContents(cell);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.mouseUp(cell);
    document.dispatchEvent(new Event('selectionchange'));

    // Открываем меню таблицы и проверяем, что кнопка таблицы доступна.
    const tableBtn = screen.getByRole('button', { name: ui.kb.toolbar.table });
    fireEvent.pointerDown(tableBtn, { button: 0, ctrlKey: false });
    expect(await screen.findByText(/3×3/)).toBeTruthy();
  });

  it('KbBubbleMenu рендерит плавающую панель форматирования при непустом выделении текста', () => {
    const run = vi.fn().mockReturnValue(true);
    const chainObj: Record<string, unknown> = { run };
    for (const m of [
      'focus',
      'toggleBold',
      'toggleItalic',
      'toggleStrike',
      'toggleCode',
      'toggleHeading',
      'extendMarkRange',
      'setLink',
      'unsetLink',
    ]) {
      chainObj[m] = vi.fn().mockReturnValue(chainObj);
    }
    const fakeEditor = {
      state: {
        selection: { empty: false, from: 1, to: 6 },
        doc: { textBetween: () => 'текст' },
      },
      view: {
        coordsAtPos: () => ({ top: 120, left: 200, right: 260, bottom: 140 }),
      },
      isActive: vi.fn((name: string) => name === 'bold'),
      getAttributes: vi.fn(() => ({ href: '' })),
      chain: () => chainObj,
    };

    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('https://nodus.by');
    render(<KbBubbleMenu editor={fakeEditor as never} />);

    const toolbar = screen.getByTestId('kb-bubble-menu');
    expect(toolbar).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.bold }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.italic }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.strike }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.code }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.heading2 }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.heading3 }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.link }));
    expect(run).toHaveBeenCalledTimes(7);

    // Protocol-relative ссылка `//evil.example` отклоняется без вызова setLink.
    promptSpy.mockReturnValueOnce('//evil.example');
    fireEvent.click(screen.getByRole('button', { name: ui.kb.toolbar.link }));
    expect(run).toHaveBeenCalledTimes(7);
    promptSpy.mockRestore();
  });
});
