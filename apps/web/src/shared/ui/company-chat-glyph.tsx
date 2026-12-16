import { MessagesSquare, Newspaper } from 'lucide-react';
import type { CompanySystemChatKey } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from './board/stage-tone.js';

/**
 * Фирменный значок общекорпоративных системных чатов (#1590, реф Битрикс24):
 * - «Новости компании» (`company_news`) — зелёный тон + газета;
 * - «Общий чат» (`company_general`) — голубой тон + пузыри диалога.
 * Используется в списке, поиске, шапке беседы, панели профиля и `RightRail`.
 */
export function CompanyChatGlyph({
  systemKey,
  className,
}: {
  systemKey: CompanySystemChatKey;
  className?: string;
}) {
  const isNews = systemKey === 'company_news';
  const Icon = isNews ? Newspaper : MessagesSquare;
  const tone = isNews ? stageTone.success.chip : stageTone.info.chip;

  return (
    <span
      aria-hidden
      data-slot="company-chat-glyph"
      data-system-chat={systemKey}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full border-[1.5px]',
        tone,
        className,
      )}
    >
      <Icon className="block size-[50%] shrink-0" strokeWidth={1.75} />
    </span>
  );
}
