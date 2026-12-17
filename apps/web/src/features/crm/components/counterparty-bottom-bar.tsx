import { Archive, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useActionBarCompact } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { useCloseCard } from '../../../app/shell/use-card-stack.js';
import { useCounterpartyCard } from '../../../shared/counterparties/queries.js';
import { useCanManageCounterparties } from '../../../shared/counterparties/use-crm-permissions.js';
import { useDeleteCounterparty, useSetCounterpartyArchived } from '../api/counterparty-edit.js';
import { CounterpartyFormDialog } from './counterparty-form-dialog.js';

/**
 * Действия карточки контрагента — нижний бар, кнопки слева; право `crm.manage` (I8).
 * Вынесено из `counterparty-card.tsx` для соблюдения I5 (≤ 300 строк).
 */
export function CounterpartyBottomBar({
  counterpartyId,
  archived,
}: {
  counterpartyId: string;
  archived: boolean;
}) {
  const compact = useActionBarCompact();
  const canManage = useCanManageCounterparties();
  const setArchived = useSetCounterpartyArchived();
  const remove = useDeleteCounterparty();
  const closeCard = useCloseCard();
  const [editOpen, setEditOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { data: card } = useCounterpartyCard(counterpartyId);
  if (!canManage) {
    return archived ? (
      <span className="text-xs text-muted-foreground">{ui.counterparties.archivedHint}</span>
    ) : null;
  }

  return (
    <>
      {archived ? (
        <Button
          size="sm"
          variant="outline"
          data-action-primary=""
          title={ui.counterparties.restore}
          disabled={setArchived.isPending}
          onClick={() => setArchived.mutate({ id: counterpartyId, archived: false })}
        >
          <RotateCcw data-icon="inline-start" />
          {ui.counterparties.restore}
        </Button>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            data-action-primary=""
            title={ui.counterparties.edit}
            onClick={() => setEditOpen(true)}
          >
            <Pencil data-icon="inline-start" />
            {ui.counterparties.edit}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={ui.counterparties.archive}
            title={ui.counterparties.archive}
            className={
              compact
                ? 'px-2 text-muted-foreground hover:text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }
            onClick={() => setConfirmOpen(true)}
          >
            <Archive data-icon="inline-start" />
            {compact ? null : ui.counterparties.archive}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={ui.counterparties.delete}
            title={ui.counterparties.delete}
            className={
              compact
                ? 'px-2 text-muted-foreground hover:text-destructive'
                : 'text-muted-foreground hover:text-destructive'
            }
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 data-icon="inline-start" />
            {compact ? null : ui.counterparties.delete}
          </Button>
        </>
      )}
      {archived ? (
        <span className="ml-2 min-w-0 truncate text-xs text-muted-foreground">
          {ui.counterparties.archivedHint}
        </span>
      ) : null}

      <CounterpartyFormDialog open={editOpen} onOpenChange={setEditOpen} target={card ?? null} />

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.counterparties.deleteConfirmTitle}</DialogTitle>
            {card?.shortName ? (
              <p className="truncate text-sm font-medium text-foreground">{card.shortName}</p>
            ) : null}
            <DialogDescription>{ui.counterparties.deleteConfirmText}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              {ui.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(counterpartyId, {
                  onSuccess: () => {
                    setDeleteOpen(false);
                    closeCard();
                  },
                })
              }
            >
              {ui.counterparties.delete}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.counterparties.archiveConfirmTitle}</DialogTitle>
            {card?.shortName ? (
              <p className="truncate text-sm font-medium text-foreground">{card.shortName}</p>
            ) : null}
            <DialogDescription>{ui.counterparties.archiveConfirmText}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
              {ui.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={setArchived.isPending}
              onClick={() =>
                setArchived.mutate(
                  { id: counterpartyId, archived: true },
                  { onSuccess: () => setConfirmOpen(false) },
                )
              }
            >
              {ui.counterparties.archive}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
