/**
 * Единый стиль капсулы даты для инлайн-чипа в ленте (`DayChip`) и плавающей
 * даты сверху (`DayBubble`): одинаковые обводка, фон, радиус и типографика —
 * чип начала чата, разделители дней и плавающая дата визуально идентичны, а
 * перехват на линии `top-2` проходит без шва.
 */
export const DAY_PILL_CLASS =
  'rounded-full border border-border bg-card/90 px-2.5 py-0.5 font-mono text-label-sm tracking-wide text-muted-foreground uppercase shadow-none backdrop-blur-sm';

/** Стиль служебного маркера («Непрочитанные сообщения»): мягче даты, без рамки. */
const MARKER_PILL_CLASS =
  'rounded-full bg-muted/40 px-2.5 py-0.5 font-mono text-label-sm tracking-wide text-muted-foreground uppercase';

/**
 * Дата-чип (план docs/mvp/archive/chat-messages-plan.md): центрированный чип-разделитель
 * при смене дня — «Сегодня» / «Вчера» / «5 сентября». Метка — `formatDayLabel`
 * (message-groups.ts); сам чип — моно-мелочь на токенах, без хардкода строк.
 *
 * `kind='marker'` — служебная плашка того же вида, но НЕ дата (разделитель
 * непрочитанных): плавающая дата (#997) такие маркеры не читает.
 */
export function DayChip({ label, kind = 'date' }: { label: string; kind?: 'date' | 'marker' }) {
  const isDate = kind === 'date';
  return (
    <div
      role="separator"
      aria-label={label}
      data-day-chip={isDate ? '' : undefined}
      data-day-label={isDate ? label : undefined}
      className="flex justify-center"
    >
      <span
        data-day-marker={isDate ? undefined : ''}
        className={isDate ? DAY_PILL_CLASS : MARKER_PILL_CLASS}
      >
        {label}
      </span>
    </div>
  );
}
