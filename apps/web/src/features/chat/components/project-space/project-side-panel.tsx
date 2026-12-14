import {
  ArrowLeft,
  Bell,
  BellOff,
  CornerUpLeft,
  FileText,
  Image as ImageIcon,
  Link2,
  Music,
  Users,
  Video,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ui,
  type ConversationListItem,
  type ProjectMessengerItem,
  type VaultItemType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useEntityBacklinksCount } from '../../../../shared/chat/backlinks-api.js';
import { BacklinksWindow } from '../../../../shared/chat/backlinks-window.js';
import { ChatSearchPanel } from '../../../../shared/chat/chat-search-panel.js';
import { ConversationMembersPanel } from '../../../../shared/chat/conversation-members.js';
import { usePatchMessengerProject } from '../../../../shared/chat/project-space-queries.js';
import { useProjectVaultCounts } from '../../../../shared/chat/vault-api.js';
import { VaultWindow } from '../../../../shared/chat/vault-window.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { usePanelExpanded } from '../../../../shared/lib/panel-expanded.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../../shared/ui/panel/drawer-motion.js';
import { ProjectIdentityIcon } from '../../../../shared/ui/project-identity-icon.js';
import { useFrameReady } from '../../../../shared/ui/use-frame-ready.js';
import { MuteProjectDialog } from './mute-project-dialog.js';

export type ProjectSidePanelView = 'files' | 'members' | 'search';

/** Категории агрегированной витрины вложений проекта (#1510). */
const VAULT_CATEGORIES = [
  ['image', ui.chat.vaultImages, ImageIcon],
  ['video', ui.chat.vaultVideos, Video],
  ['audio', ui.chat.vaultAudios, Music],
  ['document', ui.chat.vaultFiles, FileText],
  ['link', ui.chat.vaultLinks, Link2],
] as const;

/**
 * Единая правая панель «О проекте» и «Поиск в проекте» для `ProjectSpace` (#1510, #1419):
 * не меняет лицо и иконку при переключении вкладок проекта; показывает `ProjectIdentityIcon`,
 * общий звук проекта (с подтверждением), участников, витрину вложений по всем веткам,
 * «Обратные ссылки» и поиск сообщений по всему проекту.
 */
export function ProjectSidePanel({
  project,
  membersConversation,
  membersCount,
  muted,
  open,
  view,
  onViewChange,
  onClose,
  onJumpConversation,
}: {
  project: ProjectMessengerItem;
  membersConversation: ConversationListItem | null;
  membersCount: number;
  muted: boolean;
  open: boolean;
  view: ProjectSidePanelView;
  onViewChange: (view: ProjectSidePanelView) => void;
  onClose: () => void;
  onJumpConversation: (
    conversationId: string,
    messageId: string,
    threadRootId: string | null,
  ) => void;
}) {
  const isMobile = useIsMobile();
  const panelExpanded = usePanelExpanded();
  const ready = useFrameReady();
  const patchProject = usePatchMessengerProject();
  const [vaultType, setVaultType] = useState<VaultItemType | null>(null);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [muteConfirmOpen, setMuteConfirmOpen] = useState(false);

  const columnOpen = open;
  const shown = columnOpen && (ready || !panelExpanded);

  const counts = useProjectVaultCounts(project.id, columnOpen);
  const backlinkTarget = { kind: 'project' as const, id: project.id };
  const backlinksCount = useEntityBacklinksCount(backlinkTarget, columnOpen).data?.count ?? 0;

  useEffect(() => {
    setVaultType(null);
    setBacklinksOpen(false);
  }, [project.id, open, view]);

  function handleSoundClick() {
    if (muted) patchProject.mutate({ projectId: project.id, body: { muted: false } });
    else setMuteConfirmOpen(true);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/projects/${project.id}`);
      toast(ui.common.linkCopied);
    } catch {
      /* буфер обмена недоступен */
    }
  }

  return (
    <>
      <div
        aria-hidden={!columnOpen}
        inert={!columnOpen}
        className={cn(
          isMobile
            ? cn(
                'absolute inset-0 z-30 h-full w-full overflow-hidden bg-card transition-opacity duration-200',
                columnOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
              )
            : cn(
                'h-full shrink-0 overflow-hidden',
                panelExpanded && DRAWER_WIDTH_TRANSITION,
                shown ? 'w-[18.75rem]' : 'w-0',
              ),
        )}
      >
        <aside
          data-no-swipe=""
          className={cn(
            'relative flex h-full flex-col bg-card',
            isMobile ? 'w-full' : 'w-[18.75rem] border-l border-border',
          )}
        >
          {view !== 'search' ? (
            <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
              {view === 'members' ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 hover:bg-accent"
                  onClick={() => onViewChange('files')}
                  aria-label={ui.chat.membersBack}
                  title={ui.chat.membersBack}
                >
                  <ArrowLeft />
                </Button>
              ) : null}
              <NodeLabel
                label={view === 'members' ? ui.chat.membersPanelTitle : ui.chat.aboutProject}
              />
              {view !== 'members' ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="ml-auto shrink-0 hover:bg-accent"
                  onClick={onClose}
                  aria-label={ui.common.close}
                >
                  <X />
                </Button>
              ) : null}
            </div>
          ) : null}

          {view === 'members' && membersConversation ? (
            <ConversationMembersPanel conversation={membersConversation} onAddMembers={() => {}} />
          ) : (
            <>
              <div
                className={cn(
                  'flex min-h-0 flex-1 flex-col overflow-y-auto p-4',
                  view === 'search' && 'hidden',
                )}
              >
                <div className="flex shrink-0 flex-col items-center gap-1.5 px-4 pb-4">
                  <ProjectIdentityIcon
                    color={project.color}
                    icon={project.icon}
                    className="size-16 rounded-2xl"
                    iconClassName="size-8"
                  />
                  <div className="mt-1 w-full text-center">
                    <div className="truncate text-sm font-semibold" title={project.name}>
                      {project.name}
                    </div>
                    {project.code ? (
                      <div className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                        {project.code}
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-2 flex items-center justify-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={patchProject.isPending}
                      onClick={handleSoundClick}
                    >
                      {muted ? <BellOff data-testid="muted" /> : <Bell />}
                      {ui.chat.profileSound}
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => void copyLink()}>
                      <Link2 />
                      {ui.common.copyLink}
                    </Button>
                  </div>
                </div>

                <nav className="flex flex-col gap-0.5" aria-label={ui.chat.aboutProject}>
                  {membersConversation ? (
                    <button
                      type="button"
                      onClick={() => onViewChange('members')}
                      className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
                    >
                      <Users className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                      <span className="flex-1 truncate text-sm">{ui.chat.membersPanelTitle}</span>
                      <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
                        {membersCount || membersConversation.membersCount}
                      </span>
                    </button>
                  ) : null}

                  {VAULT_CATEGORIES.map(([type, label, Icon]) => {
                    const count = counts.data?.[type] ?? 0;
                    if (count === 0) return null;
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setVaultType(type)}
                        title={ui.chat.vaultOpenCategory}
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
                      >
                        <Icon
                          className="size-4 shrink-0 text-muted-foreground"
                          strokeWidth={1.75}
                        />
                        <span className="flex-1 truncate text-sm">{label}</span>
                        <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
                          {count}
                        </span>
                      </button>
                    );
                  })}

                  {backlinksCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setBacklinksOpen(true)}
                      className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
                    >
                      <CornerUpLeft
                        className="size-4 shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                      />
                      <span className="flex-1 truncate text-sm">
                        {ui.chat.entityMentions.backlinksTitle}
                      </span>
                      <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
                        {backlinksCount}
                      </span>
                    </button>
                  ) : null}
                </nav>
              </div>

              <ChatSearchPanel
                conversationId=""
                projectId={project.id}
                isFavorites={false}
                active={columnOpen && view === 'search'}
                overFiles={false}
                onBack={onClose}
                onClose={onClose}
                onJumpConversation={onJumpConversation}
                className={view !== 'search' ? 'hidden' : undefined}
              />

              <VaultWindow
                conversationId=""
                projectId={project.id}
                type={vaultType}
                onClose={() => setVaultType(null)}
                onJumpConversation={
                  onJumpConversation
                    ? (c, m, t) => (onJumpConversation(c, m, t), setVaultType(null))
                    : undefined
                }
              />

              <BacklinksWindow
                target={backlinkTarget}
                open={backlinksOpen}
                onClose={() => setBacklinksOpen(false)}
              />
            </>
          )}
        </aside>
      </div>

      <MuteProjectDialog
        projectName={project.name}
        open={muteConfirmOpen}
        pending={patchProject.isPending}
        onCancel={() => setMuteConfirmOpen(false)}
        onConfirm={() => {
          patchProject.mutate(
            { projectId: project.id, body: { muted: true } },
            { onSettled: () => setMuteConfirmOpen(false) },
          );
        }}
      />
    </>
  );
}
