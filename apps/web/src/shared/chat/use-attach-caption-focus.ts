import { useEffect, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';

import { desktopWindowFocus } from '../desktop/desktop-bridge-window.js';

/**
 * Супер-курсор подписи окна вложений (#241, #1681): как только Tiptap-редактор
 * готов, ставит DOM-фокус и каретку в конец уже переехавшего текста.
 *
 * Если окно ОС ещё неактивно (внешний дроп из Проводника/Total Commander с
 * другого монитора), запрашивает системный фокус один раз через `window.focus()`
 * и мост оболочки (`desktopWindowFocus()`), а также дожимает каретку при первом
 * возврате `focus` в течение 500 мс — последующие уходы пользователя в другие
 * окна не перехватываются.
 */
export function useAttachCaptionFocus(
  captionEditor: Editor | null,
  renameActiveRef: RefObject<boolean>,
): void {
  useEffect(() => {
    if (!captionEditor || captionEditor.isDestroyed || renameActiveRef.current) return;
    const placeCaret = () => {
      if (captionEditor.isDestroyed || renameActiveRef.current) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        active !== captionEditor.view.dom &&
        active.closest('textarea, input, [contenteditable="true"]')
      ) {
        return;
      }
      captionEditor.view.dom.focus({ preventScroll: true });
      if (captionEditor.state.selection.empty) {
        captionEditor.commands.setTextSelection(captionEditor.state.doc.content.size);
      }
    };
    placeCaret();
    if (typeof document === 'undefined' || document.hasFocus()) return;
    window.focus();
    desktopWindowFocus();
    const onWindowFocus = () => {
      placeCaret();
      window.removeEventListener('focus', onWindowFocus);
    };
    window.addEventListener('focus', onWindowFocus);
    // Снимаем одноразовую подписку, если браузер проигнорировал window.focus():
    // поздний ручной клик в середину текста не должен переносить каретку в конец.
    const expiry = window.setTimeout(() => {
      window.removeEventListener('focus', onWindowFocus);
    }, 500);
    return () => {
      window.clearTimeout(expiry);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [captionEditor, renameActiveRef]);
}
