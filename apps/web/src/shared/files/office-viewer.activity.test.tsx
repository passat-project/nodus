// @vitest-environment jsdom
import { Activity, type ComponentProps } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OfficeViewer } from './office-viewer.js';

type OfficeSession = ComponentProps<typeof OfficeViewer>['session'];

const destroyEditor = vi.fn();
const docEditorCtor = vi.fn(function DocEditorMock() {
  return { destroyEditor };
});

const SESSION: OfficeSession = {
  document: {
    fileType: 'docx',
    key: 'doc-key-1',
    title: 'ТЗ.docx',
    url: 'http://localhost/file-1',
  },
  documentType: 'word',
  editorConfig: {
    mode: 'view',
    lang: 'ru',
    user: { id: 'u1', name: 'Тест' },
  },
  token: 'stale-jwt-token',
} as unknown as OfficeSession;

beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as { DocsAPI?: unknown }).DocsAPI = { DocEditor: docEditorCtor };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { DocsAPI?: unknown }).DocsAPI;
});

describe('OfficeViewer fail-closed ревалидация под React <Activity> (#1992)', () => {
  it('при reattach после скрытия и отказе onRequestRefresh НЕ открывает редактор со старым JWT, а вызывает onEngineError', async () => {
    const onRequestRefresh = vi.fn<() => Promise<OfficeSession | null>>().mockResolvedValue(null);
    const onEngineError = vi.fn();
    const onOutdated = vi.fn();

    const renderView = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <OfficeViewer
          session={SESSION}
          onOutdated={onOutdated}
          onEngineError={onEngineError}
          onRequestRefresh={onRequestRefresh}
        />
      </Activity>
    );

    const { rerender } = render(renderView('visible'));
    await waitFor(() => expect(docEditorCtor).toHaveBeenCalledTimes(1));

    // Скрываем вкладку — редактор уничтожается.
    act(() => {
      rerender(renderView('hidden'));
    });
    expect(destroyEditor).toHaveBeenCalledTimes(1);

    // Возвращаем вкладку, сервер отозвал доступ (onRequestRefresh -> null): fail-closed!
    act(() => {
      rerender(renderView('visible'));
    });
    await waitFor(() => expect(onRequestRefresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onEngineError).toHaveBeenCalledTimes(1));
    expect(docEditorCtor).toHaveBeenCalledTimes(1);
  });
});
