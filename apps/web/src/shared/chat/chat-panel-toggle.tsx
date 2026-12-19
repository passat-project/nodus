import { useCallback, useState } from 'react';
import { Info } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Состояние раскрытия правой панели беседы (вынесено из `chat-side-panel.tsx` ради I5 ≤ 300 строк). */
export function useChatSidePanel() {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, toggle, close };
}

/**
 * Кнопка тоггла панели беседы и вложений — кружок `Info` (#1199: визуально
 * отделена от кнопки разделения вкладок `SquareSplitHorizontal`). При открытой
 * панели уезжает влево: панель занимает её место в баре (вердикт 15.09.2026).
 */
export function ChatPanelToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={ui.chat.panelTitle}
      title={ui.chat.panelTitle}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg p-2 transition-colors hover:bg-accent max-md:size-10',
        open ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Info className="size-4" strokeWidth={1.75} />
    </button>
  );
}
