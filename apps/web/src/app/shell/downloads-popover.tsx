import { Download } from 'lucide-react';
import { useEffect } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../shared/auth-store.js';
import { DownloadsPanel } from './downloads-panel.js';
import { ensureDownloadsInitialized, useDownloadsStore } from './downloads-store.js';

/** Ровно тот же калибр и ховер, что у PanelIconButton панели оболочки:
 *  нативная button без обёртки shadcn-Button — единый ритм правого кластера.
 *  Без фокус-рамки по клику; когда панель открыта — подсвечивается только сам
 *  значок фирменным акцентом `text-primary` (вердикт владельца 10.12.2026). */
const PANEL_BUTTON_CLASS =
  'relative flex size-[1.8rem] items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground';

/** Радиус и длина окружности кругового прогресса вокруг иконки `↓` (28×28). */
const TRIGGER_RING_RADIUS = 11;
const TRIGGER_RING_CIRCUMFERENCE = 2 * Math.PI * TRIGGER_RING_RADIUS;

/**
 * Кнопка «Загрузки» верхней панели оболочки (#1038, #1358):
 * - во время скачивания рисует тонкое кольцо прогресса вокруг иконки `↓`;
 * - сразу после завершения на 2 с подсвечивается зелёной галочкой;
 * - клик открывает/закрывает единую панель «Загрузки» (Вариант 3),
 *   пристыкованную к правому верхнему углу плавающей рамы `[data-soft-frame]`.
 *
 * Если страница открыта вне `AppShell` (экран входа / 404 / изолированный
 * тест), панель рендерится прямо отсюда в режиме fallback.
 */
export function DownloadsPopoverButton() {
  const isAuthenticated = useAuthStore((s) => s.status === 'authenticated');
  const panelMode = useDownloadsStore((s) => s.panelMode);
  const active = useDownloadsStore((s) => s.active);
  const frameHostMounted = useDownloadsStore((s) => s.frameHostMounted);
  const toggleList = useDownloadsStore((s) => s.toggleList);

  useEffect(() => {
    if (!isAuthenticated) return;
    ensureDownloadsInitialized();
  }, [isAuthenticated]);

  if (!isAuthenticated) return null;

  const isDownloading = active.length > 0;
  const knownPercents = active
    .map((item) => item.percent)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  const avgPercent =
    knownPercents.length > 0
      ? Math.round(knownPercents.reduce((sum, p) => sum + p, 0) / knownPercents.length)
      : null;
  const ringPercent = avgPercent ?? 28;
  const ringOffset = TRIGGER_RING_CIRCUMFERENCE - (ringPercent / 100) * TRIGGER_RING_CIRCUMFERENCE;
  const isOpen = panelMode !== 'closed';

  return (
    <>
      <button
        type="button"
        data-downloads-trigger
        aria-label={ui.desktop.panelDownloads}
        title={ui.desktop.panelDownloads}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={toggleList}
        className={cn(PANEL_BUTTON_CLASS, isOpen && 'text-primary hover:text-primary')}
      >
        {isDownloading ? (
          <svg
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-0 size-full -rotate-90',
              avgPercent === null && 'animate-spin',
            )}
            viewBox="0 0 28 28"
          >
            <circle
              cx="14"
              cy="14"
              r={TRIGGER_RING_RADIUS}
              fill="none"
              stroke="var(--border)"
              strokeWidth="2"
            />
            <circle
              cx="14"
              cy="14"
              r={TRIGGER_RING_RADIUS}
              fill="none"
              stroke="var(--primary)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={TRIGGER_RING_CIRCUMFERENCE}
              strokeDashoffset={ringOffset}
              className="transition-[stroke-dashoffset] duration-150 ease-out"
            />
          </svg>
        ) : null}
        <Download
          className={cn('size-4', (isDownloading || isOpen) && 'text-primary')}
          strokeWidth={1.75}
        />
      </button>
      {!frameHostMounted ? <DownloadsPanel fallback /> : null}
    </>
  );
}

/**
 * Хост единой панели «Загрузки» внутри `AppShell` (#1358): монтируется
 * рядом с `[data-soft-frame]` (после `CardStackHost`) в том же родителе,
 * благодаря чему панель (`top-2 right-0 rounded-2xl`) ложится пиксел в пиксел
 * по верхнему и правому краю плавающей рамы и повторяет её правый верхний
 * радиус (`Δx = 0px`, `Δy = 0px`, `Δr = 0px`), оставаясь поверх открытых карточек.
 */
export function DownloadsPanelHost() {
  const setFrameHostMounted = useDownloadsStore((s) => s.setFrameHostMounted);

  useEffect(() => {
    setFrameHostMounted(true);
    return () => setFrameHostMounted(false);
  }, [setFrameHostMounted]);

  return <DownloadsPanel fallback={false} />;
}
