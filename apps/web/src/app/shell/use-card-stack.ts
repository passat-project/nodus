import { useCallback, useMemo } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { isMobileViewport } from '../../shared/lib/use-mobile.js';

import { cardStackSearch, parseCardStack, sameCard, type CardRef } from './card-stack.js';
import { stripExitGuardFlags } from './mobile-history-stack.js';
import { useShellStore } from './shell-store.js';
import type { SourceRect } from './slider-panel.js';

/** Стек карточек из URL (search `?cards=`): порядок массива = порядок наслоения
 *  (последний — верхний). Единственный источник истины — ADR-0009.
 *  select по `s.cards` (#1431): смена чужих search-параметров (?tab=, ?box=, ?view=)
 *  не перерисовывает AppShell, RightRail и CardStackHost. */
export function useCardStack(): CardRef[] {
  const cards = useSearch({ strict: false, select: (s) => s.cards });
  const occ = useSearch({ strict: false, select: (s) => s.occ });
  return useMemo(() => parseCardStack(cards, occ), [cards, occ]);
}

/** Открыть карточку ПОВЕРХ стека (push + запись в истории: «назад» браузера
 *  закрывает верхнюю). rect источника — для shared-element раскрытия; повторный
 *  клик по уже верхней карточке не дублирует её. */
export function useOpenCard(): (ref: CardRef, sourceRect?: SourceRect) => void {
  const navigate = useNavigate();
  const setLastSource = useShellStore((s) => s.setLastSource);
  return useCallback(
    (ref: CardRef, sourceRect?: SourceRect) => {
      // Если поверх закрывающейся карточки C1 сразу открывается C2, сбрасываем `cardClosing`,
      // чтобы C1 немедленно получила `dormant=true` и отменила анимацию закрытия (W16-03).
      useShellStore.getState().setCardClosing(false);
      setLastSource(sourceRect ?? null);
      void navigate({
        to: '.',
        state: isMobileViewport()
          ? (prev) => ({
              ...stripExitGuardFlags(prev),
              nodusMobileCard: true,
            })
          : undefined,
        search: (prev) => {
          const stack = parseCardStack(prev.cards, prev.occ);
          const top = stack[stack.length - 1];
          if (top && sameCard(top, ref)) return prev;
          return cardStackSearch(prev, [...stack, ref]);
        },
      });
    },
    [navigate, setLastSource],
  );
}

/** Открыть НАБОР карточек поверх стека за один переход (deep-link `?cards=…`):
 *  повтор верхней не дублируется; для одиночной ссылки эквивалент
 *  `useOpenCard`, для стека «письмо,задача» — оба уровня одной записью
 *  истории (закрытие по одному, как при живом открытии). */
export function useOpenCards(): (refs: readonly CardRef[]) => void {
  const navigate = useNavigate();
  return useCallback(
    (refs: readonly CardRef[]) => {
      if (refs.length === 0) return;
      // Сбрасываем `cardClosing`, чтобы закрывающаяся карточка ниже сразу ушла в `dormant` (W16-03).
      useShellStore.getState().setCardClosing(false);
      void navigate({
        to: '.',
        state: isMobileViewport()
          ? (prev) => ({
              ...stripExitGuardFlags(prev),
              nodusMobileCard: true,
            })
          : undefined,
        search: (prev) => {
          const stack = parseCardStack(prev.cards, prev.occ);
          const next = [...stack];
          for (const ref of refs) {
            const top = next[next.length - 1];
            if (!top || !sameCard(top, ref)) next.push(ref);
          }
          return cardStackSearch(prev, next);
        },
      });
    },
    [navigate],
  );
}

/** Заменить ВЕРХНЮЮ карточку стека БЕЗ новой записи истории и без ремаунта
 *  панели — режим «Навигация» левой панели ветки (ClickUp-навигатор): клики
 *  по связанным задачам (панель, поля «Подзадачи»/«Связи») меняют содержимое
 *  той же карточки, стек не растёт — один Escape закрывает всю сессию.
 *  Внешние переходы (ссылка из чата, поиск) — через useOpenCard (поверх). */
export function useReplaceTopCard(): (ref: CardRef) => void {
  const navigate = useNavigate();
  return useCallback(
    (ref: CardRef) => {
      void navigate({
        to: '.',
        replace: true,
        state: (prev) => prev,
        search: (prev) => {
          const stack = parseCardStack(prev.cards, prev.occ);
          if (stack.length === 0) return prev;
          const top = stack[stack.length - 1];
          if (top && sameCard(top, ref)) return prev;
          return cardStackSearch(prev, [...stack.slice(0, -1), ref]);
        },
      });
    },
    [navigate],
  );
}

/** Закрыть верхнюю карточку стека (replace: закрытие не плодит записи истории). */
export function useCloseCard(): () => void {
  const navigate = useNavigate();
  return useCallback(() => {
    const state = window.history.state as {
      nodusMobileCard?: boolean;
      nodusOverlay?: boolean;
    } | null;
    if (isMobileViewport() && state?.nodusMobileCard && !state.nodusOverlay) {
      window.history.back();
      return;
    }
    void navigate({
      to: '.',
      replace: true,
      search: (prev) => cardStackSearch(prev, parseCardStack(prev.cards, prev.occ).slice(0, -1)),
    });
  }, [navigate]);
}

/**
 * Адресное закрытие конкретной карточки стека по позиции и ссылке (W16-03):
 * если за время 300 мс анимации закрытия C1 поверх уже открылась карточка C2,
 * удаляется только C1 (или ничего, если C1 уже нет на позиции), а новая C2 не
 * затрагивается.
 */
export function useCloseCardAt(): (index: number, expectedRef: CardRef) => void {
  const navigate = useNavigate();
  return useCallback(
    (index: number, expectedRef: CardRef) => {
      const state = window.history.state as {
        nodusMobileCard?: boolean;
        nodusOverlay?: boolean;
      } | null;
      if (isMobileViewport() && state?.nodusMobileCard && !state.nodusOverlay) {
        const currentParams = new URLSearchParams(window.location.search);
        const currentStack = parseCardStack(
          currentParams.get('cards') ?? undefined,
          currentParams.get('occ') ?? undefined,
        );
        const isTop =
          index === currentStack.length - 1 &&
          currentStack[index] !== undefined &&
          sameCard(currentStack[index], expectedRef);
        if (isTop) {
          window.history.back();
          return;
        }
      }
      void navigate({
        to: '.',
        replace: true,
        search: (prev) => {
          const stack = parseCardStack(prev.cards, prev.occ);
          const target = stack[index];
          if (!target || !sameCard(target, expectedRef)) return prev;
          const next = [...stack.slice(0, index), ...stack.slice(index + 1)];
          return cardStackSearch(prev, next);
        },
      });
    },
    [navigate],
  );
}
