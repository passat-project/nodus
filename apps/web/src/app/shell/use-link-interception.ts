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
 * Capture-фаза на document: перехватываем раньше React-обработчиков пузыря
 * (`UrlLink` останавливает всплытие, но не отменяет переход). Если событие уже
 * отменено (диалог/меню) или ссылка `download` — не вмешиваемся.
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

    /** Внутренний адрес портала под событием (только в десктопе). */
    const internalUnder = (event: Event): string | null => {
      if (!isDesktopShell()) return null;
      const link = linkUnder(event);
      return link?.kind === 'internal' ? link.url : null;
    };

    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) return;
      const link = linkUnder(event);
      if (!link || link.kind === 'default') return;

      const desktop = isDesktopShell();
      if (link.kind === 'cards') {
        // В браузере Ctrl/Cmd/Shift-клик — просьба открыть в новой вкладке.
        if (!desktop && (event.ctrlKey || event.metaKey || event.shiftKey)) return;
        event.preventDefault();
        openCards(link.cards);
        return;
      }

      if (link.kind === 'internal') {
        if (!desktop) return;
        event.preventDefault();
        const newTab = event.ctrlKey || event.metaKey || event.shiftKey;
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
      const url = internalUnder(event);
      if (!url || event.defaultPrevented || event.button !== 1) return;
      // Средний клик — фоновая вкладка портала; отменённый auxclick не даёт
      // оболочке открыть адрес новым окном (то есть системным браузером).
      event.preventDefault();
      openInNewTab(url, { focus: false });
    }

    function onMouseDown(event: MouseEvent) {
      // Средний клик по внутреннему адресу: без «компаса» автоскролла.
      if (event.button === 1 && internalUnder(event) !== null) event.preventDefault();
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
