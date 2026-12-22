import { Folder, ListTodo, Mail, Megaphone, MessageSquare, Users } from 'lucide-react';
import type { ConversationListItem, ConversationType } from '@nodus/contracts';

import { CompanyChatGlyph } from '../ui/company-chat-glyph.js';
import { NotesGlyph } from '../ui/notes-glyph.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { ProcessTypeIdentityIcon } from '../ui/process-type-identity-icon.js';
import { UserPresenceDot, type PresenceDotRing } from '../socket/presence-dot.js';
import { cn } from '@nodus/ui/lib/utils';

import {
  conversationAvatarUrl,
  conversationTitle,
  directPeer,
  isNotesConversation,
} from './conversations.js';

/** Маркер типа беседы на аватаре (список единый, без секций — тип читается
 *  глифом): канал — мегафон, группа — участники, чат задачи — список;
 *  личные — без маркера (аватар собеседника сам по себе). */
export const conversationTypeIcon: Partial<Record<ConversationType, typeof Megaphone>> = {
  project_channel: Megaphone,
  project_chat: MessageSquare,
  project_node: Folder,
  group: Users,
  task: ListTodo,
  letter: Mail,
};

/**
 * Аватар беседы с глифом типа — единый для списка бесед, экспресс-полосы
 * и диалога пересылки (#87: shared-слой, дубли из фич убраны). Фото: загруженный
 * аватар беседы, у личного чата — фото собеседника из `membersPreview` (#726):
 * иначе личка навсегда оставалась на инициалах при установленном фото.
 */
export function ConversationAvatar({
  conversation,
  meId,
  className,
  presenceRing,
}: {
  conversation: ConversationListItem;
  meId?: string | null;
  className?: string;
  /** Задаёт фон кольца и включает компактную точку присутствия (8 px) для личных бесед (#1225). */
  presenceRing?: PresenceDotRing;
}) {
  const TypeIcon = conversationTypeIcon[conversation.type];
  const notes = isNotesConversation(conversation, meId);
  const systemKey = conversation.systemKey ?? null;
  const isSystemChatTile = systemKey !== null && !conversation.avatarUrl;
  const processType =
    conversation.type === 'task'
      ? conversation.task?.type
      : conversation.type === 'letter'
        ? conversation.letter?.type
        : undefined;
  const isEntityTile =
    (conversation.type === 'task' || conversation.type === 'letter') && !conversation.avatarUrl;
  const peer =
    presenceRing && conversation.type === 'direct' && !notes
      ? directPeer(conversation, meId)
      : null;
  return (
    <span className={cn('relative inline-flex shrink-0 items-center justify-center', className)}>
      {notes ? (
        <NotesGlyph className="size-full" />
      ) : isSystemChatTile ? (
        <CompanyChatGlyph systemKey={systemKey} className="size-full" />
      ) : isEntityTile ? (
        <ProcessTypeIdentityIcon
          color={processType?.color}
          icon={processType?.icon}
          fallback={conversation.type === 'letter' ? 'letter' : 'task'}
          className="size-full"
        />
      ) : (
        <PersonAvatar
          name={conversationTitle(conversation, meId)}
          avatarUrl={conversationAvatarUrl(conversation, meId)}
          className="size-full"
        />
      )}
      {TypeIcon && !isEntityTile && !isSystemChatTile ? (
        <span
          aria-hidden
          className="absolute -right-0.5 -bottom-0.5 rounded-full bg-muted p-0.5 text-muted-foreground"
        >
          <TypeIcon className="size-3" strokeWidth={1.75} />
        </span>
      ) : null}
      {peer && peer.status !== 'deactivated' ? (
        <UserPresenceDot userId={peer.id} size="md" ring={presenceRing} />
      ) : null}
    </span>
  );
}
