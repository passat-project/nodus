import { useEffect } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { OverlayScope } from '@nodus/ui/lib/overlay-scope';
import { cn } from '@nodus/ui/lib/utils';
import { ArrowLeft, X } from 'lucide-react';

import { useFrameReady } from '../use-frame-ready.js';
import { hasOpenPopperLayer, queryVisibleDialogs } from '../../lib/overlay-layers.js';
import { DRAWER_WIDTH_TRANSITION } from './drawer-motion.js';

/** Ширина правой панели окна-сплита (общий канон). */
export const SIDE_PANEL_WIDTH = 384;

/** Открыт ли сейчас оверлей Radix (меню, поповер, список, диалог) — Esc его. */
function overlayOpen(): boolean {
  return hasOpenPopperLayer() || queryVisibleDialogs().length > 0;
}

/**
 * Правая панель окна-сплита — канон панели беседы мессенджера (вердикт
 * владельца 20.10.2026: «как в мессенджере»): ПОЛНОВЫСОТНАЯ колонка-сиблинг
 * рабочей области, занимает и верхний бар — её шапка h-14 (название слева,
 * крестик у края справа) продолжает линию border-b бара окна; border-l
 * отделяет от холста. Выезжает справа налево шириной и СУЖАЕТ холст: граф не
 * двигается, край холста его просто обрезает. Обёртка монтирована всегда
 * (w-0), класс раскрытия — после двух кадров (`useFrameReady`): первое
 * открытие после перезагрузки тоже плавное (закон выдвижных поверхностей).
 * Прокрутка только вертикальная. Esc закрывает панель (если не открыт
 * оверлей). Вложенных страниц у панели нет (#1076): настройка разделов —
 * окно по центру, панель — навигация.
 */
export function SidePanel({
  open,
  title,
  leading,
  onBack,
  backLabel,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** Плитка идентичности перед заголовком (значок сущности в цвете). */
  leading?: React.ReactNode;
  /** Кнопка «Назад» слева в шапке на одной линии с заголовком и крестиком. */
  onBack?: () => void;
  /** Подпись кнопки «Назад» для тултипа и скринридера. */
  backLabel?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ready = useFrameReady();

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || overlayOpen()) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  return (
    <div
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'h-full shrink-0 overflow-hidden',
        DRAWER_WIDTH_TRANSITION,
        open && ready ? 'w-[384px]' : 'w-0',
      )}
    >
      {/* nokey: Delete/Backspace на контролах панели (Select, Switch) не
          удаляют выделенное на холсте (фильтр клавиш React Flow). */}
      <aside className="nokey flex h-full w-[384px] flex-col border-l border-border bg-card">
        <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border px-3">
          {onBack ? (
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 hover:bg-accent"
              onClick={onBack}
              aria-label={backLabel ?? ui.common.back}
              title={backLabel ?? ui.common.back}
            >
              <ArrowLeft />
            </Button>
          ) : null}
          {leading ? <span className="shrink-0">{leading}</span> : null}
          <NodeLabel label={title} className="min-w-0 truncate pl-1" />
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto shrink-0 hover:bg-accent"
            onClick={onClose}
            aria-label={ui.common.close}
          >
            <X />
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-x-hidden overflow-y-auto p-4 *:min-w-0">
          <OverlayScope active={open}>{children}</OverlayScope>
        </div>
      </aside>
    </div>
  );
}
