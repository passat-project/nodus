import type { CustomFieldRef, CustomFieldType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../lib/card-bridge.js';
import { stageTone } from '../ui/board/stage-tone.js';
import {
  MultiRefOverflowPopover,
  OPENABLE_KINDS,
  RefLeading,
  refLabelOf,
} from './multi-ref-overflow-popover.js';

/**
 * Основное (первое) значение множественного поля — по канону `value-view.tsx`:
 * без серой плашки/рамки вокруг значения (как у одиночных полей рядом);
 * цветной бейдж используется только для `enum` с явно заданным цветом.
 */
function RefValueItem({
  type,
  refItem,
  interactive,
  compact,
}: {
  type: CustomFieldType;
  refItem: CustomFieldRef | undefined;
  interactive: boolean;
  compact: boolean;
}) {
  const unavailable = !refItem || refItem.name === null;
  const label = refLabelOf(refItem);
  const tone = type === 'enum' ? (refItem?.color ?? null) : null;
  const openable =
    interactive && !unavailable && !refItem.archived && OPENABLE_KINDS.has(refItem.kind);
  const fullTitle = refItem?.hint ? `${refItem.hint} · ${label}` : label;

  if (tone) {
    return (
      <span
        title={fullTitle}
        className={cn(
          'inline-flex h-[20px] max-w-full min-w-0 items-center gap-1.5 rounded-md border px-1.5 text-xs',
          stageTone[tone].chip,
          refItem?.archived && 'opacity-60',
        )}
      >
        <span className={cn('size-1.5 shrink-0 rounded-full', stageTone[tone].dot)} aria-hidden />
        <span className="min-w-0 truncate">{label}</span>
      </span>
    );
  }

  const body = (
    <>
      <RefLeading type={type} refItem={refItem} compact={compact} />
      {refItem?.hint && !unavailable ? (
        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums optical-center">
          {refItem.hint}
        </span>
      ) : null}
      {/* Без optical-center: text-box-trim + truncate срезает выносные хвосты букв (#1978). */}
      <span
        className={cn(
          'min-w-0 truncate',
          unavailable ? 'text-muted-foreground' : 'text-foreground',
        )}
      >
        {label}
      </span>
    </>
  );

  if (openable) {
    return (
      <button
        type="button"
        title={fullTitle}
        onClick={(event) => {
          event.stopPropagation();
          openCardViaBridge({
            kind: refItem.kind === 'user' ? 'employee' : refItem.kind,
            id: refItem.id,
          });
        }}
        className="inline-flex min-w-0 items-center gap-1.5 rounded text-left text-sm underline-offset-2 hover:underline"
      >
        {body}
      </button>
    );
  }

  return (
    <span
      title={fullTitle}
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 text-sm',
        refItem?.archived && 'opacity-65',
      )}
    >
      {body}
    </span>
  );
}

/**
 * Единое строго однострочное отображение множественного значения (#1748):
 * чистое значение без серой обводки (1-в-1 с одиночными полями Nodus) +
 * штатный счётчик `<CountBadge prefix="+" />` с оптическим центрированием Onest/Mono.
 */
export function MultiRefChips({
  type,
  label,
  ids,
  refs,
  compact = false,
  interactive = true,
  onOpenPicker,
}: {
  type: CustomFieldType;
  label: string;
  ids: readonly string[];
  refs: ReadonlyMap<string, CustomFieldRef>;
  compact?: boolean;
  interactive?: boolean;
  /** Клик по `+N` в режиме редактирования открывает поповер на вкладке «Выбрано». */
  onOpenPicker?: () => void;
}) {
  if (ids.length === 0) {
    return <span className="truncate text-muted-foreground">{ui.customFields.value.empty}</span>;
  }

  const firstId = ids[0]!;
  const hiddenCount = ids.length - 1;

  const badge = (
    <CountBadge
      count={hiddenCount}
      prefix="+"
      tone="secondary"
      size="md"
      className="cursor-pointer transition-colors hover:bg-primary hover:text-primary-foreground"
    />
  );

  return (
    <span className="flex w-full min-w-0 flex-nowrap items-center gap-1.5">
      <RefValueItem
        type={type}
        refItem={refs.get(firstId)}
        interactive={interactive}
        compact={compact}
      />
      {hiddenCount > 0 ? (
        onOpenPicker ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenPicker();
            }}
            aria-label={`+${hiddenCount}`}
            title={`${ui.customFields.multiPicker.showAllTitle} (${ids.length})`}
            className="inline-flex shrink-0 items-center rounded focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {badge}
          </button>
        ) : (
          <MultiRefOverflowPopover
            type={type}
            label={label}
            ids={ids}
            refs={refs}
            interactive={interactive}
            hiddenCount={hiddenCount}
            badge={badge}
          />
        )
      ) : null}
    </span>
  );
}
