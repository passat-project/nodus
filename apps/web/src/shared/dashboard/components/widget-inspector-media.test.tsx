// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type DashboardWidget } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

import {
  DashboardRuntimeProvider,
  type DashboardRuntimeContextValue,
} from '../model/dashboard-runtime.js';
import { WidgetInspectorMedia } from './widget-inspector-media.js';

type MediaWidget = Extract<DashboardWidget, { kind: 'media' }>;

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
  mocks.toastError.mockReset();
});

function makeMediaWidget(overrides: Partial<MediaWidget> = {}): MediaWidget {
  return {
    id: 'w-media-1',
    kind: 'media',
    title: 'Галерея',
    layout: { x: 0, y: 0, w: 6, h: 4 },
    displayMode: 'single',
    fit: 'cover',
    autoPlaySeconds: 0,
    items: [],
    ...overrides,
  };
}

function renderWithRuntime(
  uiNode: ReactNode,
  uploadMedia?: DashboardRuntimeContextValue['uploadMedia'],
) {
  const runtime: DashboardRuntimeContextValue = {
    queryPrefix: 'test',
    queryWidget: vi.fn(),
    uploadMedia,
  };
  return render(<DashboardRuntimeProvider value={runtime}>{uiNode}</DashboardRuntimeProvider>);
}

/** Тесты секции инспектора медиа-виджета (`WidgetInspectorMedia`). */
describe('WidgetInspectorMedia', () => {
  it('добавляет изображение по валидному URL и отклоняет невалидный URL с тостом', () => {
    const onChange = vi.fn();
    renderWithRuntime(<WidgetInspectorMedia widget={makeMediaWidget()} onChange={onChange} />);

    const urlInput = screen.getByPlaceholderText(ui.reports.media.urlPlaceholder);
    const addBtn = urlInput.parentElement?.querySelector('button');
    expect(addBtn).toBeTruthy();

    fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(addBtn!);
    expect(mocks.toastError).toHaveBeenCalledWith(ui.reports.labels.mediaInvalidUrl);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(urlInput, { target: { value: 'https://example.com/photo.png' } });
    fireEvent.click(addBtn!);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            source: 'url',
            url: 'https://example.com/photo.png',
            cacheBustDaily: true,
          }),
        ],
      }),
    );
  });

  it('переключает режим отображения на grid и carousel с настройкой autoPlaySeconds', () => {
    const onChange = vi.fn();
    const { rerender } = renderWithRuntime(
      <WidgetInspectorMedia widget={makeMediaWidget()} onChange={onChange} />,
    );

    const [modeSelect] = screen.getAllByRole('combobox');
    fireEvent.click(modeSelect!);
    fireEvent.click(screen.getByRole('option', { name: ui.reports.media.displayModes.grid }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ displayMode: 'grid' }));

    fireEvent.click(modeSelect!);
    fireEvent.click(screen.getByRole('option', { name: ui.reports.media.displayModes.carousel }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ displayMode: 'carousel' }));

    rerender(
      <DashboardRuntimeProvider value={{ queryPrefix: 'test', queryWidget: vi.fn() }}>
        <WidgetInspectorMedia
          widget={makeMediaWidget({ displayMode: 'carousel', autoPlaySeconds: 5 })}
          onChange={onChange}
        />
      </DashboardRuntimeProvider>,
    );
    const autoPlayInput = screen.getByDisplayValue('5');
    fireEvent.change(autoPlayInput, { target: { value: '10' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ autoPlaySeconds: 10 }));
  });

  it('обновляет подпись элемента и удаляет его из списка', () => {
    const onChange = vi.fn();
    const widget = makeMediaWidget({
      items: [
        {
          id: 'm-1',
          source: 'url',
          url: 'https://example.com/1.png',
          cacheBustDaily: false,
          caption: 'Старая подпись',
        },
      ],
    });
    renderWithRuntime(<WidgetInspectorMedia widget={widget} onChange={onChange} />);

    const captionInput = screen.getByPlaceholderText(ui.reports.media.captionLabel);
    fireEvent.change(captionInput, { target: { value: 'Фасад корпуса А' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [expect.objectContaining({ id: 'm-1', caption: 'Фасад корпуса А' })],
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.reports.aria.removeImage }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ items: [] }));
  });

  it('загружает файл через runtime.uploadMedia и показывает тост при ошибке', async () => {
    const onChange = vi.fn();
    const uploadMedia = vi.fn().mockResolvedValue({ fileId: 'file-1234-uuid', url: '/files/1' });
    const { container } = renderWithRuntime(
      <WidgetInspectorMedia widget={makeMediaWidget()} onChange={onChange} />,
      uploadMedia,
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['png'], 'facade-view.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(uploadMedia).toHaveBeenCalledWith(file);
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          items: [
            expect.objectContaining({
              source: 'file',
              fileId: 'file-1234-uuid',
              caption: 'facade-view',
            }),
          ],
        }),
      );
    });

    uploadMedia.mockRejectedValueOnce(new Error('upload failed'));
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(ui.reports.labels.mediaUploadError);
    });
  });
});
