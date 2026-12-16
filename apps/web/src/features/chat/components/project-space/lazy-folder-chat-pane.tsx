import { Folder } from 'lucide-react';
import { ui, type ProjectNodeChatRef } from '@nodus/contracts';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { ChatComposer } from '../../../../shared/chat/chat-composer.js';
import { useSendFirstNodeMessage } from '../../../../shared/chat/project-space-queries.js';

/**
 * Панель пустой папки: подсказка и композер для ленивого создания беседы `project_node` при 1-м сообщении (#456, #1395).
 * Вынесена из `project-folders-tab.tsx` по правилу I5 (≤ 300 строк).
 */
export function LazyFolderChatPane({
  projectId,
  node,
  showWallpaper = true,
}: {
  projectId: string;
  node: ProjectNodeChatRef;
  /** Отключается в `MessengerBody`, где обои уже лежат на общем правом контейнере (#1613). */
  showWallpaper?: boolean;
}) {
  const sendFirst = useSendFirstNodeMessage(projectId, node.id);

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-1 flex-col',
        showWallpaper && 'bg-chat-zone chat-wallpaper',
      )}
    >
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty>
          <Folder className="mb-2 size-6 text-muted-foreground" strokeWidth={1.75} />
          <EmptyTitle>{ui.chat.projectSpace.folderEmptyTitle}</EmptyTitle>
          <EmptyDescription>{ui.chat.projectSpace.folderEmptyHint}</EmptyDescription>
        </Empty>
      </div>
      <ChatComposer
        key={`lazy-node:${projectId}:${node.id}`}
        placeholder={ui.chat.projectSpace.folderMessagePlaceholder}
        focusId={`lazy-node:${node.id}`}
        projectId={projectId}
        attachmentsEnabled={false}
        stickersEnabled={false}
        pollEnabled={false}
        urgentEnabled={false}
        onSubmit={(payload) => {
          const text = payload.text.trim();
          if (!text) return;
          sendFirst.mutate(
            { text, textFormat: payload.textFormat },
            { onError: () => toast.error(ui.common.sendError) },
          );
        }}
      />
    </div>
  );
}
