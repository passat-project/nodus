/**
 * Дата-чип (план docs/mvp/archive/chat-messages-plan.md): центрированный чип-разделитель
 * при смене дня — «Сегодня» / «Вчера» / «5 сентября». Метка — `formatDayLabel`
 * (message-groups.ts); сам чип — моно-мелочь на токенах, без хардкода строк.
 * Геометрия капсулы (`border border-transparent px-2.5 py-0.5`) совпадает с
 * плавающей датой (`DayBubble`), поэтому прилипание к верху ленты происходит
 * без сдвига ширины, высоты и текста.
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
      <span className="rounded-full border border-transparent bg-muted/40 px-2.5 py-0.5 font-mono text-label-sm tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
    </div>
  );
}
