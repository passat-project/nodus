import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Plus, X } from 'lucide-react';

import { AssistantGlyph } from './assistant-feed.js';
import { AssistantMemoryPicker } from './assistant-memory-picker.js';
import { AssistantSessionPicker } from './assistant-session-picker.js';

const strings = ui.assistant;

interface AssistantBodyHeaderProps {
  /** Заголовок активной сессии или `undefined` для нового диалога. */
  activeTitle?: string;
  /** Сброс и создание нового диалога. */
  onNewChat: () => void;
  /** Закрытие панели ассистента. */
  onClose: () => void;
}

/**
 * Шапка окна ассистента калибра топбара (`h-14 - 1px`), вынесена из `assistant-body.tsx` по I5.
 */
export function AssistantBodyHeader({ activeTitle, onNewChat, onClose }: AssistantBodyHeaderProps) {
  return (
    <header className="flex h-[calc(3.5rem-1px)] shrink-0 items-center gap-1 border-b border-border px-2.5 md:gap-2 md:px-3">
      <AssistantGlyph className="size-7 shrink-0" />
      <div className="flex min-w-0 flex-1 items-baseline gap-2 max-md:flex-col max-md:items-start max-md:gap-0">
        <span className="max-w-full truncate text-sm font-semibold text-foreground md:shrink-0">
          {strings.title}
        </span>
        <span className="min-w-0 max-w-full truncate text-label text-muted-foreground">
          {activeTitle ?? strings.newChat}
        </span>
      </div>
      <AssistantMemoryPicker />
      <AssistantSessionPicker onNewChat={onNewChat} />
      <Button
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground hover:bg-accent hover:text-foreground"
        onClick={onNewChat}
        aria-label={strings.newChat}
        title={strings.newChat}
      >
        <Plus className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground hover:bg-accent hover:text-foreground"
        onClick={onClose}
        aria-label={strings.close}
        title={strings.close}
      >
        <X className="size-4" />
      </Button>
    </header>
  );
}
