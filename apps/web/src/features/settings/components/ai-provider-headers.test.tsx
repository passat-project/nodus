// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { HeadersEditor } from './ai-provider-headers.js';

/** Проверка редактора HTTP-заголовков провайдера ИИ (вынесено из `ai-provider-dialog.test.tsx`, I5). */
describe('HeadersEditor', () => {
  afterEach(() => cleanup());

  it('удаление заголовка внутри формы не вызывает onSubmit формы', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const onChange = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <HeadersEditor headers={[{ name: 'X-Test', value: '1' }]} onChange={onChange} />
      </form>,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.common.remove }));

    expect(onChange).toHaveBeenCalledWith([]);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
