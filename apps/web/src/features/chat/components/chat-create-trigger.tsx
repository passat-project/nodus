import { useState } from 'react';
import { Megaphone, SquarePen, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import type { CreateConversationKind } from './chat-create-dialog.js';

/**
 * Кнопка создания нового чата/канала в списке бесед (#96, #1283):
 * на десктопе — компактный `DropdownMenu`, на телефоне (`< 768px`) —
 * полноширинный Bottom Sheet снизу экрана с крупными пунктами (≥ 48px).
 */
export function ChatCreateTrigger({
  onSelectKind,
}: {
  onSelectKind: (kind: CreateConversationKind) => void;
}) {
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);

  const pick = (kind: CreateConversationKind) => {
    setSheetOpen(false);
    onSelectKind(kind);
  };

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={isMobile ? () => setSheetOpen(true) : undefined}
      className="ml-1.5 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
      aria-label={ui.chat.createChat}
      aria-expanded={isMobile ? sheetOpen : undefined}
      title={ui.chat.createChat}
    >
      <SquarePen className="size-4" strokeWidth={1.75} />
    </Button>
  );

  if (isMobile) {
    return (
      <>
        {button}
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.mobile.chat.newChatTitle}
        >
          <div className="flex flex-col gap-1 p-3">
            <button
              type="button"
              onClick={() => pick('group')}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
            >
              <Users className="size-5 shrink-0 text-primary" strokeWidth={1.75} />
              <span>{ui.chat.createGroupChat}</span>
            </button>
            <button
              type="button"
              onClick={() => pick('project_channel')}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
            >
              <Megaphone className="size-5 shrink-0 text-primary" strokeWidth={1.75} />
              <span>{ui.chat.createChannel}</span>
            </button>
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuItem onClick={() => pick('group')}>
          <Users className="size-4" strokeWidth={1.75} />
          {ui.chat.createGroupChat}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => pick('project_channel')}>
          <Megaphone className="size-4" strokeWidth={1.75} />
          {ui.chat.createChannel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
