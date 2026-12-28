import { useEffect, useState } from 'react';

import { preloadRichTextEditor } from '../rich-text/rich-text-editor.js';
import type { TaskCreatePrefill } from './task-create-draft.js';
import { useTaskCreateStore } from './task-create-store.js';
import { TaskCreateWindow } from './task-create-window.js';

/**
 * Единственный хост окна создания (#432, Р9): монтируется в оболочке рядом
 * с хостами чата. Любой вход открывает одно окно; после закрытия последнее
 * заполнение держится до конца анимации, чтобы содержимое не пропадало.
 */
export function TaskCreateHost() {
  const prefill = useTaskCreateStore((s) => s.prefill);
  const close = useTaskCreateStore((s) => s.close);
  const [last, setLast] = useState<TaskCreatePrefill | null>(null);
  const isOpen = prefill !== null;

  // Фоновый прогрев ленивого чанка Tiptap после простоя главной нити (#1978):
  // не увеличивает стартовый бандл, но к клику «Создать» тулбар и плейсхолдер готовы мгновенно.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (win.requestIdleCallback && win.cancelIdleCallback) {
      const id = win.requestIdleCallback(() => preloadRichTextEditor(), { timeout: 2000 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => preloadRichTextEditor(), 1500);
    return () => window.clearTimeout(timer);
  }, []);

  // Новое открытие — новый экземпляр окна: дочерние контролы (RichTextEditor,
  // чипы, чек-лист) монтируются с чистым черновиком, а не получают старый
  // через колбэки прошлого рендера (#1279). Закрытие key не меняет — окно
  // остаётся смонтированным до конца анимации.
  const [shown, setShown] = useState({ open: isOpen, generation: 0 });
  if (shown.open !== isOpen) {
    setShown({ open: isOpen, generation: shown.generation + (isOpen ? 1 : 0) });
  }
  if (prefill && prefill !== last) setLast(prefill);
  return (
    <TaskCreateWindow
      key={shown.generation}
      open={isOpen}
      prefill={prefill ?? last}
      onClose={close}
    />
  );
}
