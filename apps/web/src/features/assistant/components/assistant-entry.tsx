import { useEffect } from 'react';

import { useChatDrafts } from '../../../shared/chat/chat-drafts.js';
import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { registerAssistantBridge } from '../../../shared/lib/assistant-bridge.js';
import { hasOpenPopperLayer } from '../../../shared/lib/overlay-layers.js';
import { assistantDraftKey, useAssistantStore } from '../model/assistant-store.js';
import { useAssistantEnabled } from '../model/use-assistant-enabled.js';

/**
 * Глобальный вход в ИИ-ассистента (#1021, #1253):
 * - Ctrl+J — открыть/закрыть окно ассистента из любого раздела;
 * - регистрация моста `assistant-bridge` для кнопки «Спросить ИИ по найденному»
 *   в окне `Ctrl+K` (без кросс-фичевых импортов, I6).
 */
export function useAssistantHotkey() {
  const enabled = useAssistantEnabled();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'j') {
        // Открытый оверлей-слой (поповер/меню/диалог) владеет фокусом:
        // маунт композера ассистента сбил бы его focusOutside (баг #71).
        if (hasOpenPopperLayer()) return;
        event.preventDefault();
        const s = useAssistantStore.getState();
        s.setOpen(!s.open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return registerAssistantBridge((prompt) => {
      const text = prompt.trim();
      const store = useAssistantStore.getState();
      const draftKey = assistantDraftKey(store.activeId);
      if (text !== '') {
        useChatDrafts.getState().setText(draftKey, text);
        // Запоминаем одноразовый перенос: если эффект дневной границы в `AssistantBody`
        // сразу переключит `activeId`, предзаполненный запрос не потеряется (#2039).
        store.setBridgeDraft({ key: draftKey, text });
      }
      store.setOpen(true);
      focusComposerWhenFree(draftKey);
    });
  }, [enabled]);
}
