// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { getDocument } from 'pdfjs-dist';

import { PDFJS_WASM_BASE } from './pdfjs-wasm-url.js';
import { PdfViewer } from './pdf-viewer.js';
import { useViewerPrefs } from './viewer-prefs.js';

// Загрузка навсегда pending: тестируется только аргумент getDocument —
// рендер страниц (canvas) вне скоупа, компонент остаётся в загрузке.
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({
    promise: new Promise(() => undefined),
    destroy: vi.fn(),
  })),
}));

afterEach(() => {
  delete document.documentElement.dataset.theme;
  useViewerPrefs.setState({ pdfPaperInDark: 'dark' });
});

/** #617: pdf.js 6.x грузит WASM-декодеры сканов (JBIG2/CCITT/JPX) по
 *  требованию — без базы wasmUrl битональные сканы рендерятся мусором. */
describe('PdfViewer: база WASM-декодеров (#617) и цвет листа в тёмной теме', () => {
  it('getDocument получает wasmUrl', () => {
    render(<PdfViewer url="/files/scan.pdf" fileName="scan.pdf" />);
    expect(getDocument).toHaveBeenCalledWith({
      url: '/files/scan.pdf',
      wasmUrl: PDFJS_WASM_BASE,
    });
  });

  it('в светлой теме не показывает переключатель листа', () => {
    render(<PdfViewer url="/files/letter.pdf" fileName="letter.pdf" />);
    expect(screen.queryByRole('button', { name: 'Белый лист' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Тёмный лист' })).toBeNull();
  });

  it('в тёмной теме по умолчанию тёмный лист, клик переключает и запоминает белый лист', () => {
    document.documentElement.dataset.theme = 'dark';
    const { container, unmount } = render(
      <PdfViewer url="/files/letter.pdf" fileName="letter.pdf" />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.pdfPaper).toBeUndefined();

    const toLightBtn = screen.getByRole('button', { name: 'Белый лист' });
    fireEvent.click(toLightBtn);
    expect(root.dataset.pdfPaper).toBe('light');
    expect(useViewerPrefs.getState().pdfPaperInDark).toBe('light');
    expect(screen.getByRole('button', { name: 'Тёмный лист' })).toBeTruthy();

    // Повторный рендер (новый документ) сразу открывается с запомненным белым листом.
    unmount();
    const next = render(<PdfViewer url="/files/next.pdf" fileName="next.pdf" />);
    expect((next.container.firstElementChild as HTMLElement).dataset.pdfPaper).toBe('light');
  });
});
