import { useCallback, useRef, useState, type PointerEvent, type RefObject } from 'react';

import { chatColumnPx } from './branch-panel.js';
import { uiPx } from './ui-scale.js';

const STORE_KEY = 'nodus-card-chat-w-v2';
const DEFAULT_W = uiPx(680);
/** Пол колонки чата при drag (без панелей): экспортирован для рендер-формулы
 *  «чат — буфер сужений»: рефлоу рельсы сужает чат до этого пола, дальше
 *  сужение выталкивает левую зону карточки (канон, issue #63). */
export const MIN_CHAT_W = uiPx(420);
const MIN_W = MIN_CHAT_W;
/** Доля вьюпорта: чат может стать главным, но не выжать содержание целиком.
 *  0.85 (ред. 04.11.2026): на большом мониторе прежние 0.66 упирали чат
 *  раньше минимума левой панели — данные стояли с огромными полями, хотя
 *  панель ещё можно было тянуть. Теперь первым упирается минимум колонки
 *  данных (320), а не доля вьюпорта. */
const MAX_RATIO = 0.85;

/** Минимум ширины чата ПРИ ОТКРЫТОЙ панели карточки задачи («О задаче» или
 *  навигатор ветки, #365): чат сужается до него, дальше — порядок уступок
 *  ряда карточки. */
export const MIN_CHAT_WITH_PANEL = uiPx(280);

function clamp(width: number, floor = MIN_W) {
  return Math.min(Math.max(width, floor), Math.round(window.innerWidth * MAX_RATIO));
}

/**
 * Ширина колонки чата в карточке сущности (задача/проект/сотрудник —
 * закон: где чат, там перегородка двигается с памятью): тянется за
 * разделитель мышью (как сплит в IDE), сохраняется в localStorage — общая
 * память на все карточки портала, дефолт 680px.
 *
 * Drag — ИМПЕРАТИВНО (el.style.width напрямую), БЕЗ setState на каждый кадр:
 * React не рендерит карточку во время тяги (дерево сообщений/полей не
 * пересчитывается — вердикт владельца о лагах); React-state и localStorage
 * обновляются один раз на pointerup. Transition на ширине — только для
 * программных toggle (панель «О задаче» сужает чат), во время drag снят
 * (флаг dragging → gotchas: transition при ручном ресайзе = фризы).
 *
 * @param chatRef — колонка чата, которой drag выставляет ширину напрямую;
 * @param shrink — сколько px временно съедает открытая панель «О задаче»;
 * @param floor — нижний порог ширины колонки при drag (карточки с панелью
 *  беседы: не дать сузить колонку ниже «лента 360 + панель 300»). Он же —
 *  пол рендер-формулы в кадрах drag: ОДНА формула с `chatColumnPx` у рендера
 *  (карточка сотрудника #814 передаёт мягкий пол `MIN_CHAT_WITH_PANEL`).
 * @param ceiling — верхний порог ширины колонки при drag (карточка сотрудника:
 *  профиль слева не уже своего минимума); пол сильнее потолка.
 */
export function useChatWidth(
  chatRef: RefObject<HTMLDivElement | null>,
  shrink = 0,
  floor = MIN_CHAT_WITH_PANEL,
  ceiling = Number.POSITIVE_INFINITY,
) {
  const [chatW, setChatW] = useState(() => {
    const stored = Number(localStorage.getItem(STORE_KEY));
    return Number.isFinite(stored) && stored >= MIN_W ? clamp(stored) : DEFAULT_W;
  });
  const [dragging, setDragging] = useState(false);
  const widthRef = useRef(chatW);
  widthRef.current = chatW;
  const shrinkRef = useRef(shrink);
  shrinkRef.current = shrink;
  const floorRef = useRef(floor);
  floorRef.current = floor;
  const ceilingRef = useRef(ceiling);
  ceilingRef.current = ceiling;

  const onDividerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      // Старт — от ОТРИСОВАННОЙ ширины, а не от памяти: потолок карточки
      // сотрудника (#814) может быть ниже сохранённой (окно сузили), а пол —
      // выше (панель съела ленту). Рендер: max(floor, min(память − shrink,
      // ceiling)); в единицах памяти это max(floor + shrink, min(память,
      // ceiling + shrink)). Ряд ещё не измерен — потолка нет (Infinity),
      // квота пола при этом действует.
      const startW = Math.max(
        floorRef.current + shrinkRef.current,
        Math.min(widthRef.current, ceilingRef.current + shrinkRef.current),
      );
      let latest = startW;
      let raf = 0;
      setDragging(true);
      const onMove = (ev: globalThis.PointerEvent) => {
        // Пол — тот же, что у рендер-формулы карточки: drag и рендер не
        // расходятся в кадрах (карточка сотрудника: мягкий пол 350).
        latest = clamp(startW + (startX - ev.clientX), floorRef.current + shrinkRef.current);
        // Не чаще одного кадра (pointermove идёт плотнее refresh rate).
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          const el = chatRef.current;
          if (el)
            el.style.width = `${chatColumnPx(
              latest,
              shrinkRef.current,
              floorRef.current,
              ceilingRef.current,
            )}px`;
        });
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (raf) cancelAnimationFrame(raf);
        setDragging(false);
        // Коммит в React: стиль ре-рендера совпадает с последним императивным
        // значением — визуального скачка нет. Потолок (профиль слева) съедает
        // из памяти лишнее — перетаскивание на узком окне не копит «мертвый ход».
        // Целые px (#969): дробная ширина при DPR 1.25 давала слою дробное
        // смещение — текст «мылился» до перерисовки. Квота памяти — не ниже
        // пола с учётом съедающего панелью shrink: после отпускания рендер и
        // состояние совпадают, мёртвого хода нет.
        const capped = Math.round(
          Math.max(
            floorRef.current + shrinkRef.current,
            Math.min(latest, ceilingRef.current + shrinkRef.current),
          ),
        );
        setChatW(capped);
        localStorage.setItem(STORE_KEY, String(capped));
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      // pointercancel завершает drag как pointerup (touch/pen/перехват жеста).
      window.addEventListener('pointercancel', onUp);
    },
    [chatRef],
  );

  return { chatW, onDividerDown, dragging };
}
