import { CheckCheck, Paperclip, Smile } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Bubble, BubbleContent } from '@nodus/ui/components/bubble';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../shared/auth-store.js';
import { BubbleOutline } from '../../../shared/chat/bubble-outline.js';
import { useChatPrefs } from '../../../shared/chat/chat-prefs.js';
import type { ChatWallpaperId, PhotoBackdropId } from '../../../shared/chat/chat-wallpapers.js';
import { DayChip } from '../../../shared/chat/day-chip.js';
import { PersonAvatar, PersonAvatarById } from '../../../shared/ui/person-avatar.js';
import { SendHexIcon } from '../../../shared/ui/send-hex-icon.js';

/** Возвращает название активного фона чата для подписи над предпросмотром. */
function getWallpaperLabel(id: ChatWallpaperId): string {
  if (id === 'default') return ui.chat.wallpaperDefaultName;
  if (id === 'custom') return ui.chat.wallpaperCustomUpload;
  const portalThemes = ui.appearance.themes as Record<PhotoBackdropId, { name: string }>;
  if (id in portalThemes) return portalThemes[id as PhotoBackdropId].name;
  return ui.chat.wallpaperDefaultName;
}

/**
 * Лаконичный живой предпросмотр ленты чата на странице «Настройка»:
 * использует штатный класс `.chat-wallpaper`, реальный аватар текущего
 * сотрудника (`PersonAvatarById`) и настоящие пузыри с SVG-хвостиком
 * (`Bubble` + `BubbleOutline`), мгновенно отражая выбранный фон и выравнивание.
 */
export function ChatWallpaperPreview() {
  const align = useChatPrefs((s) => s.align);
  const wallpaperId = useChatPrefs((s) => s.wallpaperId);
  const me = useAuthStore((s) => s.user);
  const mineRight = align === 'both';

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          {getWallpaperLabel(wallpaperId)}
        </span>
      </div>

      <div className="chat-wallpaper flex flex-col gap-3 rounded-2xl border border-border/80 bg-chat-zone p-4">
        <DayChip label={ui.chat.wallpaperPreviewToday} />

        {/* Входящая серия коллеги: первый пузырь без хвостика, последний — с хвостиком к аватару */}
        <div className="flex items-end gap-2.5">
          <PersonAvatar
            name={ui.chat.wallpaperPreviewColleague}
            className="size-8 shrink-0"
            decorative
          />
          <div className="flex min-w-0 flex-1 flex-col items-start gap-[2px]">
            <Bubble variant="card" align="start" className="max-w-[92%]">
              <BubbleOutline side={null} variant="card" selectRing={false} />
              <BubbleContent className="relative z-1 border-0 px-2.5 py-2 text-body-xs leading-snug">
                <div className="mb-0.5 text-xs font-semibold text-info">
                  {ui.chat.wallpaperPreviewColleague}
                </div>
                <p>{ui.chat.wallpaperPreviewMsg1}</p>
                <div className="mt-0.5 flex justify-end font-mono text-[10px] text-muted-foreground tabular-nums">
                  10:14
                </div>
              </BubbleContent>
            </Bubble>

            <Bubble variant="card" align="start" className="max-w-[92%]">
              <BubbleOutline side="left" variant="card" selectRing={false} />
              <BubbleContent className="relative z-1 rounded-bl-none border-0 px-2.5 py-2 text-body-xs leading-snug">
                <p>{ui.chat.wallpaperPreviewMsg2}</p>
                <div className="mt-0.5 flex justify-end font-mono text-[10px] text-muted-foreground tabular-nums">
                  10:15
                </div>
              </BubbleContent>
            </Bubble>
          </div>
        </div>

        {/* Служебная строка журнала */}
        <div
          data-journal-row=""
          className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1 text-[11px] text-muted-foreground"
        >
          <span className="min-w-0 leading-snug">{ui.chat.wallpaperPreviewJournal}</span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums">10:17</span>
        </div>

        {/* Своё исходящее сообщение с настоящим аватаром сотрудника и хвостиком по стороне */}
        <div className={cn('flex items-end gap-2.5', mineRight && 'flex-row-reverse')}>
          <PersonAvatarById
            userId={me?.id}
            name={me?.displayName ?? ''}
            className="size-8 shrink-0"
            decorative
          />
          <div
            className={cn('flex min-w-0 flex-1 flex-col', mineRight ? 'items-end' : 'items-start')}
          >
            <Bubble variant="default" align={mineRight ? 'end' : 'start'} className="max-w-[92%]">
              <BubbleOutline
                side={mineRight ? 'right' : 'left'}
                variant="default"
                selectRing={false}
              />
              <BubbleContent
                className={cn(
                  'relative z-1 border-0 px-2.5 py-2 text-body-xs leading-snug',
                  mineRight ? 'rounded-br-none' : 'rounded-bl-none',
                )}
              >
                <p>{ui.chat.wallpaperPreviewMine}</p>
                <div className="mt-0.5 flex items-center justify-end gap-1 font-mono text-[10px] text-bubble-out-accent tabular-nums">
                  <span>10:18</span>
                  <CheckCheck className="size-[12px] shrink-0" strokeWidth={2} />
                </div>
              </BubbleContent>
            </Bubble>
          </div>
        </div>

        {/* Островок композера поверх выбранного фона */}
        <div className="mt-0.5 flex h-[36px] items-center gap-2 rounded-xl bg-card px-2.5 shadow-sm">
          <Paperclip className="size-[14px] shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="flex-1 text-xs text-muted-foreground select-none">
            {ui.chat.wallpaperPreviewComposer}
          </span>
          <Smile className="size-[14px] shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <SendHexIcon className="size-[14px] shrink-0 text-info" />
        </div>
      </div>
    </div>
  );
}
