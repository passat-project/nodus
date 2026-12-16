import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { CardDataSplitter } from './entity-card/card-data-splitter.js';

/** Тип подписчика на локальные изменения сохранённой ширины панели по `storageKey`. */
type PaneWidthListener = (next: number | null) => void;

/**
 * Реестр подписчиков внутри одной вкладки браузера:
 * синхронизирует ширину между несколькими экземплярами с общим `storageKey`
 * (например, страницей `/chat` и полноэкранной карточкой мессенджера `messenger:<id>`).
 */
const paneWidthListeners = new Map<string, Set<PaneWidthListener>>();

/** Подписывает слушателя на изменения ширины по ключу и возвращает функцию отписки. */
function subscribePaneWidth(storageKey: string, listener: PaneWidthListener): () => void {
  let set = paneWidthListeners.get(storageKey);
  if (!set) {
    set = new Set();
    paneWidthListeners.set(storageKey, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) paneWidthListeners.delete(storageKey);
  };
}

/** Оповещает все смонтированные панели с тем же ключом о новом значении (`null` = сброс). */
function notifyPaneWidth(storageKey: string, next: number | null): void {
  const set = paneWidthListeners.get(storageKey);
  if (!set) return;
  for (const listener of set) listener(next);
}

/** Зажимает ширину левой панели в допустимом диапазоне `[minWidth, maxWidth]`. */
export function clampLeftPaneWidth(width: number, minWidth: number, maxWidth: number): number {
  return Math.min(Math.max(Math.round(width), minWidth), Math.max(minWidth, maxWidth));
}

/**
 * Вычисляет живой верхний предел ширины левой панели с учётом текущей ширины
 * родительского контейнера, доли `maxRatio` и минимальной ширины правой области `minOtherWidth`.
 */
export function computeEffectiveMaxWidth({
  parentWidth,
  minWidth,
  maxWidth,
  minOtherWidth,
  maxRatio,
}: {
  parentWidth: number;
  minWidth: number;
  maxWidth: number;
  minOtherWidth: number;
  maxRatio: number;
}): number {
  if (parentWidth <= 0) return Math.max(minWidth, maxWidth);
  const byRatio = Math.floor(parentWidth * maxRatio);
  const byOther = Math.floor(parentWidth - minOtherWidth);
  return Math.max(minWidth, Math.min(maxWidth, byRatio, byOther));
}

/** Безопасно читает сохранённую ширину панели из `localStorage` с откатом на `defaultWidth`. */
export function readStoredLeftPaneWidth(
  storageKey: string,
  defaultWidth: number,
  minWidth: number,
  maxWidth: number,
): number {
  if (typeof window === 'undefined') return defaultWidth;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return defaultWidth;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampLeftPaneWidth(parsed, minWidth, maxWidth) : defaultWidth;
  } catch {
    return defaultWidth;
  }
}

/** Сохраняет ширину в `localStorage` (или удаляет ключ при `null`) и синхронизирует экземпляры. */
export function writeStoredLeftPaneWidth(storageKey: string, width: number | null): void {
  if (typeof window !== 'undefined') {
    try {
      if (width === null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, String(Math.round(width)));
    } catch {
      // Игнорируем отказ хранилища в приватном режиме или тестовом окружении.
    }
  }
  notifyPaneWidth(storageKey, width);
}

/** Параметры единой ресайзабельной левой панели сплит-экранов (`ResizableLeftPane`). */
export interface ResizableLeftPaneProps {
  /** Ключ сохранения ширины в `localStorage` (единый в рамках модуля/раздела). */
  storageKey: string;
  /** Стартовая ширина по умолчанию в CSS px. */
  defaultWidth: number;
  /** Минимально допустимая ширина панели в CSS px. */
  minWidth: number;
  /** Максимально допустимая ширина панели в CSS px. */
  maxWidth: number;
  /** Минимальная ширина, резервируемая для правой рабочей области (по умолчанию 360 px). */
  minOtherWidth?: number;
  /** Максимальная доля ширины родителя, которую может занять левая панель (по умолчанию 0.45). */
  maxRatio?: number;
  /** Семантический корневой тег контейнера (`aside` по умолчанию или `div`). */
  as?: 'aside' | 'div';
  /** Внешняя ссылка на корневой DOM-элемент (например, для `useOutsideDismiss`). */
  paneRef?: RefObject<HTMLElement | null>;
  /** Дополнительные классы корневого контейнера. */
  className?: string;
  /** Содержимое левой панели. */
  children: ReactNode;
}

/**
 * Единая левая сплит-панель портала (#1603):
 * - тянется за правую границу перегородкой `CardDataSplitter` (хит-зона 12 px справа,
 *   не перекрывает скроллбар, клавиатура `←/→/Home/End`, сброс по двойному клику / `Enter`);
 * - запоминает ширину в `localStorage` и синхронизируется между экземплярами с тем же ключом
 *   (включая `/chat` ↔ полноэкранную карточку мессенджера и соседние вкладки);
 * - защищает правую рабочую область при сужении окна (`ResizeObserver`), не затирая
 *   сохранённое предпочтение пользователя.
 */
export function ResizableLeftPane({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  minOtherWidth = 360,
  maxRatio = 0.45,
  as = 'aside',
  paneRef,
  className,
  children,
}: ResizableLeftPaneProps) {
  /** Внутренняя DOM-ссылка на панель для императивного ресайза и `ResizeObserver`. */
  const internalRef = useRef<HTMLElement | null>(null);
  const [preferredWidth, setPreferredWidth] = useState(() =>
    readStoredLeftPaneWidth(storageKey, defaultWidth, minWidth, maxWidth),
  );
  const [parentWidth, setParentWidth] = useState(0);

  // Синхронизируем ширину при смене ключа, правках из другого экземпляра или соседней вкладки.
  useEffect(() => {
    setPreferredWidth(readStoredLeftPaneWidth(storageKey, defaultWidth, minWidth, maxWidth));

    const unsubscribe = subscribePaneWidth(storageKey, (next) => {
      setPreferredWidth(
        next === null ? defaultWidth : clampLeftPaneWidth(next, minWidth, maxWidth),
      );
    });

    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      setPreferredWidth(readStoredLeftPaneWidth(storageKey, defaultWidth, minWidth, maxWidth));
    };
    window.addEventListener('storage', onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', onStorage);
    };
  }, [defaultWidth, maxWidth, minWidth, storageKey]);

  // Следим за шириной родителя, чтобы на узком экране мягко поджимать панель без потери предпочтения.
  useEffect(() => {
    const parent = internalRef.current?.parentElement;
    if (!parent) return;
    const syncParentWidth = () => {
      const next = Math.round(parent.clientWidth);
      setParentWidth((prev) => (prev === next ? prev : next));
    };
    syncParentWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncParentWidth);
    ro.observe(parent);
    return () => ro.disconnect();
  }, []);

  /** Объединённый callback-ref для внутренней ссылки и внешнего `paneRef`. */
  const setNodeRef = useCallback(
    (node: HTMLElement | null) => {
      internalRef.current = node;
      if (paneRef) paneRef.current = node;
    },
    [paneRef],
  );

  const effectiveMax = computeEffectiveMaxWidth({
    parentWidth,
    minWidth,
    maxWidth,
    minOtherWidth,
    maxRatio,
  });
  const effectiveWidth = clampLeftPaneWidth(preferredWidth, minWidth, effectiveMax);

  /** Фиксирует новую пользовательскую ширину после отпускания перегородки или шага клавиатурой. */
  const handleCommit = useCallback(
    (next: number) => {
      const clamped = clampLeftPaneWidth(next, minWidth, maxWidth);
      setPreferredWidth(clamped);
      writeStoredLeftPaneWidth(storageKey, clamped);
    },
    [maxWidth, minWidth, storageKey],
  );

  /** Сбрасывает ширину панели к стартовому дефолту по двойному клику или `Enter`. */
  const handleReset = useCallback(() => {
    const resetWidth = clampLeftPaneWidth(defaultWidth, minWidth, effectiveMax);
    const el = internalRef.current;
    if (el) {
      el.style.width = `${resetWidth}px`;
      el.style.minWidth = `${minWidth}px`;
    }
    setPreferredWidth(defaultWidth);
    writeStoredLeftPaneWidth(storageKey, null);
  }, [defaultWidth, effectiveMax, minWidth, storageKey]);

  const Tag = as;
  return (
    <Tag
      ref={setNodeRef}
      style={{ width: `${effectiveWidth}px`, minWidth: `${minWidth}px` }}
      className={cn(
        'relative flex h-full shrink-0 flex-col border-r border-border bg-card',
        className,
      )}
    >
      {children}
      <CardDataSplitter
        dataRef={internalRef}
        dataW={effectiveWidth}
        min={minWidth}
        max={effectiveMax}
        onCommit={handleCommit}
        onReset={handleReset}
      />
    </Tag>
  );
}
