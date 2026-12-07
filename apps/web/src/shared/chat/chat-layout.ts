import { createContext, useContext } from 'react';

import { useChatPrefs } from './chat-prefs.js';

/** Все ленты наследуют режим оболочки без media-listener на каждый пузырь. */
export const MobileChatLayout = createContext(false);

export function useChatAlignment() {
  const mobile = useContext(MobileChatLayout);
  const preference = useChatPrefs((s) => s.align);
  return mobile ? 'both' : preference;
}

export function useMessagePlacement(
  mine: boolean,
  slot: 'avatar' | 'none',
  override?: 'one' | 'both',
) {
  const mobile = useContext(MobileChatLayout);
  const alignment = useChatAlignment();
  return {
    avatarSlot: mobile && mine ? ('none' as const) : slot,
    atEnd: mine && (override ?? alignment) === 'both',
  };
}
