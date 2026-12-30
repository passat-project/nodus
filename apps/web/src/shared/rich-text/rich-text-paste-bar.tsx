import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { Editor } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';

import { plainTextToPasteContent } from './rich-text-list-commands.js';
import { preloadSmartPasteEngine } from './rich-text-paste-bridge.js';
import type { PasteOffer, PasteOfferAction } from './rich-text-paste.js';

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

/** Локальный предохранитель: отказ загрузки ленивого 2 КБ чанка плашки после деплоя
 *  просто скрывает подсказку и никогда не роняет хост-редактор с черновиком (#2042). */
class PasteBarErrorBoundary extends Component<
  { resetKey: number; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidUpdate(prevProps: { resetKey: number }) {
    if (this.state.failed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Создаёт стабильный ref-мост, объявляемый до `useEditor` и связываемый в `useRichTextPasteOffer`. */
export function useRichTextPasteControlRef() {
  return useRef<RichTextPasteControl>(NOOP_PASTE_CONTROL);
}

/**
 * Хук состояния компактной плашки переключения режима вставки (`RichTextPasteBar`, #2042).
 * - Подписан на `transaction` (а не `update`), поэтому мгновенно скрывает плашку при любых
 *   изменениях документа — включая отправку по `Enter`, смену черновика (`emitUpdate: false`),
 *   переключение режимов БЗ и пересоздание редактора под `<Activity>`;
 * - Фиксирует иммутабельный `editor.state.doc` момента вставки, чтобы асинхронный `applyOffer`
 *   никогда не перезаписал устаревший или чужой документ;
 * - Отслеживает `Ctrl+Shift+V` (в т.ч. на русской раскладке по `event.code === 'KeyV'`).
 */
export function useRichTextPasteOffer(
  editor: Editor | null,
  controlRef?: { current: RichTextPasteControl },
) {
  const [offer, setOfferState] = useState<PasteOffer | null>(null);
  const plainPasteAtRef = useRef<number>(0);
  const expectedDocRef = useRef<PMNode | null>(null);
  const editorRef = useRef<Editor | null>(editor);
  editorRef.current = editor;

  const dismissOffer = useCallback(() => {
    expectedDocRef.current = null;
    setOfferState(null);
  }, []);

  const showOffer = useCallback((next: PasteOffer) => {
    expectedDocRef.current = editorRef.current?.state.doc ?? null;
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
      if (!offer || !editor || editor.isDestroyed) return;
      const currentOffer = offer;
      const expectedDoc = expectedDocRef.current;
      expectedDocRef.current = null;
      setOfferState(null);
      if (expectedDoc && editor.state.doc !== expectedDoc) return;

      void import('./rich-text-paste-actions.js')
        .then(({ applyPasteOfferAction }) => {
          if (editor.isDestroyed) return;
          if (expectedDoc && editor.state.doc !== expectedDoc) return;
          applyPasteOfferAction(editor, currentOffer, action);
        })
        .catch(() => {
          if (action !== 'plain' || !currentOffer.plain || editor.isDestroyed) return;
          if (expectedDoc && editor.state.doc !== expectedDoc) return;
          const maxPos = editor.state.doc.content.size;
          const from = Math.max(0, Math.min(currentOffer.from, maxPos));
          const to = Math.max(from, Math.min(currentOffer.to, maxPos));
          if (to > from) {
            editor
              .chain()
              .focus()
              .insertContentAt({ from, to }, plainTextToPasteContent(currentOffer.plain))
              .run();
          }
        });
    },
    [editor, offer],
  );

  // Ленивый прогрев движка умной вставки после монтирования редактора (с подавлением сетевого отказа).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    void preloadSmartPasteEngine().catch(() => undefined);
  }, [editor]);

  // Автозакрытие плашки по таймауту.
  useEffect(() => {
    if (!offer) return;
    const timer = window.setTimeout(() => {
      expectedDocRef.current = null;
      setOfferState(null);
    }, PASTE_OFFER_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [offer]);

  // Сбрасываем плашку при любой мутации документа (включая `setContent(..., { emitUpdate: false })`)
  // и при смене/размонтировании самого экземпляра `editor`.
  useEffect(() => {
    expectedDocRef.current = null;
    setOfferState(null);
    if (!editor || editor.isDestroyed) return;
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      expectedDocRef.current = null;
      setOfferState((current) => (current ? null : current));
    };
    editor.on('transaction', onTransaction);
    return () => {
      editor.off('transaction', onTransaction);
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
 * При `offer === null` ничего не рендерит; обёрнута в `PasteBarErrorBoundary` для изоляции редактора.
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
    <PasteBarErrorBoundary resetKey={offer.id}>
      <Suspense fallback={null}>
        <LazyPasteBarView
          offer={offer}
          onApply={onApply}
          onDismiss={onDismiss}
          anchorRef={anchorRef}
          className={className}
        />
      </Suspense>
    </PasteBarErrorBoundary>
  );
}
