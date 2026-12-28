import { MessagesSquare, Search, UserPlus } from 'lucide-react';
import { ui, type ConversationListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ChatPanelToggle } from '../../../shared/chat/chat-side-panel.js';
import { OpenCardButton } from './open-card-button.js';

export function conversationLinkedCard(c: ConversationListItem) {
  if (c.type === 'task' && c.task)
    return { label: ui.chat.openTask, ref: { kind: 'task' as const, id: c.task.id } };
  if (
    (c.type === 'project_channel' || c.type === 'project_chat' || c.type === 'project_node') &&
    c.project
  )
    return { label: ui.chat.openProject, ref: { kind: 'project' as const, id: c.project.id } };
  if (c.type === 'letter' && c.letter)
    return { label: ui.chat.openLetter, ref: { kind: 'letter' as const, id: c.letter.id } };
  return null;
}

/**
 * Правая группа действий в шапке беседы: «Открыть карточку», «Добавить участников»
 * (на десктопе), «Обсуждения» (для каналов, #1955), «Поиск по сообщениям» и
 * тоггл панели «О беседе». Вынесена из `conversation-bar.tsx` для соблюдения I5 (≤ 300 строк).
 */
export function ConversationBarActions({
  isMobile,
  linkedCardLabel,
  onOpenLinkedCard,
  showAddMembers,
  onAddMembers,
  showThreads = false,
  threadsActive = false,
  onOpenThreads,
  onOpenSearch,
  panelOpen,
  onPanelToggle,
}: {
  isMobile: boolean;
  linkedCardLabel?: string;
  onOpenLinkedCard?: () => void;
  showAddMembers: boolean;
  onAddMembers: () => void;
  /** Кнопка панели «Обсуждения» (список тредов канала по свежести, #1955). */
  showThreads?: boolean;
  threadsActive?: boolean;
  onOpenThreads?: () => void;
  onOpenSearch: () => void;
  panelOpen: boolean;
  onPanelToggle: () => void;
}) {
  return (
    <div className={cn('ml-auto flex shrink-0 items-center', isMobile ? 'gap-0.5' : 'gap-2')}>
      {linkedCardLabel && onOpenLinkedCard ? (
        <OpenCardButton label={linkedCardLabel} compact={isMobile} onClick={onOpenLinkedCard} />
      ) : null}
      {!isMobile && showAddMembers ? (
        <button
          type="button"
          onClick={onAddMembers}
          aria-label={ui.chat.membersAddMore}
          title={ui.chat.membersAddMore}
          className="shrink-0 rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <UserPlus className="size-4" strokeWidth={1.75} />
        </button>
      ) : null}
      {showThreads && onOpenThreads ? (
        <button
          type="button"
          onClick={onOpenThreads}
          aria-label={ui.chat.threadsPanelTitle}
          aria-pressed={threadsActive}
          title={ui.chat.threadsPanelTitle}
          className={cn(
            'shrink-0 rounded-lg transition-colors hover:bg-accent hover:text-foreground',
            threadsActive ? 'bg-accent text-foreground' : 'text-muted-foreground',
            isMobile ? 'flex size-10 items-center justify-center' : 'p-2',
          )}
        >
          <MessagesSquare className="size-4" strokeWidth={1.75} />
        </button>
      ) : null}
      {!isMobile && (
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label={ui.chat.searchMessages}
          title={ui.chat.searchMessages}
          className={cn(
            'shrink-0 rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
            isMobile ? 'flex size-10 items-center justify-center' : 'p-2',
          )}
        >
          <Search className="size-4" strokeWidth={1.75} />
        </button>
      )}
      <ChatPanelToggle open={panelOpen} onToggle={onPanelToggle} />
    </div>
  );
}
