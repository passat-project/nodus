import type { StageColor } from '@nodus/contracts';

/** Тон стадии/типа → классы чипа, точки-порта, тинта колонки, свотча палитры
 *  и глифа типа. Только токены темы «Инструмент» (I15: hex в разметке запрещён). */
export const stageTone: Record<
  StageColor,
  { chip: string; dot: string; tint: string; swatch: string; glyph: string }
> = {
  neutral: {
    chip: 'border-border bg-accent/40 text-secondary-foreground',
    dot: 'bg-muted-foreground',
    /* Нейтральный колодец колонки (#403, #1566): глубже листа и поднятой карточки в обеих темах. */
    tint: 'board-col-neutral',
    swatch: 'bg-muted-foreground',
    glyph: 'text-muted-foreground',
  },
  info: {
    chip: 'border-info/40 bg-info-soft/60 text-info',
    dot: 'bg-info',
    tint: 'board-col-info',
    swatch: 'bg-info',
    glyph: 'text-info',
  },
  success: {
    chip: 'border-success/40 bg-success-soft/60 text-success',
    dot: 'bg-success',
    tint: 'board-col-success',
    swatch: 'bg-success',
    glyph: 'text-success',
  },
  warning: {
    chip: 'border-warning/40 bg-warning-soft/60 text-warning',
    dot: 'bg-warning',
    tint: 'board-col-warning',
    swatch: 'bg-warning',
    glyph: 'text-warning',
  },
  danger: {
    chip: 'border-danger/40 bg-danger-soft/60 text-danger',
    dot: 'bg-danger',
    tint: 'board-col-danger',
    swatch: 'bg-danger',
    glyph: 'text-danger',
  },
  violet: {
    chip: 'border-tone-violet/40 bg-tone-violet-soft/60 text-tone-violet',
    dot: 'bg-tone-violet',
    tint: 'board-col-violet',
    swatch: 'bg-tone-violet',
    glyph: 'text-tone-violet',
  },
  teal: {
    chip: 'border-tone-teal/40 bg-tone-teal-soft/60 text-tone-teal',
    dot: 'bg-tone-teal',
    tint: 'board-col-teal',
    swatch: 'bg-tone-teal',
    glyph: 'text-tone-teal',
  },
  orange: {
    chip: 'border-tone-orange/40 bg-tone-orange-soft/60 text-tone-orange',
    dot: 'bg-tone-orange',
    tint: 'board-col-orange',
    swatch: 'bg-tone-orange',
    glyph: 'text-tone-orange',
  },
  pink: {
    chip: 'border-tone-pink/40 bg-tone-pink-soft/60 text-tone-pink',
    dot: 'bg-tone-pink',
    tint: 'board-col-pink',
    swatch: 'bg-tone-pink',
    glyph: 'text-tone-pink',
  },
  cyan: {
    chip: 'border-tone-cyan/40 bg-tone-cyan-soft/60 text-tone-cyan',
    dot: 'bg-tone-cyan',
    tint: 'board-col-cyan',
    swatch: 'bg-tone-cyan',
    glyph: 'text-tone-cyan',
  },
};

export const stageColorOrder: StageColor[] = [
  'neutral',
  'info',
  'success',
  'warning',
  'danger',
  'violet',
  'teal',
  'orange',
  'pink',
  'cyan',
];
