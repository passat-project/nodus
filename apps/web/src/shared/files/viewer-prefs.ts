import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { viewerPrefsEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';

/** Режим отображения листа PDF-документа (писем, сканов, вложений) в тёмной теме:
 *  'dark' — инвертированный тёмный лист (по умолчанию, чтобы ночью не слепить глаза);
 *  'light' — оригинальный белый лист бумаги при сохранении тёмного интерфейса портала. */
export type PdfDarkPaperMode = 'dark' | 'light';

interface ViewerPrefsState {
  pdfPaperInDark: PdfDarkPaperMode;
  setPdfPaperInDark: (mode: PdfDarkPaperMode) => void;
  togglePdfPaperInDark: () => void;
}

/** Персональные настройки просмотрщика документов (`nodus-viewer-prefs-v1`). */
export const useViewerPrefs = create<ViewerPrefsState>()(
  persist(
    (set) => ({
      pdfPaperInDark: 'dark',
      setPdfPaperInDark: (pdfPaperInDark) => set({ pdfPaperInDark }),
      togglePdfPaperInDark: () =>
        set((state) => ({
          pdfPaperInDark: state.pdfPaperInDark === 'dark' ? 'light' : 'dark',
        })),
    }),
    {
      name: 'nodus-viewer-prefs-v1',
      version: 1,
      merge: zodPersistMerge<ViewerPrefsState>(viewerPrefsEnvelopeSchema),
    },
  ),
);
