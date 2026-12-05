import { useEffect, useState, type RefObject } from 'react';
import * as TanstackRouter from '@tanstack/react-router';

/** Безопасная обёртка над `useRouter`: работает и при частичном моке роутера в тестах (#1264). */
const useOptionalRouter = (() => {
  try {
    const hook = TanstackRouter.useRouter;
    if (typeof hook === 'function')
      return () => hook({ warn: false }) as ReturnType<typeof TanstackRouter.useRouter> | undefined;
  } catch {
    /* частичный vi.mock('@tanstack/react-router') без useRouter */
  }
  return () => undefined;
})();

/** Подписка на `#hash` URL (без ведущей `#`) через TanStack Router и `hashchange` (#1264). */
function useUrlHash(): string {
  const router = useOptionalRouter();
  const [hash, setHash] = useState(() =>
    (router
      ? router.history.location.hash || router.state.location.hash
      : window.location.hash
    ).replace(/^#/, ''),
  );
  useEffect(() => {
    const sync = () =>
      setHash(
        (router
          ? router.history.location.hash || router.state.location.hash
          : window.location.hash
        ).replace(/^#/, ''),
      );
    sync();
    const u1 = router?.history.subscribe(sync);
    const u2 = router?.subscribe('onResolved', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      u1?.();
      u2?.();
      window.removeEventListener('hashchange', sync);
    };
  }, [router]);
  return hash;
}

/**
 * Прокручивает контейнер статьи БЗ к заголовку, совпадающему с `#hash` URL (#1253, #1264).
 * Ищет элемент строго внутри `containerRef` (исключает коллизии с `#content` в AppShell).
 */
export function useKbHashScroll(
  containerRef: RefObject<HTMLDivElement | null>,
  markdown: string,
): void {
  const urlHash = useUrlHash();
  useEffect(() => {
    if (!urlHash) return;
    let slug = urlHash;
    try {
      slug = decodeURIComponent(urlHash);
    } catch {
      /* битый percent-encoding оставляем как есть */
    }
    const frame = requestAnimationFrame(() => {
      const target = Array.from(
        containerRef.current?.querySelectorAll<HTMLElement>('[id]') ?? [],
      ).find((el) => el.id === slug);
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [containerRef, markdown, urlHash]);
}
