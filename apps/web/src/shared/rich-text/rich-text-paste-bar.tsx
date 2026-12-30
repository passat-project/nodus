import { lazy, Suspense, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';

import {
  preloadPasteNormalizer,
  type PasteOffer,
  type PasteOfferAction,
} from './rich-text-paste.js';

/** Ленивая загрузка UI плашки: не попадает в стартовый чанк `index-*.js`, пока не вставлен внешний текст. */
const LazyPasteBarView = lazy(() =>
  import('./rich-text-paste-bar-view.js').then((m) => ({ default: m.RichTextPasteBarView })),
);

/** Длительность показа компактной плашки после внешней вставки (как в Telegram Desktop). */
const PASTE_OFFER_TIMEOUT_MS = 8_000;
/** Окно распознавания нажатия `Ctrl+Shift+V` / `Cmd+Shift+V` перед событием `paste`. */
const PLAIN_PASTE_INTENT_MS = 350;

/** Контракт рефа-моста для проброса обработчиков вставки в `useEditor({ editorProps })`. */
export interface RichTextPasteControl {
  showOffer: (offer: PasteOffer) => void;
  markPlainPasteIntent: (event: KeyboardEvent) => void;
  consumePlainPasteIntent: () => boolean;
}

const NOOP_PASTE_CONTROL: RichTextPasteControl = {
  showOffer: () => {},
  markPlainPasteIntent: () => {},
  consumePlainPasteIntent: () => false,
};

/** Создаёт стабильный ref-мост, объявляемый до `useEditor` и связываемый в `useRichTextPasteOffer`. */
export function useRichTextPasteControlRef() {
  return useRef<RichTextPasteControl>(NOOP_PASTE_CONTROL);
}

/**
 * Хук состояния компактной плашки переключения режима вставки (`RichTextPasteBar`, #2042).
 * - Автоматически скрывает плашку через 8 с и мгновенно — при любом следующем изменении текста;
 * - Отслеживает `Ctrl+Shift+V` (в т.ч. на русской раскладке по `event.code === 'KeyV'`)
 *   для принудительной вставки чистого текста без форматирования;
 * - Лениво подгружает обработчик применения действия, чтобы не утяжелять стартовый бандл.
 */
export function useRichTextPasteOffer(
  editor: Editor | null,
  controlRef?: { current: RichTextPasteControl },
) {
  const [offer, setOfferState] = useState<PasteOffer | null>(null);
  const plainPasteAtRef = useRef<number>(0);

  const dismissOffer = useCallback(() => {
    setOfferState(null);
  }, []);

  const showOffer = useCallback((next: PasteOffer) => {
    setOfferState(next);
  }, []);

  /** Фиксирует намерение вставить чистый текст (`Ctrl+Shift+V` / `Cmd+Shift+V`). */
  const markPlainPasteIntent = useCallback((event: KeyboardEvent) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      event.shiftKey &&
      !event.altKey &&
      event.code === 'KeyV'
    ) {
      plainPasteAtRef.current = Date.now();
    }
  }, []);

  /** Потребляет флаг `Ctrl+Shift+V`, если он был установлен менее 350 мс назад. */
  const consumePlainPasteIntent = useCallback((): boolean => {
    const ts = plainPasteAtRef.current;
    plainPasteAtRef.current = 0;
    return ts > 0 && Date.now() - ts <= PLAIN_PASTE_INTENT_MS;
  }, []);

  if (controlRef) {
    controlRef.current = { showOffer, markPlainPasteIntent, consumePlainPasteIntent };
  }

  const applyOffer = useCallback(
    (action: PasteOfferAction) => {
      if (!offer || !editor) return;
      const currentOffer = offer;
      setOfferState(null);
      void import('./rich-text-paste-actions.js').then(({ applyPasteOfferAction }) => {
        applyPasteOfferAction(editor, currentOffer, action);
      });
    },
    [editor, offer],
  );

  // Ленивый прогрев нормализатора внешнего HTML после монтирования редактора (не тормозит старт).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    void preloadPasteNormalizer();
  }, [editor]);

  // Автозакрытие плашки по таймауту.
  useEffect(() => {
    if (!offer) return;
    const timer = window.setTimeout(() => setOfferState(null), PASTE_OFFER_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [offer]);

  // Мгновенно скрываем плашку, как только пользователь продолжил редактировать документ.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const onUpdate = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      setOfferState((current) => (current ? null : current));
    };
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
    };
  }, [editor]);

  return {
    offer,
    showOffer,
    dismissOffer,
    applyOffer,
    markPlainPasteIntent,
    consumePlainPasteIntent,
    /** Готовый набор пропов для `<RichTextPasteBar {...pasteOffer.barProps} />`. */
    barProps: { offer, onApply: applyOffer, onDismiss: dismissOffer },
  };
}

/**
 * Компактная ненавязчивая плашка переключения режима только что вставленного фрагмента (#2042).
 * При `offer === null` ничего не рендерит и не грузит ленивый чанк `RichTextPasteBarView`.
 */
export function RichTextPasteBar({
  offer,
  onApply,
  onDismiss,
  anchorRef,
  className,
}: {
  offer: PasteOffer | null;
  onApply: (action: PasteOfferAction) => void;
  onDismiss: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  className?: string;
}) {
  if (!offer) return null;
  return (
    <Suspense fallback={null}>
      <LazyPasteBarView
        offer={offer}
        onApply={onApply}
        onDismiss={onDismiss}
        anchorRef={anchorRef}
        className={className}
      />
    </Suspense>
  );
}
