import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ENTITY_MENTION_KINDS, ui, type EntityMentionKind } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';
import { FolderKanban, Search } from 'lucide-react';

import { insertEntityLinkIntoComposer } from './composer-insert-registry.js';
import { useEntityLinkPickerDialog, type EntityLinkPickerRequest } from './dialog-stores.js';
import { EntityMentionHitIcon, entityMentionSubline } from './entity-mention-autocomplete.js';
import {
  entityMentionChipLabel,
  useEntityMentionSearch,
  warmEntityPreview,
  type EntityMentionHit,
} from './entity-mentions-api.js';

type PickerTab = 'all' | EntityMentionKind;

const TABS: readonly { id: PickerTab; label: string }[] = [
  { id: 'all', label: ui.chat.entityMentions.tabAll },
  { id: 'task', label: ui.chat.entityMentions.groups.task },
  { id: 'letter', label: ui.chat.entityMentions.groups.letter },
  { id: 'project', label: ui.chat.entityMentions.groups.project },
  { id: 'project_node', label: ui.chat.entityMentions.groups.project_node },
];

/**
 * Большое окно выбора объекта портала из меню «Скрепка → Ссылка» (В2 #1395):
 * центрированный `<Dialog>` со статичной геометрией (`Δh=0, Δw=0` при смене вкладок
 * и фильтрации), поиском по названию/номеру/шифру, вкладками типов и тогглом
 * «Текущий проект». Выбор вставляет живой чип `NodusEntityLink` в сохранённую
 * позицию курсора композера.
 */
export function EntityLinkPickerDialogHost() {
  const request = useEntityLinkPickerDialog((s) => s.request);
  const close = useEntityLinkPickerDialog((s) => s.close);

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {request ? <EntityLinkPickerBody request={request} onClose={close} /> : null}
    </Dialog>
  );
}

function EntityLinkPickerBody({
  request,
  onClose,
}: {
  request: EntityLinkPickerRequest;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<PickerTab>('all');
  const [onlyCurrentProject, setOnlyCurrentProject] = useState(Boolean(request.projectId));

  useEffect(() => {
    setQuery('');
    setTab('all');
    setOnlyCurrentProject(Boolean(request.projectId));
  }, [request.focusId, request.projectId]);

  const types = useMemo<readonly EntityMentionKind[]>(
    () => (tab === 'all' ? ENTITY_MENTION_KINDS : [tab]),
    [tab],
  );

  const { groups, isLoading, isError } = useEntityMentionSearch({
    query,
    types,
    projectId: request.projectId,
    filterByProject: Boolean(request.projectId) && onlyCurrentProject,
    enabled: true,
  });

  function handlePick(hit: EntityMentionHit) {
    const label = entityMentionChipLabel(hit);
    warmEntityPreview(queryClient, hit.type, hit.id, label);
    onClose();
    // Даём Radix закрыть оверлей и затем вставляем живой чип прямо в сохранённую позицию курсора.
    requestAnimationFrame(() => {
      insertEntityLinkIntoComposer(request.focusId, {
        kind: hit.type,
        id: hit.id,
        label,
      });
    });
  }

  return (
    <DialogContent className="flex h-[min(36rem,85dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl md:h-[min(36rem,80vh)]">
      {/* Шапка окна на одной линии с крестиком закрытия. */}
      <div className="flex h-12 shrink-0 items-center border-b border-border px-4 pr-11">
        <DialogTitle className="truncate text-sm font-semibold text-foreground">
          {ui.chat.entityMentions.pickerTitle}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {ui.chat.entityMentions.autocompleteHint}
        </DialogDescription>
      </div>

      {/* Панель поиска, вкладок и тоггла «Текущий проект». */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-border bg-card px-4 py-3">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden
          />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={ui.chat.entityMentions.pickerSearchPlaceholder}
            aria-label={ui.chat.entityMentions.pickerSearchPlaceholder}
            className="h-8 pl-8 text-sm"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1" role="tablist">
            {TABS.map((item) => {
              const active = tab === item.id;
              return (
                <Button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  variant="ghost"
                  size="sm"
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'h-7 rounded-md px-2.5 text-xs font-medium',
                    active
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {item.label}
                </Button>
              );
            })}
          </div>

          {request.projectId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={onlyCurrentProject}
              onClick={() => setOnlyCurrentProject((v) => !v)}
              className={cn(
                'h-7 gap-1.5 rounded-md border px-2.5 text-xs font-medium',
                onlyCurrentProject
                  ? 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15'
                  : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              <FolderKanban className="size-3.5" strokeWidth={1.75} aria-hidden />
              {ui.chat.entityMentions.pickerCurrentProject}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Скролл-список объектов со статичной высотой родителя. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {isError ? (
          <div className="flex h-full items-center justify-center">
            <Empty>
              <EmptyTitle>{ui.chat.entityMentions.autocompleteError}</EmptyTitle>
            </Empty>
          </div>
        ) : groups.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            {isLoading ? (
              <div className="flex w-full max-w-md flex-col gap-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-11 animate-pulse rounded-lg bg-muted/50" />
                ))}
              </div>
            ) : (
              <Empty>
                <EmptyTitle>{ui.chat.entityMentions.autocompleteEmpty}</EmptyTitle>
                <EmptyDescription>{ui.chat.entityMentions.autocompleteEmptyHint}</EmptyDescription>
              </Empty>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <div key={group.kind} className="flex flex-col gap-0.5">
                {tab === 'all' ? (
                  <div className="px-2 pb-1">
                    <NodeLabel label={ui.chat.entityMentions.groups[group.kind]} />
                  </div>
                ) : null}
                {group.items.map((hit) => {
                  const { parts, matchedAttr } = entityMentionSubline(hit);
                  return (
                    <button
                      key={`${hit.type}:${hit.id}`}
                      type="button"
                      onClick={() => handlePick(hit)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/70">
                        <EntityMentionHitIcon hit={hit} className="size-4 shrink-0" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className="block truncate text-sm font-medium text-foreground"
                          title={hit.title}
                        >
                          {hit.title}
                        </span>
                        {parts.length > 0 || matchedAttr ? (
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            {parts.length > 0 ? (
                              <span className="truncate">{parts.join(' · ')}</span>
                            ) : null}
                            {matchedAttr ? (
                              <span className="inline-flex max-w-full items-center rounded bg-primary/10 px-1.5 py-px text-[11px] font-medium text-primary">
                                <span className="truncate">
                                  {matchedAttr.label}: {matchedAttr.value}
                                </span>
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {ui.chat.entityMentions.kindLabels[hit.type]}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </DialogContent>
  );
}
