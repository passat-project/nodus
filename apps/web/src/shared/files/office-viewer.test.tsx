// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Config, DocEditor } from '@onlyoffice/doceditor-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type OfficeSession } from '@nodus/contracts';

import { OfficeViewer } from './office-viewer.js';

/** Базовая фикстура сессии ONLYOFFICE для рендера OfficeViewer. */
const sampleSession: OfficeSession = {
  fileId: '00000000-0000-4000-8000-000000000010',
  name: 'Договор.docx',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 4096,
  version: 1,
  mode: 'view',
  canEdit: true,
  documentType: 'word',
  document: {
    fileType: 'docx',
    key: 'file-key-v1',
    title: 'Договор.docx',
    url: 'https://api.local/files/10/content',
    permissions: { edit: false, download: true, print: true },
  },
  editorConfig: {
    mode: 'view',
    lang: 'ru',
    callbackUrl: 'https://api.local/files/10/callback',
    user: { id: 'u-1', name: 'Иван Петров' },
    customization: {
      forcesave: true,
      compactHeader: true,
      about: false,
      feedback: false,
      plugins: false,
    },
  },
  token: 'jwt-header.jwt-payload.jwt-signature',
};

/** Помощник для создания стандартного набора пропсов-колбэков OfficeViewer. */
function makeHandlers() {
  return {
    onOutdated: vi.fn(),
    onEngineError: vi.fn(),
    onRequestRefresh: vi.fn<() => Promise<OfficeSession | null>>().mockResolvedValue(null),
  };
}

/** Ищет добавленный загрузчиком скрипт ONLYOFFICE в document.head. */
function findDocsScript(): HTMLScriptElement | null {
  return document.head.querySelector('script[src="/web-apps/apps/api/documents/api.js"]');
}

describe('OfficeViewer — загрузка DocsAPI и жизненный цикл редактора', () => {
  beforeEach(() => {
    delete window.DocsAPI;
    document.head.querySelectorAll('script').forEach((node) => node.remove());
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete window.DocsAPI;
    document.head.querySelectorAll('script').forEach((node) => node.remove());
  });

  // Важно: тесты с ошибками загрузки идут до успешной загрузки скрипта,
  // т.к. fail() сбрасывает модульный кэш docsApiPromise, а успешный onload — нет.
  it('вызывает onEngineError и удаляет скрипт, если onload сработал без window.DocsAPI.DocEditor', async () => {
    const handlers = makeHandlers();
    render(<OfficeViewer session={sampleSession} {...handlers} />);

    const script = findDocsScript();
    expect(script).not.toBeNull();
    expect(screen.getByText(ui.files.officePreparing)).toBeTruthy();

    act(() => {
      script?.onload?.(new Event('load'));
    });

    await waitFor(() => {
      expect(handlers.onEngineError).toHaveBeenCalledTimes(1);
    });
    expect(findDocsScript()).toBeNull();
  });

  it('срабатывает таймаут загрузки скрипта (18 с), скрипт удаляется и вызывается onEngineError', async () => {
    vi.useFakeTimers();
    const handlers = makeHandlers();
    render(<OfficeViewer session={sampleSession} {...handlers} />);

    expect(findDocsScript()).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(18_000);
    });

    expect(handlers.onEngineError).toHaveBeenCalledTimes(1);
    expect(findDocsScript()).toBeNull();
  });

  it('успешно загружает скрипт с window.DocsAPI.DocEditor, создаёт редактор и скрывает оверлей', async () => {
    const handlers = makeHandlers();
    const destroyEditor = vi.fn();
    let capturedId = '';
    const capturedConfigs: Config[] = [];

    const DocEditorMock = vi.fn(function (this: DocEditor, id: string, config: Config) {
      capturedId = id;
      capturedConfigs.push(config);
      this.destroyEditor = destroyEditor;
      this.refreshFile = vi.fn();
    }) as unknown as new (id: string, config: Config) => DocEditor;

    render(<OfficeViewer session={sampleSession} {...handlers} />);

    const script = findDocsScript();
    expect(script).not.toBeNull();

    window.DocsAPI = { DocEditor: DocEditorMock };
    act(() => {
      script?.onload?.(new Event('load'));
    });

    await waitFor(() => {
      expect(screen.queryByText(ui.files.officePreparing)).toBeNull();
    });
    expect(DocEditorMock).toHaveBeenCalledTimes(1);
    expect(capturedId).toMatch(/^oo-editor-/);
    expect(capturedConfigs[0]?.token).toBe(sampleSession.token);
    expect(capturedConfigs[0]?.document?.key).toBe(sampleSession.document.key);
    expect(handlers.onEngineError).not.toHaveBeenCalled();
  });

  it('игнорирует колбэки events (if (cancelled) return) после размонтирования компонента', async () => {
    let capturedEvents: Config['events'] | undefined;
    let deferredResolve: ((value: OfficeSession | null) => void) | undefined;
    const refreshFile = vi.fn();
    const destroyEditor = vi.fn();

    const DocEditorMock = vi.fn(function (this: DocEditor, _id: string, config: Config) {
      capturedEvents = config.events;
      this.destroyEditor = destroyEditor;
      this.refreshFile = refreshFile;
    }) as unknown as new (id: string, config: Config) => DocEditor;
    window.DocsAPI = { DocEditor: DocEditorMock };

    const handlers = makeHandlers();
    handlers.onRequestRefresh.mockImplementation(
      () =>
        new Promise<OfficeSession | null>((resolve) => {
          deferredResolve = resolve;
        }),
    );

    const { unmount } = render(<OfficeViewer session={sampleSession} {...handlers} />);
    await waitFor(() => {
      expect(capturedEvents).toBeDefined();
    });

    // Запускаем onRequestRefreshFile до размонтирования, чтобы проверить cancelled в .then(fresh).
    act(() => {
      capturedEvents?.onRequestRefreshFile?.();
    });

    unmount();
    expect(destroyEditor).toHaveBeenCalledTimes(1);

    // Прямые вызовы событий после unmount не должны пробрасываться в пропсы.
    act(() => {
      capturedEvents?.onDocumentReady?.();
      capturedEvents?.onError?.({ data: { errorCode: 500 } });
      capturedEvents?.onOutdatedVersion?.();
      capturedEvents?.onRequestRefreshFile?.();
    });

    // Резолвим отложенный onRequestRefresh уже после размонтирования — refreshFile не вызывается.
    await act(async () => {
      deferredResolve?.(sampleSession);
      await Promise.resolve();
    });

    expect(handlers.onEngineError).not.toHaveBeenCalled();
    expect(handlers.onOutdated).not.toHaveBeenCalled();
    expect(handlers.onRequestRefresh).toHaveBeenCalledTimes(1);
    expect(refreshFile).not.toHaveBeenCalled();
  });

  it('перехватывает исключение destroyEditor() в try/catch при размонтировании', async () => {
    const destroyEditor = vi.fn(() => {
      throw new Error('destroy failure');
    });
    const DocEditorMock = vi.fn(function (this: DocEditor) {
      this.destroyEditor = destroyEditor;
      this.refreshFile = vi.fn();
    }) as unknown as new (id: string, config: Config) => DocEditor;
    window.DocsAPI = { DocEditor: DocEditorMock };

    const handlers = makeHandlers();
    const { unmount } = render(<OfficeViewer session={sampleSession} {...handlers} />);

    await waitFor(() => {
      expect(DocEditorMock).toHaveBeenCalledTimes(1);
    });

    expect(() => unmount()).not.toThrow();
    expect(destroyEditor).toHaveBeenCalledTimes(1);
  });

  it('пробрасывает активные события (onOutdatedVersion, onError, onRequestRefreshFile) и кнопку полного экрана', async () => {
    let capturedEvents: Config['events'] | undefined;
    const refreshFile = vi.fn();
    const DocEditorMock = vi.fn(function (this: DocEditor, _id: string, config: Config) {
      capturedEvents = config.events;
      this.destroyEditor = vi.fn();
      this.refreshFile = refreshFile;
    }) as unknown as new (id: string, config: Config) => DocEditor;
    window.DocsAPI = { DocEditor: DocEditorMock };

    const handlers = makeHandlers();
    const freshSession: OfficeSession = {
      ...sampleSession,
      version: 2,
      token: 'fresh-jwt-token-0123456789',
    };
    handlers.onRequestRefresh.mockResolvedValueOnce(freshSession);
    const onFullscreen = vi.fn();

    render(<OfficeViewer session={sampleSession} {...handlers} onFullscreen={onFullscreen} />);

    await waitFor(() => {
      expect(capturedEvents).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: ui.files.fullscreen }));
    expect(onFullscreen).toHaveBeenCalledTimes(1);

    await act(async () => {
      capturedEvents?.onOutdatedVersion?.();
      capturedEvents?.onError?.({ data: { errorCode: 500, errorDescription: 'boom' } });
      capturedEvents?.onRequestRefreshFile?.();
      await Promise.resolve();
    });

    expect(handlers.onOutdated).toHaveBeenCalledTimes(1);
    expect(handlers.onEngineError).toHaveBeenCalledTimes(1);
    expect(refreshFile).toHaveBeenCalledWith(
      expect.objectContaining({ token: freshSession.token, documentType: 'word' }),
    );
  });
});
