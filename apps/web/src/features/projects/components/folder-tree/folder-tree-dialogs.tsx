import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

const t = ui.projectScheme.tree;

/** Поповер быстрого добавления дочернего узла в конкретную ветку дерева папок (#468). */
export function AddChildPopover({
  kinds,
  onPick,
}: {
  kinds: readonly NodeKind[];
  onPick: (kindId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={t.addChild}
          aria-label={t.addChild}
          onClick={(e) => e.stopPropagation()}
        >
          <Plus className="size-4" strokeWidth={1.75} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-1.5" onClick={(e) => e.stopPropagation()}>
        <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
          {kinds.map((kind) => (
            <button
              key={kind.id}
              type="button"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
              onClick={() => {
                setOpen(false);
                onPick(kind.id);
              }}
            >
              <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
              <span className="truncate">{kind.name}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Диалог подтверждения очистки дерева папок типа проекта (#468). */
export function ClearFolderTreeDialog({
  open,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-w-sm" showCloseButton={false} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t.clearTree}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t.clearTreeConfirm}</p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {ui.common.cancel}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            {t.clearTree}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
