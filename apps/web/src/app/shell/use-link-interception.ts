import { useEffect } from 'react';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { desktopOpenExternal, isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { openInNewTab } from '../../shared/lib/tab-bridge.js';
import type { CardRef } from './card-stack.js';
import { resolveLinkTarget, type LinkTarget } from './link-target.js';

/**
 * Единый перехватчик ссылок портала (issue #644). Причина: десктоп-оболочка
 * глушила клики по `<a target="_blank">` — плагин opener перехватывал их и
 * вызывал команду, на которую у origin портала не выдано прав (ACL), ошибка
 * отклонения нигде не показывалась. Здесь решение принимает само приложение:
 *
 *  - внутренние карточки (`?cards=…`, `portal://…`) — открываем стеком
 *    ПОВЕРХ текущего экрана (без браузера и новой вкладки);
 *  - адреса СВОЕГО портала (#1126: ссылка на сообщение, беседу, страницу) —
 *    в десктопе не покидают приложение: клик — роутером здесь, Ctrl/Cmd/Shift-
 *    клик — новая вкладка портала, средний клик — фоновая вкладка. Прежде
 *    `target="_blank"` уводил их в системный браузер;
 *  - внешние http(s) и `mailto:`/`tel:` в десктопе — через разрешённый мост
 *    `open_external` (системный браузер/почта/телефон);
 *  - в браузере всё остаётся штатным: Ctrl/Cmd/Shift-клик по карточке —
 *    намерение «новая вкладка», не отнимаем; адреса портала встречает мост
 *    «браузер → приложение» (`browser-handoff.ts`).
 *
 * Capture-фаза на document (issue #644, #1126): обязательна в React 19, потому что
 * `SyntheticEvent.stopPropagation()` вызывает `nativeEvent.stopPropagation()` на
 * контейнере `#root` (потомке `document`), и в bubble-фазе клики по `UrlLink`,
 * `LinkPreviewCard` и `RichTextView` не доходят до `document` — WebView2 уводит их
 * через `on_new_window` в системный браузер.
 *
 * Поскольку capture-фаза срабатывает ДО React-обработчиков, ссылки с собственным
 * React-обработчиком (встроенная БЗ, чипы сущностей, ассистент, `?cards=` в rich-text)
 * помечаются `data-link-handled="self"`: обычный левый клик без модификаторов
 * остаётся им (без двойной навигации и увода из embedded-БЗ), а Ctrl/Cmd/Shift-клик
 * и средний клик в десктопе по-прежнему открывают новую вкладку портала.
 */
export function useLinkInterception(
  openCards: (refs: readonly CardRef[]) => void,
  navigate: (href: string) => void,
): void {
  useEffect(() => {
    /** Ссылка под событием, годная к перехвату (null — не наша). */
    const linkUnder = (event: Event): LinkTarget | null => {
      const target = event.target;
      if (!(target instanceof Element)) return null;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return null;
      // Файлы-скачивания и якоря-фрагменты — не навигация по ссылке.
      if (anchor.hasAttribute('download')) return null;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#')) return null;
      return resolveLinkTarget(href, window.location.href);
    };

    /** Внутренний адрес портала (страница или карточка) для открытия в новой вкладке десктопа (W16-08). */
    const newTabUrlUnder = (event: Event): string | null => {
      if (!isDesktopShell()) return null;
      const link = linkUnder(event);
      if (!link) return null;
      if (link.kind === 'internal') return link.url;
      if (link.kind === 'cards' && link.url) return link.url;
      return null;
    };

    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) return;
      const newTab = event.ctrlKey || event.metaKey || event.shiftKey;
      // Ссылки с собственным React-обработчиком на обычном клике не перехватываем,
      // чтобы не дублировать навигацию и не уводить пользователя из embedded-БЗ.
      if (!newTab && !event.altKey && event.target instanceof Element) {
        const anchor = event.target.closest('a[href]');
        if (anchor?.getAttribute('data-link-handled') === 'self') return;
      }
      const link = linkUnder(event);
      if (!link || link.kind === 'default') return;

      const desktop = isDesktopShell();
      if (link.kind === 'cards') {
        // В браузере Ctrl/Cmd/Shift-клик — просьба открыть в новой вкладке.
        if (!desktop && newTab) return;
        event.preventDefault();
        if (desktop && newTab && link.url) {
          openInNewTab(link.url);
        } else {
          openCards(link.cards);
        }
        return;
      }

      if (link.kind === 'internal') {
        if (!desktop) return;
        event.preventDefault();
        if (newTab) openInNewTab(link.url);
        else navigate(link.url);
        return;
      }

      // Внешние и системные схемы: в браузере — штатное поведение ссылки.
      if (!desktop) return;
      event.preventDefault();
      void desktopOpenExternal(link.url).catch(() => toast.error(ui.common.linkOpenError));
    }

    function onAuxClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 1) return;
      const url = newTabUrlUnder(event);
      if (!url) return;
      // Средний клик — фоновая вкладка портала; отменённый auxclick не даёт
      // оболочке открыть адрес новым окном (то есть системным браузером).
      event.preventDefault();
      openInNewTab(url, { focus: false });
    }

    function onMouseDown(event: MouseEvent) {
      // Средний клик по внутреннему адресу: без «компаса» автоскролла.
      if (event.defaultPrevented) return;
      if (event.button === 1 && newTabUrlUnder(event) !== null) event.preventDefault();
    }

    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onAuxClick, true);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onAuxClick, true);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [navigate, openCards]);
}
