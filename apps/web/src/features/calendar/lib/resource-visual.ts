import {
  Box,
  Car,
  DoorOpen,
  Key,
  Monitor,
  Package,
  Projector,
  Truck,
  UserCheck,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

import { ui } from '@nodus/contracts';

/** Доступные иконки типов ресурсов (ключи хранятся в БД, подписи берутся из i18n). */
export const RESOURCE_ICON_LIST: readonly { name: string; label: string; Icon: LucideIcon }[] = [
  { name: 'DoorOpen', label: ui.calendar.icons.DoorOpen, Icon: DoorOpen },
  { name: 'Car', label: ui.calendar.icons.Car, Icon: Car },
  { name: 'UserCheck', label: ui.calendar.icons.UserCheck, Icon: UserCheck },
  { name: 'Package', label: ui.calendar.icons.Package, Icon: Package },
  { name: 'Monitor', label: ui.calendar.icons.Monitor, Icon: Monitor },
  { name: 'Truck', label: ui.calendar.icons.Truck, Icon: Truck },
  { name: 'Wrench', label: ui.calendar.icons.Wrench, Icon: Wrench },
  { name: 'Key', label: ui.calendar.icons.Key, Icon: Key },
  { name: 'Projector', label: ui.calendar.icons.Projector, Icon: Projector },
  { name: 'Box', label: ui.calendar.icons.Box, Icon: Box },
];

/** Карта имени иконки в компонент Lucide. */
const ICON_MAP = new Map<string, LucideIcon>(
  RESOURCE_ICON_LIST.map(({ name, Icon }) => [name, Icon]),
);

/** Возвращает иконку типа ресурса по строковому коду (фолбэк — `Box`). */
export function resourceIconOf(name: string | null | undefined): LucideIcon {
  return (name ? ICON_MAP.get(name) : undefined) ?? Box;
}

/** Палитра тонов ресурсов на токенах темы «Инструмент» (без хардкода hex/rgb). */
export interface ResourceToneClasses {
  readonly key: string;
  readonly label: string;
  readonly dot: string;
  readonly bar: string;
  readonly badge: string;
}

/** Предустановленные цветовые тона для типов и карточек ресурсов. */
export const RESOURCE_TONES: readonly ResourceToneClasses[] = [
  {
    key: 'emerald',
    label: ui.calendar.tones.emerald,
    dot: 'bg-success',
    bar: 'border-success/50 bg-success/15 text-foreground hover:border-success',
    badge: 'bg-success/15 text-success',
  },
  {
    key: 'blue',
    label: ui.calendar.tones.blue,
    dot: 'bg-primary',
    bar: 'border-primary/50 bg-primary/15 text-foreground hover:border-primary',
    badge: 'bg-primary/15 text-primary',
  },
  {
    key: 'amber',
    label: ui.calendar.tones.amber,
    dot: 'bg-warning',
    bar: 'border-warning/60 bg-warning/15 text-foreground hover:border-warning',
    badge: 'bg-warning/15 text-warning',
  },
  {
    key: 'violet',
    label: ui.calendar.tones.violet,
    dot: 'bg-chart-4',
    bar: 'border-chart-4/50 bg-chart-4/15 text-foreground hover:border-chart-4',
    badge: 'bg-chart-4/15 text-chart-4',
  },
  {
    key: 'cyan',
    label: ui.calendar.tones.cyan,
    dot: 'bg-chart-2',
    bar: 'border-chart-2/50 bg-chart-2/15 text-foreground hover:border-chart-2',
    badge: 'bg-chart-2/15 text-chart-2',
  },
  {
    key: 'orange',
    label: ui.calendar.tones.orange,
    dot: 'bg-chart-3',
    bar: 'border-chart-3/50 bg-chart-3/15 text-foreground hover:border-chart-3',
    badge: 'bg-chart-3/15 text-chart-3',
  },
  {
    key: 'slate',
    label: ui.calendar.tones.slate,
    dot: 'bg-muted-foreground',
    bar: 'border-border bg-muted text-foreground hover:border-input',
    badge: 'bg-muted text-muted-foreground',
  },
];

/** Поиск набора CSS-классов по имени цвета ресурса (фолбэк — `slate`). */
export function resourceToneOf(color: string | null | undefined): ResourceToneClasses {
  return RESOURCE_TONES.find((t) => t.key === color) ?? RESOURCE_TONES[RESOURCE_TONES.length - 1]!;
}
