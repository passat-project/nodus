// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
  Outlet: () => <div data-testid="file-outlet">document-content</div>,
}));

vi.mock('./app-toaster.js', () => ({
  AppToaster: () => null,
}));

import { FileViewerShell } from './file-viewer-shell.js';

describe('FileViewerShell (/files/$fileId, #2012)', () => {
  afterEach(() => {
    cleanup();
    delete document.documentElement.dataset.appShell;
  });

  it('рендерит чистый полноэкранный контейнер без TopBar/NodeRail и выставляет data-app-shell', () => {
    const view = render(<FileViewerShell />);

    expect(document.documentElement.dataset.appShell).toBe('1');
    expect(document.querySelector('[data-file-viewer-shell="true"]')).not.toBeNull();
    expect(document.querySelector('header[data-topbar]')).toBeNull();
    expect(document.querySelector('[data-soft-frame]')).toBeNull();
    expect(screen.getByTestId('file-outlet')).toBeTruthy();

    view.unmount();
    expect(document.documentElement.dataset.appShell).toBeUndefined();
  });
});
