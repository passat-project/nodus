import type { ReactNode } from 'react';
import { BriefcaseBusiness, MessagesSquare } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { useModuleEnabled } from '../../../shared/api/module-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useConversationSearch } from '../../../shared/chat/chat-queries.js';
import { conversationTitle } from '../../../shared/chat/conversations.js';
import { useCounterpartyOptions } from '../../../shared/counterparties/queries.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { useRecentSearches } from '../model/use-recent-searches.js';
import { useSearchStore } from '../model/search-store.js';

/** Беседа (в отличие от сообщения) и контрагент не являются источниками индексатора. */
export function MobileSearchLinks({
  query,
  empty,
  preserveLayer,
}: {
  query: string;
  empty: ReactNode;
  preserveLayer?: boolean;
}) {
  const userId = useAuthStore((s) => s.user?.id);
  const chat = useModuleEnabled('chat', 'chat') && !!userId;
  const crm = useModuleEnabled('crm', 'crm') && !!userId;
  const conversations = useConversationSearch(chat ? query : '');
  const companies = useCounterpartyOptions(query, crm);
  const recent = useRecentSearches(userId);
  const close = useSearchStore((s) => s.close);
  const links = [
    ...(chat && !conversations.isPlaceholderData ? (conversations.data?.items ?? []) : [])
      .slice(0, 3)
      .map((c) => ({
        kind: 'messenger' as const,
        id: c.id,
        label: conversationTitle(c, userId),
        type: ui.mobile.nav.chat,
        Icon: MessagesSquare,
      })),
    ...(crm && !companies.isPlaceholderData ? (companies.data ?? []) : []).slice(0, 3).map((c) => ({
      kind: 'counterparty' as const,
      id: c.id,
      label: c.shortName,
      type: ui.mobile.menu.crm,
      Icon: BriefcaseBusiness,
    })),
  ];
  if (!links.length)
    return (chat && conversations.isFetching) || (crm && companies.isFetching) ? null : empty;
  return (
    <section aria-label={ui.mobile.search.goTo} className="shrink-0 pb-2">
      <h3 className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">
        {ui.mobile.search.goTo}
      </h3>
      {links.map(({ kind, id, label, type, Icon }) => (
        <button
          type="button"
          key={`${kind}:${id}`}
          className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left active:bg-accent"
          onClick={() => {
            recent.push(query);
            if (!preserveLayer) close();
            openCardViaBridge({ kind, id });
          }}
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0">
            <span className="block text-xs text-muted-foreground">{type}</span>
            <span className="block break-words text-sm font-medium">{label}</span>
          </span>
        </button>
      ))}
    </section>
  );
}
