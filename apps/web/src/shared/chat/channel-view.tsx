import { useLayoutEffect, useRef, useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { usePaneWidth } from '../ui/use-pane-width.js';
import {
  DRAWER_DURATION_MS,
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../ui/panel/drawer-motion.js';
import { hasOpenPopperLayer } from '../lib/overlay-layers.js';
import { subscribeShellHide } from '../attention/attention-store.js';
import { SurfaceVisibilityProvider } from '../lib/surface-visibility.js';
import {
  isSideBySide,
  MIN_THREAD_W,
  THREAD_DEFAULT_W,
  THREAD_MAX_W,
  threadMaxW,
  threadWidth,
} from './channel-layout.js';
import { ThreadFeed } from './thread-feed.js';
import { ThreadPane } from './thread-pane.js';

/**
 * Канал (новости компании / канал проекта): лента постов-тредов + окно треда
 * (вердикт владельца 11.09.2026, #42; research — Slack «Weaving Threads»:
 * тред — отдельная панель, не оверлей и не замена ленты). Окно треда —
 * ПОЛНОВЫСОТНАЯ колонка-сиблинг (вердикт владельца 15.09.2026, приём панели
 * беседы): её бар стоит НА ЛИНИИ баров хоста (`threadBarClass`: мессенджер
 * h-14, проект h-10); в шапке окна справа — крестик «Закрыть» у края колонки
 * (вердикт 25.11.2026, #1061; полоса поста — тумблер «Обсудить →/Свернуть ←»,
 * Esc тоже закрывает); бар беседы
 * (`header`) живёт в колонке ленты и сжимается вместе с ней — тоггл панели
 * на его правом краю. Перегородка тянется мышью с памятью
 * (`nodus-thread-w-v2`,
 * императивный drag по канону use-chat-width); открытие — вталкивание окна
 * шириной (transition-[width], как панель «О задаче»); transition — ТОЛЬКО
 * на toggle: при внешнем resize контейнера окно следует 1:1 (гейт
 * containerMoving, issue #65 — иначе «гармошка»/пружина ленты). Узкая зона
 * (< 640px: лента 320 + тред 320) — фолбэк drill-down: тред заменяет ленту с
 * кнопкой «К ленте» (бар беседы остаётся). Посты ленты сжимаются с лентой
 * (w-full max-w-2xl).
 *
 * СВЯЗИ «пост → тред» НЕТ (вердикт владельца 15.09.2026): грамматика
 * контура — для ПОСТОЯННОЙ структуры (рейка, вкладки, рамка), а пост —
 * движущийся контент (скролл/подгрузка ломали замер); бары — запретная зона
 * для связей. Семантику «к какому посту тред» несёт корневой пост внутри
 * окна. Панель беседы — ОДНА на беседу у контейнера страницы/карточки,
 * при открытом треде — области «Вся беседа / Этот тред».
 */
export function ChannelView({
  conversationId,
  threadRootId,
  onOpenThread,
  onCloseThread,
  header,
  threadBarClass = 'h-14',
  canPost,
  showWallpaper = true,
}: {
  conversationId: string;
  threadRootId: string | null;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  /** Доменный гейт ленты (канал проекта: объявления — только руководство). */
  canPost?: boolean;
  /** Отключается, когда фон уже вынесен на внешний контейнер мессенджера. */
  showWallpaper?: boolean;
  /** Бар беседы — рендерится в колонке ленты (сжимается вместе с ней при
   *  открытии треда); у карточки проекта своего бара нет — не передаётся. */
  header?: ReactNode;
  /** Высота бара треда = высота бара хоста (линии border-b продолжаются
   *  друг в друга — канон панели беседы). */
  threadBarClass?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);
  /** Для какого threadRootId контейнер уже замерен: при открытии треда ждём
   *  синхронный замер в layout-эффекте и только потом монтируем окно. */
  const [measuredRootId, setMeasuredRootId] = useState<string | null | undefined>(undefined);
  /** Контейнер замерен хотя бы раз: контент окна держим и во время закрытия. */
  const measured = measuredRootId !== undefined;
  // Содержимое окна треда — только по замеренной раскладке (#1367): до замера
  // контейнер «узкий», и монтировавшийся на один коммит drill-вариант успевал
  // эффектами забрать цель прыжка (уведомление о правке/ответе, `?thread=`) —
  // настоящее side-окно открывалось без цели, в конец обсуждения. При открытии
  // треда после мгновенного закрытия панели старый замер уже не актуален —
  // замеряем синхронно в layout-эффекте до кадра (без мелькания drill).
  const [containerMoving, setContainerMoving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const prevRootRef = useRef(threadRootId);
  const toggleTimer = useRef(0);
  const settleTimer = useRef(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => setContainerW(el.clientWidth);
    sync();
    const ro = new ResizeObserver(() => {
      // Контейнер меняет ширину ИЗВНЕ (drag колонки чата, рельса, окно): цель
      // ширины окна перевязывается каждый кадр, и transition на окне отстаёт
      // eased-шагами («гармошка», issue #65). Пока идёт resize — transition
      // снимаем; переключение самого окна (toggling) transition сохраняет.
      sync();
      setContainerMoving(true);
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => setContainerMoving(false), 150);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(settleTimer.current);
    };
  }, []);

  // Синхронный замер при открытии/смене треда: панель могла закрыться
  // мгновенно в том же коммите, старый containerW уже не актуален — до кадра
  // (layout-эффект) читаем живую ширину и только потом монтируем окно.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setContainerW(el.clientWidth);
    setMeasuredRootId(threadRootId);
  }, [threadRootId]);

  const rootChanged = prevRootRef.current !== threadRootId;
  useLayoutEffect(() => {
    if (prevRootRef.current === threadRootId) return;
    prevRootRef.current = threadRootId;
    setToggling(true);
    window.clearTimeout(toggleTimer.current);
    toggleTimer.current = window.setTimeout(() => setToggling(false), DRAWER_DURATION_MS + 20);
  }, [threadRootId]);
  useEffect(() => () => window.clearTimeout(toggleTimer.current), []);

  // Живой верхний предел ширины окна: потолок THREAD_MAX_W, пол — минимум
  // окна, между ними — контейнер минус лента и перегородка (threadMaxW —
  // единственная формула); запомненная ширина клампится им же
  // (use-pane-width) — drag стартует от эффективной ширины без скачка на
  // первом пикселе (вердикт валидатора #42).
  const maxW = containerW ? threadMaxW(containerW) : THREAD_MAX_W;
  const { width, onDividerDown, dragging } = usePaneWidth({
    storeKey: 'nodus-thread-w-v2',
    defaultW: THREAD_DEFAULT_W,
    minW: MIN_THREAD_W,
    maxW,
    paneRef,
  });

  // Обёртка окна монтируется СРАЗУ и ПОСТОЯННО (w-0), контент — при открытии
  // (приём панели беседы, баг-вердикт 15.09.2026: «окно треда после
  // перезагрузки первый раз появляется резко»): свежий элемент, рождённый
  // в целевой ширине, transition не даёт — обёртка обязана СТОЯТЬ в DOM в
  // покое до первого открытия, тогда transition идёт с первого кадра даже
  // после Ctrl+R. Скролл ленты при открытии/закрытии не теряется.
  const open = threadRootId !== null;
  const layoutReady = open && measuredRootId === threadRootId;
  const measuredSide = open && isSideBySide(containerW);
  const pending = open && !layoutReady && measured;
  // Ветку drill/side выбираем по актуальной ширине; пока идёт замер нового
  // threadRootId — сохраняем прежнюю ветку, чтобы лента/бар/обёртка окна не
  // перемонтировались на один коммит (иначе теряется transition открытия и
  // состояние ленты). Замеряется только монтирование ThreadPane (layoutReady).
  const sideLayoutRef = useRef(true);
  const sideLayout = !open ? true : pending ? sideLayoutRef.current : measuredSide;
  useLayoutEffect(() => {
    if (!open) sideLayoutRef.current = true;
    else if (layoutReady) sideLayoutRef.current = measuredSide;
  }, [layoutReady, measuredSide, open]);
  const effW = threadWidth(width, containerW || THREAD_MAX_W);
  // Удерживаем окно треда ровно на время плавного закрытия, затем чисто
  // размонтируем (чтобы не держать сокет-подписку и читаемость треда, #1266).
  const shownThreadRootId = usePresenceValue(open && sideLayout ? threadRootId : null);
  const transitionOn = toggling || rootChanged;

  // Закрытие окна Nodus крестиком `[×]` (уход в трей) сбрасывает открытый тред
  // по модели Telegram Desktop — при повторном открытии нет фантомных прочтений
  // и тред открывается заново на актуальном месте (#1569).
  useEffect(() => {
    if (!threadRootId) return;
    return subscribeShellHide(() => onCloseThread());
  }, [threadRootId, onCloseThread]);

  // Esc закрывает тред (критерий приёмки #42). Radix-меню/поповеры съедают
  // Esc сами (defaultPrevented + popper-обёртка в DOM) — приём SliderPanel.
  // Capture-фаза + preventDefault: внутренний слой ПОТРЕБЛЯЕТ клавишу, иначе
  // один Esc закрывал бы и тред, и карточку слайдера поверх (канон «один
  // Escape = один слой», вердикт валидатора #42).
  useEffect(() => {
    if (!threadRootId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (hasOpenPopperLayer()) return;
      // Слойность (канон «один Escape = один слой», ADR-0009): если поверх
      // страницы с тредом открыта карточка слайдера — клавиша её, фоновый
      // тред молчит; тред ВНУТРИ верхней карточки закрывается как обычно.
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      e.preventDefault();
      onCloseThread();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [threadRootId, onCloseThread]);

  return (
    <div ref={containerRef} className="relative flex h-full min-w-0 flex-1">
      {open && !sideLayout ? (
        <div className="flex h-full min-w-0 flex-1 flex-col">
          {header}
          <div className="relative z-0 min-h-0 min-w-0 flex-1">
            {layoutReady ? (
              <ThreadPane
                key={threadRootId}
                conversationId={conversationId}
                threadRootId={threadRootId}
                variant="drill"
                canPin={canPost}
                onClose={onCloseThread}
              />
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {/* Колонка ленты: бар беседы живёт ЗДЕСЬ и сжимается вместе с
              лентой при открытии треда — тоггл панели на его правом краю
              (вердикт владельца 15.09.2026). */}
          <div className="flex h-full min-w-0 flex-1 flex-col">
            {header}
            <div className="relative z-0 min-h-0 min-w-0 flex-1">
              <ThreadFeed
                conversationId={conversationId}
                onOpenThread={onOpenThread}
                onCloseThread={onCloseThread}
                openThreadId={threadRootId}
                canPost={canPost}
                showWallpaper={showWallpaper}
              />
            </div>
          </div>
          {/* Обёртка окна и перегородка — ВСЕГДА в DOM (w-0 в покое, см.
              комментарий выше: первое открытие после перезагрузки плавное);
              aria-hidden на контейнере НЕ ставим: он вырезал бы ручку
              role=separator из дерева доступности. */}
          <div
            className={cn(
              'relative shrink-0 transition-opacity',
              open ? 'w-px bg-border opacity-100' : 'w-0 overflow-hidden opacity-0',
            )}
          >
            {open ? (
              // Хит-зона — первые 12px ОКНА ТРЕДА (справа от линии), не
              // поверх ленты: правый край ленты занят её скроллбаром, и
              // нависание перегородки отбирало у него мышь (#1366).
              <div
                onPointerDown={onDividerDown}
                role="separator"
                aria-orientation="vertical"
                aria-label={ui.common.resizePanel}
                title={ui.common.resizePanel}
                className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
              />
            ) : null}
          </div>
          <div
            ref={paneRef}
            aria-hidden={!open}
            inert={!open}
            className={cn(
              'h-full shrink-0 overflow-hidden',
              // transition — только для toggle открытия/закрытия и drag-
              // коммита; пока контейнер меняет ширину (containerMoving) —
              // окно следует 1:1 (issue #65: с transition — «гармошка»).
              // Но переключение окна (toggling/rootChanged) transition не
              // теряет, даже если контейнер в этот момент меняет ширину.
              !dragging && (!containerMoving || transitionOn) && DRAWER_WIDTH_TRANSITION,
            )}
            style={{ width: open ? effW : 0 }}
          >
            <div className="h-full" style={{ width: dragging ? '100%' : effW }}>
              {shownThreadRootId && measured && (!open || layoutReady) ? (
                <SurfaceVisibilityProvider visible={open}>
                  <ThreadPane
                    key={shownThreadRootId}
                    conversationId={conversationId}
                    threadRootId={shownThreadRootId}
                    variant="side"
                    barClass={threadBarClass}
                    canPin={canPost}
                    onClose={onCloseThread}
                  />
                </SurfaceVisibilityProvider>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
