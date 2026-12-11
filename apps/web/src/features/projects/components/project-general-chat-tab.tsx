import { MessageSquare } from 'lucide-react';
import { ui, type ProjectDetail } from '@nodus/contracts';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';

import { ConversationPane } from '../../../shared/chat/conversation-pane.js';
import { isProjectParticipant } from './project-chat.js';

/**
 * Вкладка «Чат» карточки проекта (`project_chat`, #456 Срез 1 под #685):
 * общий чат всех участников проекта. Не-участнику показывается спокойное
 * пояснение (как на вкладке «Канал» в `ProjectChat`).
 */
export function ProjectGeneralChatTab({
  project,
  conversationId,
}: {
  project: ProjectDetail;
  conversationId: string | null;
}) {
  if (!conversationId) {
    const participant = isProjectParticipant(project);
    return (
      <div className="flex h-full items-center justify-center bg-chat-zone p-6">
        <Empty>
          <MessageSquare className="mb-2 size-6 text-muted-foreground" strokeWidth={1.75} />
          <EmptyTitle>{participant ? ui.projects.noChat : ui.projects.chatMembersOnly}</EmptyTitle>
          {participant ? null : <EmptyDescription>{ui.projects.chatJoinHint}</EmptyDescription>}
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-chat-zone">
      <ConversationPane
        conversationId={conversationId}
        emptyLabel={ui.common.empty}
        composerPlaceholder={ui.chat.newMessage}
        showAuthor
      />
    </div>
  );
}
