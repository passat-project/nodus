import { useState } from 'react';
import type { SavedView } from '@nodus/contracts';
import { listsStrings, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { ChevronDown, Settings2, Trash2 } from 'lucide-react';

/**
 * Меню вкладки-списка (#1076): «Список ▾» — текстом, чтобы не путаться с
 * иконками действий проекта в шапке карточки (было два карандаша рядом).
 * «Настроить список…» открывает окно настроек, «Удалить список…» — только
 * после подтверждения (общий список пропадает у всего проекта).
 */
export function ProjectViewTabMenu({
  view,
  deleting,
  onEdit,
  onDelete,
}: {
  view: SavedView;
  deleting: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const t = listsStrings.tabs;
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="gap-1 text-muted-foreground">
            {t.menu}
            <ChevronDown className="size-3.5" strokeWidth={1.75} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem onSelect={onEdit}>
            <Settings2 className="size-4" strokeWidth={1.75} />
            {t.menuEdit}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}>
            <Trash2 className="size-4" strokeWidth={1.75} />
            {t.menuDelete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className="max-w-sm" aria-describedby={undefined}>
          <DialogTitle className="text-base font-medium">{t.deleteTitle}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            {view.level === 'personal' ? t.deleteLeadPersonal : t.deleteLeadProject}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setConfirm(false)}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => {
                setConfirm(false);
                onDelete();
              }}
            >
              {t.deleteConfirm}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
