import {
  Building2,
  ExternalLink,
  Folder,
  FolderKanban,
  ListTodo,
  Mail,
  Network,
  Search,
  Table2,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { CustomFieldRef, CustomFieldType } from '@nodus/contracts';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../lib/card-bridge.js';
import { stageTone } from '../ui/board/stage-tone.js';
import { PersonAvatar } from '../ui/person-avatar.js';

/** Типы ссылок, по которым есть карточка и переход через `card-bridge`. */
export const OPENABLE_KINDS = new Set<CustomFieldRef['kind']>([
  'user',
  'project',
  'counterparty',
  'task',
  'letter',
]);

/** Порог количества выбранных элементов, выше которого в оверлее чтения появляется поиск. */
const OVERFLOW_SEARCH_THRESHOLD = 6;

/** Ведущая иконка или аватар значения по типу атрибута. */
export function RefLeading({
  type,
  refItem,
  compact,
}: {
  type: CustomFieldType;
  refItem: CustomFieldRef | undefined;
  compact: boolean;
}) {
  if (type === 'user') {
    return (
      <PersonAvatar
        name={refItem?.name ?? '?'}
        avatarUrl={refItem?.avatarUrl ?? null}
        className={compact ? 'size-4 shrink-0' : 'size-5 shrink-0'}
      />
    );
  }
  if (type === 'enum') {
    const tone = refItem?.color ?? null;
    return tone ? (
      <span className={cn('size-1.5 shrink-0 rounded-full', stageTone[tone].dot)} aria-hidden />
    ) : null;
  }
  const iconCls = 'size-[0.8rem] shrink-0 text-muted-foreground';
  if (type === 'project')
    return <FolderKanban className={iconCls} strokeWidth={1.75} aria-hidden />;
  if (type === 'department') return <Network className={iconCls} strokeWidth={1.75} aria-hidden />;
  if (type === 'counterparty')
    return <Building2 className={iconCls} strokeWidth={1.75} aria-hidden />;
  if (type === 'task') return <ListTodo className={iconCls} strokeWidth={1.75} aria-hidden />;
  if (type === 'letter') return <Mail className={iconCls} strokeWidth={1.75} aria-hidden />;
  if (type === 'node') return <Folder className={iconCls} strokeWidth={1.75} aria-hidden />;
  if (type === 'registry_row') return <Table2 className={iconCls} strokeWidth={1.75} aria-hidden />;
  return null;
}

/** Текстовая подпись ссылки с учётом недоступных и удалённых записей. */
export function refLabelOf(refItem: CustomFieldRef | undefined): string {
  if (!refItem) return ui.customFields.block.unavailable;
  if (refItem.name === null) {
    return refItem.archived ? ui.customFields.block.deleted : ui.customFields.block.unavailable;
  }
  return refItem.name;
}

/**
 * Поповер просмотра всех выбранных значений множественного поля (режим чтения, #1748).
 * Не меняет высоту карточки/строки; при > 6 элементах включает локальный поиск.
 */
export function MultiRefOverflowPopover({
  type,
  label,
  ids,
  refs,
  interactive,
  hiddenCount,
  badge,
}: {
  type: CustomFieldType;
  label: string;
  ids: readonly string[];
  refs: ReadonlyMap<string, CustomFieldRef>;
  interactive: boolean;
  hiddenCount: number;
  badge: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const close = () => {
    setOpen(false);
    setSearch('');
  };

  // Фильтруем выбранные ссылки с fallback по раскладке клавиатуры.
  const filteredIds = filterWithLayoutFallback(ids, search, (id, needle) => {
    const ref = refs.get(id);
    return (
      refLabelOf(ref).toLowerCase().includes(needle) ||
      (ref?.hint ?? '').toLowerCase().includes(needle)
    );
  });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(event) => event.stopPropagation()}
          aria-label={`+${hiddenCount}`}
          title={`${ui.customFields.multiPicker.showAllTitle} (${ids.length})`}
          className="inline-flex shrink-0 items-center rounded focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          {badge}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        onClick={(event) => event.stopPropagation()}
        className="flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="truncate text-xs font-semibold text-foreground">{label}</span>
          <CountBadge count={ids.length} tone="secondary" size="sm" max={null} />
        </div>
        {ids.length > OVERFLOW_SEARCH_THRESHOLD ? (
          <div className="border-b border-border p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-[0.8rem] -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={ui.customFields.multiPicker.searchSelectedPlaceholder}
                aria-label={ui.customFields.multiPicker.searchSelectedPlaceholder}
                className="h-[1.8rem] pl-8 text-sm"
              />
            </div>
          </div>
        ) : null}
        <div className="max-h-60 overflow-y-auto p-1.5" data-no-scrollbar>
          {filteredIds.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {ui.filters.notFound}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredIds.map((id) => {
                const ref = refs.get(id);
                const name = refLabelOf(ref);
                const canOpen =
                  interactive &&
                  ref &&
                  ref.name !== null &&
                  !ref.archived &&
                  OPENABLE_KINDS.has(ref.kind);
                const rowBody = (
                  <>
                    <RefLeading type={type} refItem={ref} compact />
                    {ref?.hint && ref.name !== null ? (
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums optical-center">
                        {ref.hint}
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-xs optical-center',
                        (!ref || ref.name === null) && 'text-muted-foreground',
                      )}
                      title={name}
                    >
                      {name}
                    </span>
                    {ref?.archived ? (
                      <span className="inline-flex h-[18px] shrink-0 items-center rounded bg-muted px-1.5 text-[10px] font-medium text-muted-foreground">
                        <span className="optical-center">{ui.customFields.bind.archived}</span>
                      </span>
                    ) : null}
                    {canOpen ? (
                      <ExternalLink
                        className="size-[0.6rem] shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                    ) : null}
                  </>
                );
                return canOpen ? (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      close();
                      openCardViaBridge({
                        kind: ref.kind === 'user' ? 'employee' : ref.kind,
                        id: ref.id,
                      });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
                  >
                    {rowBody}
                  </button>
                ) : (
                  <div
                    key={id}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2 py-1.5',
                      ref?.archived && 'opacity-65',
                    )}
                  >
                    {rowBody}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
