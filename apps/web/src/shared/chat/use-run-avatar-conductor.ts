import { useLayoutEffect, type RefObject } from 'react';

/**
 * Дирижёр аватаров разрезанной серии (#1134): виртуализация режет длинную
 * серию на части, но для читателя это по-прежнему ОДНА серия с ОДНИМ липким
 * аватаром. Показываем аватар только той части, где находится нижняя кромка
 * экрана; остальные части оставляют пустую колонку аватара. На границе частей
 * переключение почти совпадает с точкой стыка, поэтому аватар визуально едет
 * непрерывно, как в нетронутой серии. DOM-переключение делается мимо React:
 * это чисто визуальная видимость, состояние строк не меняется.
 */
export function useRunAvatarConductor(
  viewportRef: RefObject<HTMLElement | null>,
  observeKey: string,
): void {
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame = 0;

    const update = (): void => {
      frame = 0;
      const bottom = viewport.getBoundingClientRect().bottom;
      const groups = new Map<string, HTMLElement[]>();
      for (const el of viewport.querySelectorAll<HTMLElement>('[data-feed-series]')) {
        const key = el.dataset.feedSeries;
        if (!key) continue;
        const group = groups.get(key) ?? [];
        group.push(el);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => Number(a.dataset.feedPart ?? 0) - Number(b.dataset.feedPart ?? 0));
        let active = group[0]!;
        for (const el of group) {
          if (el.getBoundingClientRect().top <= bottom + 1) active = el;
        }
        for (const el of group) {
          const avatar = el.querySelector<HTMLElement>('[data-slot="message-run-avatar"]');
          if (avatar) avatar.style.visibility = el === active ? '' : 'hidden';
        }
      }
    };

    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };

    update();
    viewport.addEventListener('scroll', schedule, { passive: true });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(viewport);
    const mutations = new MutationObserver(schedule);
    mutations.observe(viewport, { childList: true, subtree: true });
    return () => {
      viewport.removeEventListener('scroll', schedule);
      resize?.disconnect();
      mutations.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [observeKey, viewportRef]);
}
