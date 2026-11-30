import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SHELL_PANEL_HEIGHT, ui } from '@nodus/contracts';

import {
  ChevronGlyph,
  PauseGlyph,
  PlateButton,
  PlayGlyph,
  StatusDot,
  StopGlyph,
} from './plate-controls.js';
import { elapsedNow, formatElapsed, type TimerWidgetPayload } from './timer-math.js';

const t = ui.desktop;

/**
 * Плашка таймера (#1049) — always-on-top пилюля на периметре монитора,
 * живёт поверх CAD и любых программ. Канон концепта 25.11:
 *
 * - компакт: точка статуса · время · пауза/продолжить · стрелка раскрытия;
 * - развёрнут: точка · № и имя задачи (truncate, полное в title; клик —
 *   карточка задачи) · время · пауза/продолжить · стоп · стрелка свертывания;
 * - пауза НЕ прячет плашку: жёлтая точка, время притушено, «Продолжить»;
 * - зеркало на правом ребре (имя у рамки, кнопки к центру экрана) — порядок
 *   элементов и направление стрелки приходят фактами геометрии от Rust;
 * - скругления по касаниям рамок: угол у рамки прямой, внутренний — круглый;
 * - время тикает ЛОКАЛЬНО от якоря elapsedSeconds+updatedAt (push только на
 *   смену состояния), paused заморожен;
 * - ширина окна — по факту контента (как #406 у попапов): измеряем
 *   max-content внутренней строки и сообщаем Rust серией кадров анимации
 *   200 мс (концепт: плавная смена размера).
 *
 * Данные: первичный pull (`popup_get_data`), обновления — live-push
 * `window.__timerWidgetState(json)` от Rust (тем же объектом). Тело пилюли
 * совмещает клик и перетаскивание: нативный хват `timer_widget_start_drag`
 * стартует только после порога 4 px, короткий клик в компактном виде
 * раскрывает пилюлю; магнит периметра — в Rust.
 */

/** Порог различения клика и хвата: до 4 px — клик тела, после — нативный drag. */
const DRAG_THRESHOLD_PX = 6;

/** Трек одного pointer-хвата по телу пилюли. */
interface DragTrack {
  pointerId: number;
  startX: number;
  startY: number;
  dragging: boolean;
}

/** Проявление контента при смене вида (канон панелей — 300мс): окно
 *  ресайзится мгновенно, но фон корня сплошной — ресайз читается как смена
 *  размера плашки, а не «телепорт» пустого окна. Контент мягко проявляется
 *  200мс: маскирует кадр перерисовки WebView2 (research Tauri #13270). */
const PLATE_GROW_CSS = `@keyframes plate-fade {
  from { opacity: 0.55; }
  to { opacity: 1; }
}
.plate-fade { animation: plate-fade 300ms cubic-bezier(0.22, 1, 0.36, 1); }`;

export function TimerPlate() {
  const [data, setData] = useState<TimerWidgetPayload | null>(null);
  /** Локальные оптимистичные настройки — клики отвечают мгновенно, истина
   *  догоняет пушем портала (update-settings → ui prefs → state push). */
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const [showSecondsOverride, setShowSecondsOverride] = useState<boolean | null>(null);
  /** Секундный тик — перерисовка времени. */
  const [, setTick] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);
  /** Активный pointer-хват тела: drag начинается после порога, до него это клик. */
  const dragTrack = useRef<DragTrack | null>(null);
  /** После стартовавшего хвата браузерный click не считается намеренным кликом. */
  const suppressClick = useRef(false);
  /** Текущая применённая ширина окна — старт анимации. */
  const widthNow = useRef(0);
  /** rAF-троттлинг рельсового drag — один IPC на кадр. */
  const dragFrame = useRef(0);
  const readySent = useRef(false);

  // Прозрачное окно + запрет скролла (как у попапов): впритык-геометрия на
  // дробном DPI даёт субпиксельное переполнение — глушим на корне.
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.documentElement.style.overflow = 'clip';
    document.body.style.overflow = 'clip';
  }, []);

  // Применить payload: тема — до рендера (окно невидимо до popup_ready,
  // кадров в чужой теме не бывает, #305). Смена настройки/состояния снимает
  // оптимистичный override — портал прислал новую истину.
  const applyPayload = useCallback((payload: TimerWidgetPayload | null) => {
    if (payload?.theme === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    setExpandedOverride(null);
    setShowSecondsOverride(null);
    setData(payload);
  }, []);

  // Pull-модель: окно забирает первую порцию само (гонки с маунтом нет);
  // обновления — live-push от Rust полным payload тем же каналом.
  useEffect(() => {
    void invoke<TimerWidgetPayload | null>('popup_get_data').then(applyPayload);
    const host = window as {
      __timerWidgetState?: (payload: TimerWidgetPayload | null) => void;
    };
    host.__timerWidgetState = applyPayload;
    return () => {
      delete host.__timerWidgetState;
    };
  }, [applyPayload]);

  const expanded = expandedOverride ?? data?.settings.expanded ?? false;
  const showSeconds = showSecondsOverride ?? data?.settings.showSeconds ?? false;

  // Фиксированное окно + анимация плашки внутри (вердикт 30.11, финал):
  // окно создаётся максимальной ширины и НИКОГДА не ресайзится/не двигается
  // при раскрытии — WebView2 нечего догонять, мерцания нет ни справа, ни
  // сверху. Ширина плашки анимируется CSS-переходом 300мс (канон панелей)
  // от якорного края; пустая площадь окна прозрачна, а Rust-регион обрезает
  // её от кликов. reportSize сообщает ширину ПЛАШКИ — Rust ставит регион.
  const reportSize = useCallback((width: number, height: number) => {
    void invoke('timer_widget_set_size', { width, height })
      .catch(() => undefined)
      .then(() => {
        if (!readySent.current) {
          readySent.current = true;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              void invoke('popup_ready').catch(() => undefined);
            }),
          );
        }
      });
  }, []);

  useLayoutEffect(() => {
    if (!data) return;
    const content = contentRef.current;
    if (!content) return;
    const height = Math.ceil(content.getBoundingClientRect().height);
    // Естественная ширина плашки: scrollWidth не зависит от заданной ширины.
    const target = Math.ceil(content.scrollWidth) + 1;
    const from = widthNow.current;
    if (from === 0) {
      // Первый показ — мгновенно, без анимации (антимерцание старта).
      widthNow.current = target;
      content.style.transition = '';
      content.style.width = `${target}px`;
      reportSize(target, height);
      return;
    }
    if (Math.abs(target - from) < 0.5) {
      content.style.width = `${target}px`;
      reportSize(target, height);
      return;
    }
    const grow = target > from;
    // Раскрытие: регион сразу финальный (клики по пустоте не висят), плашка
    // плавно растёт от якорного края. Сужение: плашка сжимается, регион —
    // после анимации (transitionend + страховка таймаутом).
    if (grow) reportSize(target, height);
    content.style.transition = 'none';
    content.style.width = `${from}px`;
    void content.offsetWidth; // сброс кадра — переход стартует с from
    content.style.transition = 'width 300ms cubic-bezier(0.22, 1, 0.36, 1)';
    content.style.width = `${target}px`;
    widthNow.current = target;
    if (!grow) {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        content.style.transition = '';
        reportSize(target, height);
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.propertyName !== 'width') return;
        content.removeEventListener('transitionend', onEnd);
        finish();
      };
      content.addEventListener('transitionend', onEnd);
      window.setTimeout(() => {
        content.removeEventListener('transitionend', onEnd);
        finish();
      }, 380);
    }
  }, [data, expanded, showSeconds, reportSize]);

  // Локальный секундный тик: плашка дотикивет от якоря elapsedSeconds+
  // updatedAt; push от портала редкий (только смена состояния/настроек).
  useEffect(() => {
    if (!data) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), 500);
    return () => window.clearInterval(timer);
  }, [data]);

  if (!data) {
    return <div className="h-screen w-screen bg-transparent" />;
  }

  const paused = data.state === 'paused';
  const mirror = data.dock?.mirror === true;
  const seconds = elapsedNow(data, Date.now());
  const timeText = formatElapsed(seconds, showSeconds);

  function sendAction(action: 'pause' | 'resume' | 'stop' | 'open-task') {
    if (!data) return;
    void invoke('timer_widget_action', {
      payload: { action, entryId: data.entryId },
    }).catch(() => undefined);
  }

  function toggleExpanded() {
    if (!data) return;
    const next = !expanded;
    setExpandedOverride(next);
    void invoke('timer_widget_action', {
      payload: { action: 'update-settings', expanded: next },
    }).catch(() => undefined);
  }

  function toggleShowSeconds() {
    if (!data) return;
    const next = !showSeconds;
    setShowSecondsOverride(next);
    void invoke('timer_widget_action', {
      payload: { action: 'update-settings', showSeconds: next },
    }).catch(() => undefined);
  }

  /** Время — контрол личной настройки: развёрнутый вид переключает секунды,
   *  компактный сначала раскрывается (иначе цель секунд недостижима). */
  function activateTime() {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (!expanded) {
      toggleExpanded();
      return;
    }
    toggleShowSeconds();
  }

  /** Клик и drag живут на одном теле: до порога это потенциальный клик,
   *  после порога — нативный хват окна. Кнопки действий хвата не дают;
   *  контрол времени даёт (он занимает заметную часть компактной пилюли). */
  function onBodyPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    suppressClick.current = false;
    dragTrack.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
  }

  function onBodyPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragTrack.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.dragging) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.dragging = true;
      suppressClick.current = true;
      // Захват указателя: движение продолжает приходить даже когда курсор
      // уехал за пределы узкого окна пилюли — рельса не обрывается.
      (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    }
    // Рельса периметра: курсор уходит в Rust каждый кадр (screenX/Y —
    // логические экранные координаты), окно едет за пальцем мгновенно.
    if (dragFrame.current) return;
    const sx = event.screenX;
    const sy = event.screenY;
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = 0;
      void invoke('timer_widget_drag_to', { x: sx, y: sy }).catch(() => undefined);
    });
  }

  function endBodyPointer(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragTrack.current;
    if (drag?.pointerId !== event.pointerId) return;
    if (drag.dragging) {
      void invoke('timer_widget_drag_end').catch(() => undefined);
      // Подавление живёт только до клика, который браузер шлёт сразу после
      // pointerup; следующая задача его снимает — клики по стопу не глотаются.
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    }
    dragTrack.current = null;
  }

  /** Capture-фаза: если был настоящий хват, клик (в т.ч. по кнопке под
   *  пальцем) не является намерением — гасим до обработчиков контролов. */
  function onRootClickCapture(event: React.MouseEvent<HTMLDivElement>) {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  /** Click здесь надёжнее ручного сравнения координат up/down: браузер сам
   *  не шлёт его после настоящего native-drag, а страховка suppressClick
   *  закрывает редкий случай отклонённого ОС хвата. */
  function onBodyClick(event: React.MouseEvent<HTMLDivElement>) {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    // Раскрытие кликом по телу — поведение компактной пилюли (канон);
    // развёрнутая сворачивается только явной стрелкой.
    if (expanded || (event.target as HTMLElement).closest('button')) return;
    toggleExpanded();
  }

  // Стрелка: в развёрнутом — направление сужения к якорному концу (где имя):
  // обычный порядок — влево, зеркало правого ребра — вправо; в компактной —
  // направление раскрытия (противоположно). Клик — переключение размера,
  // настройка уезжает в портал update-settings.
  const arrowRight = expanded ? mirror : !mirror;

  // Время в развёрнутом виде — личная настройка секунд; в компактном его
  // клик ведёт туда же, куда клик по телу, — раскрывает пилюлю, а тултип
  // сохраняет имя задачи по канону компактного вида.
  let timeAction = t.timerExpand;
  let timeTitle = paused ? `${data.task.title} — ${ui.tasks.timer.paused}` : data.task.title;
  if (expanded) {
    timeAction = showSeconds ? t.timerHideSeconds : t.timerShowSeconds;
    timeTitle = timeAction;
  }

  // Скругления по касаниям рамок монитора (концепт): угол у рамки прямой,
  // скруглён только внутренний; вне рамок — капсула.
  const touch = data.dock?.touch;
  const round = '10px';
  const radius = touch
    ? `${touch.top || touch.left ? '0' : round} ${touch.top || touch.right ? '0' : round} ${
        touch.bottom || touch.right ? '0' : round
      } ${touch.bottom || touch.left ? '0' : round}`
    : round;

  return (
    // Клик по телу компактной пилюли раскрывает её; перетаскивание — тем
    // же хватом, но только после порога 4 px. Магнит периметра делает Rust
    // после затихания Moved-шлейфа.
    <div
      className={`flex h-screen w-screen cursor-grab items-start overflow-clip bg-transparent font-sans select-none ${mirror ? 'justify-end' : 'justify-start'}`}
      onClickCapture={onRootClickCapture}
      data-plate-root="true"
      onPointerDown={onBodyPointerDown}
      onPointerMove={onBodyPointerMove}
      onPointerUp={endBodyPointer}
      onPointerCancel={endBodyPointer}
      onClick={onBodyClick}
    >
      <style>{PLATE_GROW_CSS}</style>
      <div
        ref={contentRef}
        key={expanded ? 'expanded' : 'compact'}
        style={{ height: SHELL_PANEL_HEIGHT, borderRadius: radius }}
        className="bg-primary text-primary-foreground flex w-max items-center gap-2 overflow-clip px-3"
      >
        <StatusDot paused={paused} />
        {expanded ? (
          // Имя задачи кликабельно — карточка задачи в портале; длинное
          // обрезается многоточием, полное — в тултипе (концепт). max-width
          // держит пилюлю в разумных пределах и участвует в измерении.
          <button
            type="button"
            onClick={() => sendAction('open-task')}
            title={`${data.task.title} — ${t.timerOpenTask}`}
            className="flex min-w-0 max-w-[150px] shrink cursor-pointer items-baseline gap-1 text-left"
          >
            <span className="text-white/70 shrink-0 text-[12px] leading-none tabular-nums">
              №{data.task.number}
            </span>
            <span className="truncate text-[13px] leading-none font-medium">{data.task.title}</span>
          </button>
        ) : null}
        <button
          type="button"
          data-timer-time="true"
          onClick={activateTime}
          aria-label={`${timeText} — ${timeAction}`}
          title={timeTitle}
          className={`shrink-0 cursor-pointer rounded text-[14px] leading-none font-semibold tabular-nums ${
            paused ? 'text-white/60' : ''
          }`}
        >
          {timeText}
        </button>
        {paused ? (
          <PlateButton label={ui.tasks.timer.resume} onClick={() => sendAction('resume')}>
            <PlayGlyph className="size-3.5" />
          </PlateButton>
        ) : (
          <PlateButton label={ui.tasks.timer.pause} onClick={() => sendAction('pause')}>
            <PauseGlyph className="size-3.5" />
          </PlateButton>
        )}
        {expanded ? (
          <PlateButton label={ui.tasks.timer.stop} onClick={() => sendAction('stop')}>
            <StopGlyph className="size-3.5" />
          </PlateButton>
        ) : null}
        <PlateButton label={expanded ? t.timerCollapse : t.timerExpand} onClick={toggleExpanded}>
          <ChevronGlyph className="size-4" right={arrowRight} />
        </PlateButton>
      </div>
    </div>
  );
}
