import { lazy, Suspense, useRef, type ComponentProps } from 'react';

const LazyChatFavoritesWindow = lazy(() =>
  import('./chat-favorites-window.js').then((mod) => ({ default: mod.ChatFavoritesWindow })),
);

/** Ленивая обёртка выдвижного окна «Избранное» беседы: выносит код окна
 *  и карточек из стартового бандла web (bundle:check), монтируется с первого открытия (#1691). */
export function ChatFavoritesWindowLazy(props: ComponentProps<typeof LazyChatFavoritesWindow>) {
  const openedOnceRef = useRef(false);
  if (props.open) openedOnceRef.current = true;
  if (!openedOnceRef.current) return null;
  return (
    <Suspense fallback={null}>
      <LazyChatFavoritesWindow {...props} />
    </Suspense>
  );
}
