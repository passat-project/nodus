import { useEffect, useRef, useState, type RefObject } from 'react';
import * as TanstackRouter from '@tanstack/react-router';

/** Снимок значимой части адреса для детекта реальной навигации к `#hash` (#1264). */
interface HashLocationSnapshot {
  pathname: string;
  search: string;
  hash: string;
  /** Счётчик навигаций к якорю: растёт при смене хэша/страницы или повторном переходе к тому же `#hash`. */
  seq: number;
}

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

/**
 * Читает текущую локацию напрямую из `router.history.location` (БЕЗ fallback на
 * устаревающий `router.state.location.hash`, иначе старый якорь залипал при уходе на
 * страницу без `#hash`) или из `window.location` вне контекста роутера (#1264).
 */
function readLocation(
  router: ReturnType<typeof useOptionalRouter>,
): Omit<HashLocationSnapshot, 'seq'> {
  if (router) {
    const loc = router.history.location;
    return {
      pathname: loc.pathname,
      search: loc.search,
      hash: loc.hash.replace(/^#/, ''),
    };
  }
  return {
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash.replace(/^#/, ''),
  };
}

/** Вычисляет следующий снимок навигации: повторный переход на тот же `#hash` двигает `seq`,
 *  а смена одних query-параметров (`?cards=`) поверх открытой статьи — нет (#1264). */
function nextHashSnapshot(
  prev: HashLocationSnapshot,
  next: Omit<HashLocationSnapshot, 'seq'>,
  fromNavigationEvent: boolean,
): HashLocationSnapshot {
  if (!next.hash) {
    if (prev.hash === '' && prev.pathname === next.pathname && prev.search === next.search) {
      return prev;
    }
    return { ...next, seq: prev.seq };
  }
  const hashOrPathChanged = prev.hash !== next.hash || prev.pathname !== next.pathname;
  if (hashOrPathChanged) {
    return { ...next, seq: prev.seq + 1 };
  }
  // Тот же путь и тот же хэш: если изменились только search-параметры (открыли слайдер `?cards=`),
  // не дёргаем скролл; при повторной навигации на тот же `#hash` из Ctrl+K — двигаем `seq`.
  if (fromNavigationEvent && prev.search === next.search) {
    return { ...next, seq: prev.seq + 1 };
  }
  if (prev.search !== next.search) {
    return { ...next, seq: prev.seq };
  }
  return prev;
}

/** Подписка на `#hash` URL и счётчик реальных навигаций через TanStack Router и `hashchange` (#1264). */
function useUrlHashNavigation(enabled: boolean): HashLocationSnapshot {
  const router = useOptionalRouter();
  const [nav, setNav] = useState<HashLocationSnapshot>(() => ({
    ...readLocation(router),
    seq: 0,
  }));

  useEffect(() => {
    if (!enabled) return;
    // Синхронизация на маунте/смене роутера без ложного инкремента, если адрес не изменился.
    setNav((prev) => nextHashSnapshot(prev, readLocation(router), false));
    const onNavigate = () => setNav((prev) => nextHashSnapshot(prev, readLocation(router), true));
    const unsubHistory = router?.history.subscribe(onNavigate);
    // Повторный `navigate()` на тот же самый URL+#hash (клик из Ctrl+K) в TanStack Router
    // идёт через `isSameLocation → router.load()` без `history.push`: `onResolved` приходит
    // с `fromLocation !== undefined` и `hrefChanged === false` — двигаем `seq` для скролла (#1264).
    const unsubResolved = router?.subscribe('onResolved', (event) => {
      if (!event.fromLocation || event.hrefChanged) return;
      onNavigate();
    });
    window.addEventListener('hashchange', onNavigate);
    return () => {
      unsubHistory?.();
      unsubResolved?.();
      window.removeEventListener('hashchange', onNavigate);
    };
  }, [enabled, router]);

  return nav;
}

/**
 * Прокручивает контейнер статьи БЗ к заголовку, совпадающему с `#hash` URL (#1253, #1264).
 * - Ищет элемент строго внутри `containerRef` (исключает коллизии с `#content` в AppShell).
 * - Запоминает успешно проскролленный `seq`, чтобы фоновые рефечи `markdown` не дёргали
 *   экран, но повторная навигация к тому же `#hash` из `Ctrl+K` прокручивала снова.
 * - При `enabled = false` (embedded БЗ в слайдере проекта, предпросмотр ревизии) полностью молчит.
 */
export function useKbHashScroll(
  containerRef: RefObject<HTMLDivElement | null>,
  markdown: string,
  enabled = true,
): void {
  const nav = useUrlHashNavigation(enabled);
  const scrolledSeqRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || !nav.hash) return;
    if (scrolledSeqRef.current === nav.seq) return;
    let slug = nav.hash;
    try {
      slug = decodeURIComponent(nav.hash);
    } catch {
      /* битый percent-encoding оставляем как есть */
    }
    const frame = requestAnimationFrame(() => {
      const target = Array.from(
        containerRef.current?.querySelectorAll<HTMLElement>('[id]') ?? [],
      ).find((el) => el.id === slug);
      if (!target) return;
      scrolledSeqRef.current = nav.seq;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [containerRef, enabled, markdown, nav.hash, nav.seq]);
}
