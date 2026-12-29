// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ui } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { AttachmentViewer } from './attachment-viewer.js';
import { useViewerStore, type ViewerTarget } from './viewer-store.js';

// Хук закрытия при уходе из раздела (#1544) читает useRouterState —
// канон тестов: мок роутера с управляемым pathname (canon mobile-bottom-nav).
let mockPathname = '/chat';

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: mockPathname } }),
}));

// Офисный конфиг/сессия — вне скоупа теста: движок выключен, реестр
// отдаёт медиа/документ локально (без сети).
vi.mock('./api.js', () => ({
  officeKeys: {
    config: ['files', 'office-config'],
    session: (fileId: string, mode: string) => ['files', fileId, mode],
  },
  useOfficeConfig: () => ({ data: { enabled: false, editEnabled: false, maxViewBytes: 0 } }),
  useOfficeSession: () => ({ data: null }),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const target = (overrides: Partial<ViewerTarget>): ViewerTarget => ({
  fileId: '00000000-0000-4000-8000-000000000001',
  name: 'файл',
  mime: 'video/mp4',
  size: 1000,
  url: '/files/roll.mp4',
  ...overrides,
});

function renderViewer() {
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AttachmentViewer />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  useViewerStore.setState({ target: null, returnFocus: null });
});

/** #787: видео — кинозал, остальные файлы — прежняя карточка. */
describe('AttachmentViewer — выбор оболочки по типу файла (#787)', () => {
  it('видео открывается кинозалом: тёмный диалог и плеер, без шапки карточки', () => {
    useViewerStore.setState({ target: target({ name: 'ролик.mp4' }) });
    renderViewer();

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('bg-neutral-900/80');
    expect(dialog.querySelector('video')).not.toBeNull();
    // Шапка карточки файла (h-14) — хром документов, у кинозала её нет.
    expect(dialog.querySelector('header.h-14')).toBeNull();
    expect(screen.getByText('ролик.mp4')).toBeTruthy();
  });

  it('картинка остаётся в карточке файла: шапка с именем и прежняя сцена', () => {
    useViewerStore.setState({
      target: target({ name: 'снимок.png', mime: 'image/png', url: '/files/shot.png' }),
    });
    renderViewer();

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).not.toContain('bg-neutral-900');
    expect(dialog.querySelector('header.h-14')).not.toBeNull();
    expect(dialog.querySelector('img')).not.toBeNull();
  });

  it('Esc в открытом меню скорости закрывает только меню, кинозал остаётся', async () => {
    useViewerStore.setState({ target: target({ name: 'ролик.mp4' }) });
    renderViewer();

    fireEvent.click(screen.getByRole('button', { name: ui.files.playbackSpeed }));
    expect(await screen.findByRole('button', { name: /1\.5x/ })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('button', { name: /1\.5x/ })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'ролик.mp4' })).toBeTruthy();
  });

  it('после закрытия возвращает фокус триггеру (#1005)', () => {
    function Host() {
      const open = useViewerStore((s) => s.open);
      return (
        <button type="button" onClick={() => open(target({ name: 'ролик.mp4' }))}>
          открыть
        </button>
      );
    }
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <Host />
          <AttachmentViewer />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole('button', { name: 'открыть' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.querySelector('video')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.files.close }));
    expect(document.activeElement).toBe(trigger);
  });
});

/** Один Esc = один слой (#1021): вьюер гасит клавишу — карточка сущности под
 *  плеером тем же нажатием не закрывается (второй Esc — её). */
describe('AttachmentViewer: Esc закрывает только вьюер (#1021)', () => {
  function pressEscape(): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(event);
    return event;
  }

  it('Esc закрывает вьюер и preventDefault+stopPropagation — карточка под ним цела', () => {
    useViewerStore.setState({ target: target({ name: 'ролик.mp4' }) });
    renderViewer();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(dialog.dataset.slot).toBe('dialog-content');

    const event = pressEscape();
    expect(event.defaultPrevented).toBe(true);
    expect(useViewerStore.getState().target).toBeNull();
  });

  it('вьюер изображения тоже помечен data-slot="dialog-content" для мобильной кнопки «Назад» (#1655)', () => {
    useViewerStore.setState({ target: target({ name: 'схема.png', mime: 'image/png' }) });
    renderViewer();
    const dialog = screen.getByRole('dialog');
    expect(dialog.dataset.slot).toBe('dialog-content');

    const event = pressEscape();
    expect(event.defaultPrevented).toBe(true);
    expect(useViewerStore.getState().target).toBeNull();
  });

  it('второй Esc после закрытия вьюера доходит до карточки: событие уже не гасится', () => {
    useViewerStore.setState({ target: null });
    renderViewer(); // вьюер не открыт — слушателя нет
    const event = pressEscape();
    expect(event.defaultPrevented).toBe(false);
    expect(useViewerStore.getState().target).toBeNull();
  });

  it('другая клавиша вьюер не закрывает', () => {
    useViewerStore.setState({ target: target({ name: 'ролик.mp4' }) });
    renderViewer();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(useViewerStore.getState().target).not.toBeNull();
  });

  it('уход из раздела (смена pathname) закрывает открытый вьюер (#1544)', () => {
    useViewerStore.setState({ target: target({ name: 'смета.pdf', mime: 'application/pdf' }) });
    const { rerender } = renderViewer();
    expect(screen.getByRole('dialog')).toBeTruthy();
    mockPathname = '/tasks';
    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <AttachmentViewer />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(useViewerStore.getState().target).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    mockPathname = '/chat';
  });

  it('кнопка «Открыть в новой вкладке» показывается для PDF, открывает /files/<id> и закрывает слайдер (#2012)', () => {
    const fakeWin = { opener: window } as unknown as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin);
    try {
      useViewerStore.setState({
        target: target({
          fileId: 'pdf-99',
          name: 'Отчёт.pdf',
          mime: 'application/pdf',
          url: '/api/v1/files/pdf-99/content',
        }),
      });
      renderViewer();

      const btn = screen.getByRole('button', { name: ui.files.openInNewTab });
      fireEvent.click(btn);
      expect(openSpy).toHaveBeenCalledWith('/files/pdf-99', '_blank');
      expect(useViewerStore.getState().target).toBeNull();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('для неподдерживаемого архива ZIP кнопка «Открыть в новой вкладке» не показывается (#2012)', () => {
    useViewerStore.setState({
      target: target({
        fileId: 'zip-1',
        name: 'архив.zip',
        mime: 'application/zip',
        url: '/api/v1/files/zip-1/content',
      }),
    });
    renderViewer();
    expect(screen.queryByRole('button', { name: ui.files.openInNewTab })).toBeNull();
  });
});
