// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ComposerClipMenu } from './composer-clip-menu.js';

/**
 * Скрепка композера (#620): попап открывается НАВЕДЕНИЕМ без зажатой кнопки
 * мыши и фокусом с клавиатуры; drag-выделение текста (mouseenter с buttons=1)
 * панель не открывает. Клик по скрепке — сразу проводник «Все файлы».
 *
 * #1558 п.4: после выбора файлов каретка возвращается в текст — печатать
 * можно сразу, без клика в поле.
 */

const addFiles = vi.fn();
const focusWhenFree = vi.fn();

vi.mock('./composer-files.js', () => ({ addFiles: (k: string, f: File[]) => addFiles(k, f) }));
vi.mock('./composer-focus.js', () => ({ focusComposerWhenFree: (k: string) => focusWhenFree(k) }));

function fileAt(name: string): File {
  return new File(['x'], name, { type: 'text/plain' });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function setup() {
  render(<ComposerClipMenu draftKey="test-draft" islandRef={{ current: null }} align="self-end" />);
  const clip = screen.getByRole('button', { name: 'Прикрепить файл' });
  fireEvent.focus(clip);
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  return { clip, input };
}

describe('ComposerClipMenu — каретка после вложений (#1558 п.4)', () => {
  it('выбор файлов возвращает фокус в текст (focusComposerWhenFree)', async () => {
    const { input } = setup();
    expect(await screen.findByRole('menu')).not.toBeNull();
    fireEvent.change(input, { target: { files: [fileAt('a.txt')] } });
    expect(addFiles).toHaveBeenCalled();
    expect(focusWhenFree).toHaveBeenCalledWith('test-draft');
  });
});
