// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ui } from '@nodus/contracts';

vi.mock('./ai-provider-models.js', () => ({
  AiProviderModels: (props: {
    onChange: (patch: { models: Array<{ id: string; enabled: boolean }> }) => void;
  }) => (
    <div data-testid="provider-models">
      <button type="button" onClick={() => props.onChange({ models: [] })}>
        clear-models-test
      </button>
    </div>
  ),
}));

import { AiProviderDialog } from './ai-provider-dialog.js';
import type { ProviderDraft } from './ai-provider-columns.js';
import { model, provider } from './ai-provider-test-fixtures.js';

const strings = ui.assistant.settings;

/** Рендерит окно правки провайдера с моками обработчиков. */
function renderEdit(
  draft: ProviderDraft,
  options: { defaultProviderId?: string | null; defaultModelId?: string | null } = {},
) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(
    <AiProviderDialog
      mode={{ kind: 'edit', provider: draft }}
      defaultProviderId={options.defaultProviderId ?? null}
      defaultModelId={options.defaultModelId ?? null}
      instructions="Будь краток"
      onClose={onClose}
      onCreate={vi.fn()}
      onApply={onApply}
    />,
  );
  return { onApply, onClose };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AiProviderDialog — валидация заголовков, дефолтной модели и закрытия (W2-06-3, #1920)', () => {
  it('пустой заголовок отбрасывается при сохранении, а невалидный блокирует отправку', async () => {
    const { onApply, onClose } = renderEdit(provider());
    fireEvent.click(screen.getByRole('button', { name: strings.addHeader }));
    fireEvent.change(screen.getByRole('textbox', { name: strings.name }), {
      target: { value: 'Новое имя' },
    });

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    expect(onApply).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ name: 'Новое имя', headers: [] }),
      expect.any(Object),
      expect.any(String),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

    cleanup();
    renderEdit(provider());
    fireEvent.click(screen.getByRole('button', { name: strings.addHeader }));
    fireEvent.change(screen.getAllByRole('textbox', { name: strings.headerValue })[0]!, {
      target: { value: 'only-value' },
    });
    expect(
      (screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Укажите имя заголовка');
  });

  it('удаление дефолтной модели сбрасывает выбор и блокирует сохранение; ошибка PUT не закрывает окно', async () => {
    const draft = provider({ models: [model({ id: 'm-1', enabled: true })] });
    const { onApply, onClose } = renderEdit(draft, {
      defaultProviderId: draft.id,
      defaultModelId: 'm-1',
    });

    fireEvent.click(screen.getByRole('button', { name: 'clear-models-test' }));
    expect(screen.getByRole('alert').textContent).toBe(strings.defaultModelRequired);
    expect(
      (screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getAllByRole('switch')[1]!);
    onApply.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });
});
