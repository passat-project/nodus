import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { UI_SCALE } from '../ui/ui-scale.js';

/**
 * Слой контура пузыря (#155, ревизия 10 — ЕДИНАЯ ЛИНИЯ ГРАНИЦЫ).
 * История репро владельца: полоса пузыря (box-shadow inset) и полоса хвоста
 * (SVG-штрих) на ЦЕЛЫХ зумах совпадали, на дробных (110/150/175%) хвост
 * оказывался «чуть глубже» — браузер округляет края CSS-тени к физическим
 * пикселям не так, как растеризует SVG-штрих; два механизма никогда не
 * сойдутся идеально. Решение: ВСЯ граница — ОДИН замкнутый SVG-контур
 * (коробка пузыря с радиусами + силуэт хвоста одной кривой), один штрих,
 * один растеризатор: коробке и хвосту физически нечем расходиться.
 *
 * Полоса: штрих (полная ширина 4css, внутрь 2) + прикрытие цветом заливки
 * (полная 2css, внутрь 1) + клип по силуэту = видимая полоса [1,2] css px
 * от края — глубина прежней box-shadow полосы (под рамкой 1px). Прикрытие
 * на коробке невидимо (тот же цвет, что фон пузыря, — рисуется поверх
 * фона), на хвосте съедает первый пиксель от края.
 *
 * Заливка плавника живёт здесь же (внизу,translate/scale от 20-юнитовой
 * геометрии с привязкой к device-сетке — вердикт владельца р.9: заливка
 * ровная на ВСЕХ зумах; механику не трогать). Слой — inset-0 (бокс пузыря),
 * pointer-events-none, overflow-visible (плавник выходит за край).
 * Пересчёт: ResizeObserver (текст/вложения меняют размер) + window resize
 * (зум браузера). Пустой svg ничего не рисует — прятать до замера НЕЛЬЗЯ
 * (display:none убивает раскладку и измерение, урок р.8).
 */
const FIN_UNITS = 20;
/** Радиус углов пузыря = rounded-xl токена темы (--radius-xl = 14 дизайн-px,
 *  0.875rem): силуэт SVG обязан совпадать с CSS-клипом контента — рассинхрон
 *  виден у full-bleed картинок (углы картинки круглее силуэта заливки,
 *  баг-вердикт #187 п.2). */
const BOX_RADIUS = 14 * UI_SCALE;
/** Полосы: штрих полной шириной 4css (внутрь 2), прикрытие 2css (внутрь 1)
 *  — видимая полоса [1,2] css px. */
const RING_STROKE_CSS = 4;
const COVER_STROKE_CSS = 2;

const f = (n: number) => Math.round(n * 100) / 100;

/** Замкнутый контур пузыря (css px, по часовой от левого-верхнего угла):
 *  радиусы углов — как rounded-xl; угол со стороны хвоста ПРЯМОЙ, в него
 *  вписан плавник одной кривой (стык — точка на кромке, вход вертикален). */
function outlinePath(
  w: number,
  h: number,
  side: 'left' | 'right' | null,
  u: number,
  radius: number = BOX_RADIUS,
  /** Радиус ВЕРХНИХ углов: 0 — прямые (нижняя часть медиа-сообщения стыкуется
   *  с картинкой вплотную, раунд 15: полный пузырь прилипал с дугами). */
  topRadius?: number,
): string {
  const r = Math.min(radius, w / 2, h / 2);
  const rt = Math.min(topRadius ?? radius, w / 2, h / 2);
  if (side === null) {
    return `M${f(rt)} 0 H${f(w - rt)} A${f(rt)} ${f(rt)} 0 0 1 ${f(w)} ${f(rt)} V${f(h - r)} A${f(r)} ${f(r)} 0 0 1 ${f(w - r)} ${f(h)} H${f(r)} A${f(r)} ${f(r)} 0 0 1 0 ${f(h - r)} V${f(rt)} A${f(rt)} ${f(rt)} 0 0 1 ${f(rt)} 0 Z`;
  }
  if (side === 'left') {
    return (
      `M${f(rt)} 0 H${f(w - rt)} A${f(rt)} ${f(rt)} 0 0 1 ${f(w)} ${f(rt)} V${f(h - r)}` +
      ` A${f(r)} ${f(r)} 0 0 1 ${f(w - r)} ${f(h)} H0` +
      ` L${f(-5.2 * u)} ${f(h)}` +
      ` Q${f(-7.8 * u)} ${f(h - 0.4 * u)} ${f(-6.5 * u)} ${f(h - 1.5 * u)}` +
      ` C${f(-3.5 * u)} ${f(h - 2.5 * u)} 0 ${f(h - 4.5 * u)} 0 ${f(h - 9 * u)}` +
      ` V${f(rt)} A${f(rt)} ${f(rt)} 0 0 1 ${f(rt)} 0 Z`
    );
  }
  return (
    `M${f(rt)} 0 H${f(w - rt)} A${f(rt)} ${f(rt)} 0 0 1 ${f(w)} ${f(rt)} V${f(h - 9 * u)}` +
    ` C${f(w)} ${f(h - 4.5 * u)} ${f(w + 3.5 * u)} ${f(h - 2.5 * u)} ${f(w + 6.5 * u)} ${f(h - 1.5 * u)}` +
    ` Q${f(w + 7.8 * u)} ${f(h - 0.4 * u)} ${f(w + 5.2 * u)} ${f(h)} L${f(w)} ${f(h)} H${f(r)}` +
    ` A${f(r)} ${f(r)} 0 0 1 0 ${f(h - r)} V${f(rt)} A${f(rt)} ${f(rt)} 0 0 1 ${f(rt)} 0 Z`
  );
}

interface LayerGeom {
  /** Размеры бокса пузыря (css px, device-снап — рёбра коробки в целых
   *  физических пикселях, как у CSS-бокса: заливка/кольцо crisp на всех
   *  зумах). */
  w: number;
  h: number;
  /** Масштаб юнита плавника (css px, device-снап — р.9). */
  unit: number;
}

function measureLayer(el: SVGSVGElement): LayerGeom {
  // Размеры — ДРОБНЫЕ layout-px из getComputedStyle (used width/height):
  // трансформ предка (FLIP-слайдер) их не искажает (не rect), а округление
  // clientWidth до целого давало ±0.5px дрейф силуэта от CSS-клипа картинки —
  // видимые щели/дуги у full-bleed медиа (вердикт #187 п.6).
  // Снап w/h/юнита к device-сетке — КАНОН р.9 (вердикт владельца: «заливка
  // ровная на ВСЕХ зумах; механику не трогать»): без него на дробных DPR
  // (125/175/200%) штрихи кольца/прикрытия ложатся на дробные физические
  // пиксели, прикрытие перестаёт съедать край у стыка плавника —
  // «хвостик разъезжается вертикальной линией» (регрессия раунда 13 —
  // снап ошибочно снимался в раунде 6). Расхождение с клипом ±0.4css
  // прячется под 2css-штрих кольца.
  const dpr = window.devicePixelRatio || 1;
  const styles = getComputedStyle(el);
  const w = Number.parseFloat(styles.width) || 0;
  const h = Number.parseFloat(styles.height) || 0;
  const wDev = Math.max(1, Math.round(w * dpr));
  const hDev = Math.max(1, Math.round(h * dpr));
  const finSizeDev = Math.max(1, Math.round(FIN_UNITS * UI_SCALE * dpr));
  return {
    w: wDev / dpr,
    h: hDev / dpr,
    unit: finSizeDev / dpr / FIN_UNITS,
  };
}

/** Одинаковая ли геометрия слоя (без лишнего ререндера при повторном замере). */
function sameGeom(a: LayerGeom | null, b: LayerGeom): boolean {
  return a !== null && a.w === b.w && a.h === b.h && a.unit === b.unit;
}

/**
 * Замер слоя с СИНХРОННЫМ применением до отрисовки кадра (#1241): обратный вызов
 * ResizeObserver приходит после раскладки и до отрисовки, а обычный `setState`
 * коммитится УЖЕ после кадра. При плавном росте пузыря (раскрытие расшифровки)
 * заливка с хвостиком рисовалась по высоте прошлого кадра: хвостик подпрыгивал
 * при раскрытии и проваливался при сворачивании (покадровый скринкаст компоновщика).
 * `flushSync` коммитит новый силуэт в том же кадре, что и новая высота.
 */
function useLayerGeometry(layerRef: RefObject<SVGSVGElement | null>): LayerGeom | null {
  const [geom, setGeom] = useState<LayerGeom | null>(null);
  // Первый замер — строго в `useLayoutEffect` (до отрисовки кадра Paint, #1525):
  // CSS-фон пузыря прозрачен, заливку рисует SVG; в `useEffect` новый пузырь
  // успевал мелькнуть один кадр без заливки и хвостика.
  useLayoutEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const apply = (sync: boolean): void => {
      const next = measureLayer(el);
      const update = (): void => setGeom((prev) => (sameGeom(prev, next) ? prev : next));
      if (sync) flushSync(update);
      else update();
    };
    // Первый замер — внутри layout-effect обычным setState (React сам применит
    // его синхронно до Paint; flushSync внутри lifecycle запрещён).
    apply(false);
    // jsdom/старые среды без ResizeObserver: слой останется без геометрии —
    // тесты рисование контура не проверяют.
    if (typeof ResizeObserver === 'undefined') return;
    const onResize = (): void => apply(true);
    const observer = new ResizeObserver(onResize);
    observer.observe(el);
    window.addEventListener('resize', onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [layerRef]);
  return geom;
}

/**
 * Слой рисуется для КАЖДОГО пузыря (без хвоста — чистая коробка). Заливка
 * тела пузыря остаётся CSS (фон пузыря), слой рисует только границу и
 * заливку плавника. side — сторона хвоста (только последний пузырь серии).
 *
 * `ringless` (#187, вердикт п.1/п.5): медиа-пузырь БЕЗ границы — изображение
 * идеально является краем пузыря, полоска кольца вокруг картинки запрещена.
 *
 * РАМКА ВЫДЕЛЕНИЯ (вердикт раунда 2 п.1: толстый бордер по границе пузыря
 * ВЕЗДЕ, единой формой): второй svg (z-10, НАД контентом — под full-bleed
 * картинкой нижний слой невидим) обводит ТОТ ЖЕ единый силуэт (коробка +
 * хвост одним контуром, outlinePath) штрихом с клипом по силуэту — хвостик
 * обводится вместе с пузырём, без составных частей. Прозрачна вне выделения
 * (CSS [data-selected]).
 */
export function BubbleOutline({
  side,
  variant,
  ringless = false,
  selectRing = true,
  topRadius,
}: {
  side: 'left' | 'right' | null;
  variant: 'default' | 'card';
  /** Не рисовать кольцо/прикрытие (медиа-пузырь без рамки). */
  ringless?: boolean;
  /** Не рисовать рамку выделения (пузырь-шапка bare-медиа: единый контур
   *  сообщения рисует SelectRing на внешней обёртке — второго контура не нужно). */
  selectRing?: boolean;
  /** Радиус ВЕРХНИХ углов: 0 — прямые (нижняя часть медиа стыкуется с
   *  картинкой, раунд 15). По умолчанию — общий радиус. */
  topRadius?: number;
}) {
  const clipId = `bubble-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const layerRef = useRef<SVGSVGElement>(null);
  const geom = useLayerGeometry(layerRef);

  return (
    <>
      <svg
        ref={layerRef}
        aria-hidden
        data-slot="bubble-outline"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      >
        {geom ? (
          <>
            <defs>
              <clipPath id={clipId} clipPathUnits="userSpaceOnUse">
                <path d={outlinePath(geom.w, geom.h, side, geom.unit, BOX_RADIUS, topRadius)} />
              </clipPath>
            </defs>
            {/* ЕДИНАЯ ЗАЛИВКА: весь силуэт (коробка+плавник) одним путём —
              тинт/фона единый, без второй заливки и её прямоугольника.
              Классы fill-bubble-* — те же правила тинта (globals.css). */}
            <path
              d={outlinePath(geom.w, geom.h, side, geom.unit, BOX_RADIUS, topRadius)}
              className={variant === 'card' ? 'fill-bubble-in' : 'fill-bubble-out'}
            />
            {ringless ? null : (
              <>
                {/* ЕДИНАЯ граница: коробка + хвост одним контуром, штрих [0,2]css
                  внутрь + прикрытие [0,1] цветом заливки, клип по силуэту —
                  видимая полоса [1,2]css по ВСЕМУ периметру одной линией.
                  Цветом управляет globals.css. */}
                <path
                  className="bubble-ring"
                  d={outlinePath(geom.w, geom.h, side, geom.unit, BOX_RADIUS, topRadius)}
                  fill="none"
                  strokeWidth={RING_STROKE_CSS}
                  clipPath={`url(#${clipId})`}
                />
                <path
                  className="bubble-ring-cover"
                  d={outlinePath(geom.w, geom.h, side, geom.unit, BOX_RADIUS, topRadius)}
                  fill="none"
                  strokeWidth={COVER_STROKE_CSS}
                  clipPath={`url(#${clipId})`}
                />
              </>
            )}
          </>
        ) : null}
      </svg>
      {/* РАМКА ВЫДЕЛЕНИЯ (вердикт раунта 2 п.1) — ВТОРОЙ svg того же слоя,
        НАД контентом (z-10; под full-bleed картинкой нижний svg невиден):
        обводит ТОТ ЖЕ единый силуэт (коробка + хвост одним контуром
        outlinePath, общий clipPath) — хвостик обводится вместе с пузырём,
        без составных частей. Штрих 4css с клипом = видимая полоса 2css от
        края. Прозрачна вне выделения (globals.css). */}
      {selectRing ? (
        <svg
          aria-hidden
          data-slot="bubble-select-ring"
          className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible opacity-0"
        >
          {geom ? (
            <path
              d={outlinePath(geom.w, geom.h, side, geom.unit, BOX_RADIUS, topRadius)}
              fill="none"
              stroke="var(--selection-ring)"
              strokeWidth={4}
              clipPath={`url(#${clipId})`}
            />
          ) : null}
        </svg>
      ) : null}
    </>
  );
}

/**
 * ЕДИНЫЙ контур выделения стопки медиа-сообщения (раунд 2 п.1 + раунд 3):
 * самозамер (та же measureLayer — дробные computed layout-px), обводит ВСЮ
 * стопку «шапка+картинка+низ» и ПЛАВНИК одним силуэтом outlinePath — тот же
 * генератор, что у текстовых пузырей: единая «сложная форма» селекта.
 * НАД контентом (z-10), прозрачен вне выделения (globals.css).
 */
export function SelectSilhouetteRing({
  side,
  radius,
}: {
  side: 'left' | 'right' | null;
  /** Радиус коробки силуэта; соло-медиа передают фото-радиус 12css
   *  (меньше пузырёвого — контур обязан совпадать с CSS-клипом картинки). */
  radius?: number;
}) {
  const clipId = `bubble-sel-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const layerRef = useRef<SVGSVGElement>(null);
  const geom = useLayerGeometry(layerRef);

  return (
    <svg
      ref={layerRef}
      aria-hidden
      data-slot="bubble-select-ring"
      className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible opacity-0"
    >
      {geom ? (
        <>
          <defs>
            <clipPath id={clipId} clipPathUnits="userSpaceOnUse">
              <path d={outlinePath(geom.w, geom.h, side, geom.unit, radius)} />
            </clipPath>
          </defs>
          <path
            d={outlinePath(geom.w, geom.h, side, geom.unit, radius)}
            fill="none"
            stroke="var(--selection-ring)"
            strokeWidth={4}
            clipPath={`url(#${clipId})`}
          />
        </>
      ) : null}
    </svg>
  );
}
