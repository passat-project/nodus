// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { useViewerPrefs } from './viewer-prefs.js';

afterEach(() => {
  useViewerPrefs.setState({ pdfPaperInDark: 'dark' });
});

describe('useViewerPrefs (#1652)', () => {
  it('по умолчанию держит тёмный лист и переключается между dark и light', () => {
    expect(useViewerPrefs.getState().pdfPaperInDark).toBe('dark');
    useViewerPrefs.getState().togglePdfPaperInDark();
    expect(useViewerPrefs.getState().pdfPaperInDark).toBe('light');
    useViewerPrefs.getState().togglePdfPaperInDark();
    expect(useViewerPrefs.getState().pdfPaperInDark).toBe('dark');
    useViewerPrefs.getState().setPdfPaperInDark('light');
    expect(useViewerPrefs.getState().pdfPaperInDark).toBe('light');
  });
});
