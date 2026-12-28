import { useEffect, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';
import { cn } from '@nodus/ui/lib/utils';
import { Folder, FolderKanban, ListTodo, Mail } from 'lucide-react';

import { identityTone } from '../ui/identity-tone.js';
import { NodeKindGlyph } from '../ui/node-kind-icon.js';
import type { EntityMentionGroup, EntityMentionHit } from './entity-mentions-api.js';
import { scrollActiveMentionIntoView, useMentionPanelFit } from './use-mention-panel-fit.js';

/** Значок сущности для строки поповера `++`/`@@` и большого окна «Ссылка». */
export function EntityMentionHitIcon({
  hit,
  className = 'size-4 shrink-0',
}: {
  hit: EntityMentionHit;
  className?: string;
}) {
  switch (hit.type) {
    case 'task':
      return <ListTodo className={cn(className, 'text-primary')} strokeWidth={1.75} aria-hidden />;
    case 'letter':
      return <Mail className={cn(className, 'text-chart-5')} strokeWidth={1.75} aria-hidden />;
    case 'project':
      return (
        <FolderKanban className={cn(className, 'text-chart-1')} strokeWidth={1.75} aria-hidden />
      );
    case 'project_node':
      return hit.meta.kindIcon ? (
        <NodeKindGlyph
          icon={hit.meta.kindIcon}
          className={cn(
            className,
            hit.meta.kindColor ? identityTone[hit.meta.kindColor].glyph : 'text-muted-foreground',
          )}
        />
      ) : (
        <Folder className={cn(className, 'text-muted-foreground')} strokeWidth={1.75} aria-hidden />
      );
  }
}

/** Вторая строка метаданных кандидата: проект, номер/шифр и совпавший кастомный атрибут. */
export function entityMentionSubline(hit: EntityMentionHit): {
  parts: string[];
  matchedAttr: { label: string; value: string } | null;
} {
  const parts: string[] = [];
  switch (hit.type) {
    case 'task':
      if (hit.meta.projectName) parts.push(hit.meta.projectName);
      if (hit.meta.number) parts.push(`ПП-${hit.meta.number}`);
      break;
    case 'letter':
      if (hit.meta.regNumber) parts.push(hit.meta.regNumber);
      if (hit.meta.counterpartyName) parts.push(hit.meta.counterpartyName);
      break;
    case 'project':
      if (hit.meta.code) parts.push(hit.meta.code);
      break;
    case 'project_node':
      if (hit.meta.projectName) parts.push(hit.meta.projectName);
      if (hit.meta.code) parts.push(hit.meta.code);
      if (hit.meta.kindName) parts.push(hit.meta.kindName);
      break;
  }
  return { parts, matchedAttr: hit.matchedAttr ?? null };
}

/**
 * Компактный сгруппированный поповер автокомплита сущностей по `++` / `@@` (#1395):
 * фиксированный порядок групп (`Задачи → Письма → Проекты → Папки`, ≤ 4 на группу,
 * пустые скрыты), навигация `↑`/`↓`/`Enter`/`Tab`/`Esc`, портал над композером.
 */
export function EntityMentionAutocompletePanel({
  groups,
  active,
  isLoading,
  isError,
  onHover,
  onPick,
  anchorRef,
}: {
  groups: readonly EntityMentionGroup[];
  active: number;
  isLoading: boolean;
  isError: boolean;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
  anchorRef: RefObject<HTMLElement | null>;
}) {
  // Контейнер порталов текущей вкладки/области (фоллбэк на document.body вне провайдера).
  const portalContainer = usePortalContainer();
  // Стабильная просторная ширина по полю чата (360..560px): в узких сплитах/тредах панель
  // не сжимается до ширины текста между кнопками, сдвигаясь по кромке экрана, а при наборе Δw = 0.
  const { listRef, style } = useMentionPanelFit(anchorRef, { minWidth: 360, maxWidth: 560 });

  useEffect(() => {
    scrollActiveMentionIntoView(listRef.current, active);
  }, [active, listRef]);

  let flatIndex = 0;

  return createPortal(
    <div
      ref={listRef}
      role="listbox"
      aria-label={ui.chat.entityMentions.pickerTitle}
      style={{
        ...style,
        maxHeight: Math.min(typeof style.maxHeight === 'number' ? style.maxHeight : 320, 320),
      }}
      className="pointer-events-auto z-[75] overflow-y-auto rounded-xl bg-popover p-1.5 text-popover-foreground shadow-lg ring-1 ring-border"
    >
      {isError ? (
        <div className="px-2.5 py-3 text-center text-xs text-muted-foreground">
          {ui.chat.entityMentions.autocompleteError}
        </div>
      ) : groups.length === 0 ? (
        <div className="px-2.5 py-3 text-center text-xs text-muted-foreground">
          {isLoading
            ? ui.chat.entityMentions.autocompleteLoading
            : ui.chat.entityMentions.autocompleteEmpty}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {groups.map((group) => (
            <div key={group.kind} className="flex flex-col gap-0.5">
              <div className="px-2 pt-1 pb-0.5">
                <NodeLabel label={ui.chat.entityMentions.groups[group.kind]} />
              </div>
              {group.items.map((hit) => {
                const idx = flatIndex;
                flatIndex += 1;
                const isActive = idx === active;
                const { parts, matchedAttr } = entityMentionSubline(hit);
                return (
                  <button
                    key={`${hit.type}:${hit.id}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-mention-idx={idx}
                    onMouseEnter={() => onHover(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onPick(idx);
                    }}
                    className={cn(
                      'flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors',
                      isActive ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-muted/60">
                      <EntityMentionHitIcon hit={hit} className="size-3.5 shrink-0" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className="line-clamp-2 block text-sm leading-snug font-medium break-words text-foreground"
                        title={hit.title}
                      >
                        {hit.title}
                      </span>
                      {parts.length > 0 || matchedAttr ? (
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                          {parts.length > 0 ? (
                            <span className="truncate">{parts.join(' · ')}</span>
                          ) : null}
                          {matchedAttr ? (
                            <span className="inline-flex max-w-full items-center gap-1 rounded bg-primary/10 px-1 py-px text-[11px] font-medium text-primary">
                              <span className="truncate">
                                {matchedAttr.label}: {matchedAttr.value}
                              </span>
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>,
    portalContainer ?? document.body,
  );
}
