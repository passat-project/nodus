import { useMemo, useState } from 'react';
import { FolderTree, HelpCircle, Plus, Save, Search, Trash2, X } from 'lucide-react';
import type { NodeKind } from '@nodus/contracts';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';

import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { MIME_KIND } from './folder-tree-rows.js';

const t = ui.projectScheme.tree;

/** Верхняя полоса действий конструктора дерева папок (заголовок + справка `?` + «Очистить» / «Сохранить»). */
export function FolderTreeHeader({
  hasNodes,
  canSetup,
  dirty,
  hasProblems,
  saving,
  onClear,
  onSave,
}: {
  hasNodes: boolean;
  canSetup: boolean;
  dirty: boolean;
  hasProblems: boolean;
  saving: boolean;
  onClear: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-6">
      <div className="flex min-w-0 items-center gap-2">
        <FolderTree className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="whitespace-nowrap text-sm font-medium text-foreground">{t.treeTitle}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t.treeHelpLabel}
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <HelpCircle className="size-3.5" strokeWidth={1.75} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" className="max-w-xs leading-relaxed">
            {t.treeHelpTooltip}
          </TooltipContent>
        </Tooltip>
      </div>
      {canSetup ? (
        <div className="flex shrink-0 items-center gap-2">
          {hasNodes ? (
            <Button type="button" variant="ghost" size="sm" onClick={onClear} disabled={saving}>
              <Trash2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {t.clearTree}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={!dirty || hasProblems || saving}
            onClick={onSave}
          >
            <Save data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {t.saveTree}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Левая библиотека всех видов папок портала (`w-60`, спокойный тон `bg-muted/20`) с раскрываемым поиском по лупе. */
export function FolderTreePalette({
  activeKinds,
  selectedNodeId,
  onStartDrag,
  onEndDrag,
  onAddKind,
}: {
  activeKinds: readonly NodeKind[];
  selectedNodeId: string | null;
  onStartDrag: (kindId: string) => void;
  onEndDrag: () => void;
  onAddKind: (kindId: string, parentId: string | null) => void;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Поиск по видам папок с автоматическим переключением раскладки при пустой выдаче.
  const filtered = useMemo(
    () =>
      filterWithLayoutFallback(activeKinds, query, (k, needle) =>
        k.name.toLowerCase().includes(needle),
      ),
    [activeKinds, query],
  );
  const closeSearch = () => {
    setQuery('');
    setSearchOpen(false);
  };

  return (
    <aside className="flex w-60 shrink-0 flex-col gap-2.5 overflow-y-auto border-r border-border bg-muted/20 p-4">
      <div className="flex items-center justify-between gap-2">
        <NodeLabel label={t.paletteTitle} />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t.paletteSearchAria}
          title={t.paletteSearchAria}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
        >
          {searchOpen ? (
            <X className="size-3.5" strokeWidth={1.75} />
          ) : (
            <Search className="size-3.5" strokeWidth={1.75} />
          )}
        </Button>
      </div>

      {searchOpen ? (
        <div className="relative">
          <Input
            autoFocus
            value={query}
            placeholder={t.paletteSearchPlaceholder}
            aria-label={t.paletteSearchAria}
            className="h-8 pr-7 text-xs"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeSearch();
            }}
          />
          {query ? (
            <button
              type="button"
              aria-label={t.paletteSearchAria}
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        {filtered.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">{t.paletteSearchEmpty}</p>
        ) : (
          filtered.map((kind) => (
            <div
              key={kind.id}
              draggable
              onDragStart={(e) => {
                onStartDrag(kind.id);
                e.dataTransfer.setData(MIME_KIND, kind.id);
                e.dataTransfer.effectAllowed = 'copyMove';
              }}
              onDragEnd={onEndDrag}
              className="group flex cursor-grab items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-accent/60 active:cursor-grabbing"
            >
              <NodeKindTile
                icon={kind.icon}
                color={kind.color}
                className="size-6 shrink-0 rounded-md"
              />
              <span className="min-w-0 flex-1 truncate" title={kind.name}>
                {kind.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                title={selectedNodeId ? t.addChild : t.addToRoot}
                aria-label={selectedNodeId ? t.addChild : t.addToRoot}
                className="shrink-0 opacity-60 group-hover:opacity-100"
                onClick={() => onAddKind(kind.id, selectedNodeId)}
              >
                <Plus className="size-3.5" strokeWidth={1.75} />
              </Button>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
