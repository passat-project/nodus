import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

const TOOLBAR_PREF_KEY = 'nodus-chat-toolbar-v1';

/** Состояние раскрытой панели форматирования `Aa` в композере чата (сохраняется на пользователя). */
export function useChatToolbarOpen(): [boolean, () => void] {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(TOOLBAR_PREF_KEY) === '1';
    } catch {
      return false;
    }
  });

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(TOOLBAR_PREF_KEY, next ? '1' : '0');
      } catch {
        // Игнорируем отказ localStorage в приватном режиме.
      }
      return next;
    });
  };

  return [open, toggle];
}

/** Кнопка `Aa` в островке композера чата (#720): раскрывает/скрывает компактную полосу форматирования. */
export function ComposerFormatToggleButton({
  open,
  onToggle,
  align,
}: {
  open: boolean;
  onToggle: () => void;
  align: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={ui.richText.toggleFormatting}
      aria-pressed={open}
      title={ui.richText.toggleFormatting}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
      className={cn(
        'shrink-0 text-muted-foreground/80 hover:text-foreground',
        open && 'bg-accent text-foreground',
        align,
      )}
    >
      {/* Компактный глиф Aa (модель Slack / Apple Notes): визуально тише и меньше кнопки смайлов (#720). */}
      <span className="text-[12px] leading-none font-medium tracking-tight">Aa</span>
    </Button>
  );
}
