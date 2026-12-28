import { Check, ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { filterSmartSearch, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@nodus/ui/components/dialog';

interface Option {
  id: string;
  label: string;
  icon?: ReactNode;
  detail?: ReactNode;
}

/** Ввод внутри открытого списка фильтрует значения; само поле не вызывает клавиатуру (#1283). */
export function MobileOptionPicker({
  label,
  placeholder,
  options,
  value,
  loading = false,
  allowClear = true,
  choose,
  children,
  extra,
}: {
  label: string;
  placeholder: string;
  options: Option[];
  value?: string;
  /** Первичная загрузка вариантов — не мигаем «Ничего не найдено». */
  loading?: boolean;
  /** Показывать ли верхнюю строку сброса значения (отключается для обязательных пикеров, #1939). */
  allowClear?: boolean;
  choose: (id: string | undefined) => void;
  children?: ReactNode;
  extra?: { label: string; run: () => void };
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const selected = options.find((o) => o.id === value);
  const filtered = filterSmartSearch(options, q, (o) => o.label);
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) setQ('');
  };
  const pick = (id?: string) => {
    choose(id);
    change(false);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild aria-label={label}>
        {children ?? (
          <button
            type="button"
            className="flex min-h-12 w-full items-center gap-2 rounded-xl border border-input px-3 text-left text-[15px]"
          >
            {selected?.icon}
            <span className="min-w-0 flex-1 break-words">{selected?.label ?? placeholder}</span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        )}
      </DialogTrigger>
      <DialogContent
        className="h-[80dvh]"
        aria-describedby={undefined}
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <div className="shrink-0 px-4 pb-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label={ui.common.search}
            placeholder={ui.common.search}
            className="h-12 w-full rounded-xl border border-input bg-transparent px-3"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
          {allowClear && !q && (
            <button
              type="button"
              className="flex min-h-14 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-muted-foreground active:bg-accent"
              onClick={() => pick()}
            >
              {placeholder}
              {!selected && <Check className="size-5 shrink-0 text-primary" />}
            </button>
          )}
          {filtered.map((o) => (
            <button
              type="button"
              key={o.id}
              aria-pressed={o.id === value}
              onClick={() => pick(o.id)}
              className="flex min-h-14 w-full items-center gap-3 border-b border-border/60 px-3 py-2 text-left text-[15px] active:bg-accent"
            >
              {o.icon}
              <span className="min-w-0 flex-1">
                <span className="block break-words">{o.label}</span>
                {o.detail ? (
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {o.detail}
                  </span>
                ) : null}
              </span>
              {o.id === value && <Check className="size-5 shrink-0 text-primary" />}
            </button>
          ))}
          {!loading && filtered.length === 0 && (
            <p className="p-4 text-center text-sm text-muted-foreground">{ui.filters.notFound}</p>
          )}
          {extra && (
            <button
              type="button"
              className="min-h-14 w-full px-3 text-left text-primary active:bg-accent"
              onClick={() => {
                change(false);
                extra.run();
              }}
            >
              {extra.label}
            </button>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => change(false)}>
            {ui.common.cancel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
