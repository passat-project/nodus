import { useEffect } from 'react';
import { Check, CornerDownRight, Spline } from 'lucide-react';
import { ui, type FlowEdgeCurve } from '@nodus/contracts';

/** Состояние открытого ПКМ-меню выбора режима отображения связи на холсте (#1389). */
export interface EdgeCurveMenuState {
  edgeId: string;
  curve: FlowEdgeCurve;
  x: number;
  y: number;
}

/**
 * Контекстное меню по ПКМ для выделенной связи на холсте маршрута или схемы проекта (#1389):
 * переключает режим отображения между «Прямые углы» (`orthogonal`) и «Плавная дуга» (`bezier`).
 */
export function EdgeCurveContextMenu({
  menu,
  onSelectCurve,
  onClose,
}: {
  menu: EdgeCurveMenuState | null;
  onSelectCurve: (edgeId: string, curve: FlowEdgeCurve) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointer = () => onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const a = ui.automation;
  const options: { curve: FlowEdgeCurve; label: string; icon: React.ReactNode }[] = [
    {
      curve: 'orthogonal',
      label: a.edgeCurveOrthogonal,
      icon: <CornerDownRight className="size-4" strokeWidth={1.75} />,
    },
    {
      curve: 'bezier',
      label: a.edgeCurveBezier,
      icon: <Spline className="size-4" strokeWidth={1.75} />,
    },
  ];

  return (
    <div
      role="menu"
      aria-label={a.edgeCurveMenuAria}
      style={{
        position: 'fixed',
        left: Math.min(menu.x, window.innerWidth - 220),
        top: Math.min(menu.y, window.innerHeight - 120),
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="z-[70] flex min-w-[196px] flex-col rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
    >
      {options.map((opt) => {
        const active = menu.curve === opt.curve;
        return (
          <button
            key={opt.curve}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            onClick={() => {
              onSelectCurve(menu.edgeId, opt.curve);
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground transition-colors outline-none hover:bg-accent"
          >
            <span className="shrink-0 text-muted-foreground">{opt.icon}</span>
            <span className="flex-1 whitespace-nowrap">{opt.label}</span>
            <span className="flex size-4 shrink-0 items-center justify-center">
              {active ? <Check className="size-4 text-primary" strokeWidth={2} /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
