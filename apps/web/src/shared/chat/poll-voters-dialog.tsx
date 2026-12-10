import type { PollOptionView, PollVoter } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { usePollVoters } from './poll-mutations.js';
import {
  PollAllVotersList,
  PollByOptionList,
  PollNonVotersList,
  PollResultsNotice,
} from './poll-voters-lists.js';

type ResultsTab = 'options' | 'voters' | 'nonvoters';

/**
 * Окно «Результаты опроса» (#1359): фиксированная высота (`Δh = 0px` между
 * вкладками), три вкладки («По вариантам» / «Все голоса» / «Не голосовали»)
 * и кнопка «Скачать Excel» в футере для автора и админа. Запрос голосующих
 * ленивый — уходит только при открытии окна.
 */
export function PollVotersDialog({
  conversationId,
  messageId,
  question,
  options,
  totalVoters,
  membersCount,
  anonymous = false,
  resultsVisible = true,
  canExport = false,
  exportPending = false,
  onExport,
  open,
  onOpenChange,
}: {
  conversationId: string;
  messageId: string;
  question: string;
  options: PollOptionView[];
  totalVoters: number;
  membersCount: number;
  anonymous?: boolean;
  resultsVisible?: boolean;
  canExport?: boolean;
  exportPending?: boolean;
  onExport?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<ResultsTab>('options');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const voters = usePollVoters(conversationId, messageId, open && !anonymous && resultsVisible);
  const optionById = useMemo(
    () => new Map(options.map((option) => [option.id, option])),
    [options],
  );
  const votersByOption = useMemo(() => {
    const map = new Map<string, PollVoter[]>();
    for (const item of voters.data?.items ?? []) {
      for (const optionId of item.optionIds) {
        const list = map.get(optionId) ?? [];
        list.push(item);
        map.set(optionId, list);
      }
    }
    return map;
  }, [voters.data]);

  const items = voters.data?.items ?? [];
  const nonVoters = voters.data?.nonVoters ?? [];
  const canShowTabs = !anonymous && resultsVisible;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setTab('options');
          setExpanded({});
        }
      }}
    >
      <DialogContent className="flex h-[min(32rem,78vh)] flex-col gap-3 sm:max-w-lg">
        <DialogHeader className="shrink-0">
          <div className="flex items-start justify-between gap-3 pr-6">
            <div className="min-w-0">
              <DialogTitle>{ui.chat.poll.votersTitle}</DialogTitle>
              <DialogDescription className="mt-0.5 line-clamp-2">{question}</DialogDescription>
            </div>
            <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 font-mono text-xs tabular-nums text-muted-foreground">
              {ui.chat.poll.resultsProgress(totalVoters, membersCount)}
            </span>
          </div>
        </DialogHeader>

        {canShowTabs ? (
          <div
            role="tablist"
            className="grid shrink-0 grid-cols-3 gap-1 rounded-xl bg-muted/60 p-1 text-xs"
          >
            <TabButton active={tab === 'options'} onClick={() => setTab('options')}>
              {ui.chat.poll.resultsTabByOption}
            </TabButton>
            <TabButton active={tab === 'voters'} onClick={() => setTab('voters')}>
              {ui.chat.poll.resultsTabAllVoters(voters.data ? items.length : totalVoters)}
            </TabButton>
            <TabButton active={tab === 'nonvoters'} onClick={() => setTab('nonvoters')}>
              {ui.chat.poll.resultsTabNonVoters(
                voters.data ? nonVoters.length : Math.max(0, membersCount - totalVoters),
              )}
            </TabButton>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pr-1">
          {anonymous ? (
            <PollResultsNotice text={ui.chat.poll.votersAnonymous} />
          ) : !resultsVisible ? (
            <PollResultsNotice text={ui.chat.poll.votersHidden} />
          ) : voters.isLoading ? (
            <PollResultsNotice text={ui.common.loading} />
          ) : voters.isError ? (
            <PollResultsNotice text={ui.chat.poll.votersError} />
          ) : tab === 'options' ? (
            <PollByOptionList
              options={options}
              totalVoters={voters.data ? items.length : totalVoters}
              votersByOption={votersByOption}
              expanded={expanded}
              onExpand={(id) => setExpanded((prev) => ({ ...prev, [id]: true }))}
            />
          ) : tab === 'voters' ? (
            <PollAllVotersList items={items} optionById={optionById} />
          ) : (
            <PollNonVotersList users={nonVoters} />
          )}
        </div>

        {canExport && onExport ? (
          <DialogFooter className="shrink-0 sm:justify-between">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exportPending}
              onClick={onExport}
            >
              <Download className="size-4" strokeWidth={1.75} />
              {exportPending ? ui.chat.poll.exportProgress : ui.chat.poll.export}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {ui.common.close}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'h-7 rounded-lg px-2 font-medium transition-colors',
        active
          ? 'bg-segmented-active text-segmented-active-foreground'
          : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
