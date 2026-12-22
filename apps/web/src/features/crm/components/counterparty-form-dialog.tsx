import { useState, type ReactNode } from 'react';
import type { CounterpartyListItem } from '@nodus/contracts';
import { normalizeUnp, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useCreateCounterparty } from '../../../shared/counterparties/mutations.js';
import { useSimilarCounterparties } from '../../../shared/counterparties/queries.js';
import { useUpdateCounterparty } from '../api/counterparty-edit.js';
import { SimilarCounterparties } from './similar-counterparties.js';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** Что правим: карточка или строка реестра (реквизиты совпадают по составу). */
export type CounterpartyEditTarget = Pick<
  CounterpartyListItem,
  'id' | 'fullName' | 'shortName' | 'unp' | 'address' | 'email' | 'phone'
>;

interface Draft {
  fullName: string;
  shortName: string;
  unp: string;
  address: string;
  email: string;
  phone: string;
}

function draftOf(target: CounterpartyEditTarget | null): Draft {
  return {
    fullName: target?.fullName ?? '',
    shortName: target?.shortName ?? '',
    unp: target?.unp ?? '',
    address: target?.address ?? '',
    email: target?.email ?? '',
    phone: target?.phone ?? '',
  };
}

/**
 * Окно контрагента: создание (`card` нет) и правка реквизитов (#460).
 * Пока набирается название/УНП — панель «Похожие в справочнике»; точный УНП
 * существующего контрагента блокирует «Создать» со ссылкой на него (дубли
 * дороже всего, ADR-0033). Окно с вводом не закрывается мимо-кликом
 * (правило владельца 30.09.2026) — отмена кнопкой или Esc.
 */
export function CounterpartyFormDialog({
  open,
  onOpenChange,
  target = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Что правим (карточка или строка реестра); null — создание. */
  target?: CounterpartyEditTarget | null;
}) {
  const isMobile = useIsMobile();
  const create = useCreateCounterparty();
  const update = useUpdateCounterparty(target?.id ?? '');
  const openCard = useOpenCard();
  const targetId = target?.id ?? null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(target));
  const [prevOpen, setPrevOpen] = useState(open);
  const [prevTargetId, setPrevTargetId] = useState(targetId);

  // Сброс черновика при каждом открытии или смене целевого контрагента при открытом окне (#45, W14-01).
  if (prevOpen !== open || prevTargetId !== targetId) {
    setPrevOpen(open);
    setPrevTargetId(targetId);
    if (open) setDraft(draftOf(target));
  }

  const set = (key: keyof Draft) => (value: string) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const unp = normalizeUnp(draft.unp);
  // Проверка занятости УНП — только по СВЕЖИМ данным непустого поля:
  // у выключенного запроса остаются прошлые данные (keepPreviousData), и
  // пустая форма показывала бы чужое «УНП занят» (находка ui-гейта).
  const { data: byUnp = [], isPlaceholderData } = useSimilarCounterparties({
    name: '',
    unp: draft.unp,
  });
  const unpTaken =
    target || isPlaceholderData || unp.length === 0
      ? null
      : (byUnp.find((match) => match.matchedBy === 'unp') ?? null);
  const valid = draft.fullName.trim().length > 0 && draft.shortName.trim().length > 0;
  const pending = create.isPending || update.isPending;

  function body() {
    return {
      fullName: draft.fullName.trim(),
      shortName: draft.shortName.trim(),
      unp: unp || null,
      address: draft.address.trim() || null,
      email: draft.email.trim() || null,
      phone: draft.phone.trim() || null,
    };
  }

  function submit() {
    if (!valid || unpTaken || pending) return;
    if (target) {
      update.mutate(body(), { onSuccess: () => onOpenChange(false) });
      return;
    }
    create.mutate(body(), {
      onSuccess: (created) => {
        onOpenChange(false);
        openCard({ kind: 'counterparty', id: created.id });
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-full bg-card sm:max-w-xl"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-foreground">
            {target ? ui.counterparties.editTitle : ui.counterparties.create}
          </DialogTitle>
        </DialogHeader>
        <div data-mobile-form-body="" className="mt-2 flex flex-col gap-3">
          <Field label={ui.counterparties.fieldFullName}>
            <Input
              autoFocus={!isMobile}
              value={draft.fullName}
              onChange={(e) => set('fullName')(e.target.value)}
              placeholder={ui.counterparties.fullNamePlaceholder}
              className="h-8 text-sm"
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={ui.counterparties.fieldShortName}>
              <Input
                value={draft.shortName}
                onChange={(e) => set('shortName')(e.target.value)}
                placeholder={ui.counterparties.shortNamePlaceholder}
                className="h-8 text-sm"
              />
            </Field>
            <Field label={`${ui.counterparties.unp} · ${ui.counterparties.unpHint}`}>
              <Input
                value={draft.unp}
                onChange={(e) => set('unp')(e.target.value)}
                aria-invalid={Boolean(unpTaken)}
                className="h-8 font-mono text-label-sm"
              />
            </Field>
          </div>

          <div
            className={cn(
              'flex flex-wrap items-center gap-2 text-xs text-warning md:min-h-5',
              !unpTaken && 'hidden md:flex',
            )}
          >
            {unpTaken ? (
              <>
                <span>
                  {unpTaken.archivedAt
                    ? ui.counterparties.unpTakenArchived
                    : ui.counterparties.unpTaken}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    openCard({ kind: 'counterparty', id: unpTaken.id });
                  }}
                  className="font-medium text-info hover:underline"
                >
                  {unpTaken.shortName} — {ui.counterparties.openExisting}
                </button>
              </>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={ui.counterparties.email}>
              <Input
                type="email"
                value={draft.email}
                onChange={(e) => set('email')(e.target.value)}
                className="h-8 font-mono text-label-sm"
              />
            </Field>
            <Field label={ui.counterparties.phone}>
              <Input
                type="tel"
                value={draft.phone}
                onChange={(e) => set('phone')(e.target.value)}
                className="h-8 font-mono text-label-sm"
              />
            </Field>
          </div>
          <Field label={ui.counterparties.address}>
            <Input
              value={draft.address}
              onChange={(e) => set('address')(e.target.value)}
              className="h-8 text-sm"
            />
          </Field>

          {target ? null : (
            <SimilarCounterparties
              name={draft.fullName}
              unp={draft.unp}
              onOpen={(id) => {
                onOpenChange(false);
                openCard({ kind: 'counterparty', id });
              }}
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button size="sm" disabled={!valid || Boolean(unpTaken) || pending} onClick={submit}>
            {target ? ui.common.save : ui.common.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
