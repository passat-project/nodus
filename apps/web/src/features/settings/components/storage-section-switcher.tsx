import { useState } from 'react';
import { Check, ChevronDown, Files, MessageSquare, Sparkles, Trash2, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

const strings = ui.portalSettings.storage;

/** Допустимые разделы вкладки «Настройки портала → Хранилище» (#1238). */
export const STORAGE_SECTIONS = ['files', 'users', 'direct', 'trash', 'cleanup'] as const;
export type StorageSectionId = (typeof STORAGE_SECTIONS)[number];

const SECTION_META: Record<StorageSectionId, { label: string; icon: typeof Files }> = {
  files: { label: strings.sections.files, icon: Files },
  users: { label: strings.sections.users, icon: Users },
  direct: { label: strings.sections.direct, icon: MessageSquare },
  trash: { label: strings.sections.trash, icon: Trash2 },
  cleanup: { label: strings.sections.cleanup, icon: Sparkles },
};

/** Секция из URL: неизвестное значение → «Все файлы» (ссылка не ломается). */
export function parseStorageSection(raw: string | undefined): StorageSectionId {
  return STORAGE_SECTIONS.find((id) => id === raw) ?? 'files';
}

/**
 * Переключатель разделов вкладки «Хранилище» (#1238): живой эталон —
 * `AiSectionSwitcher` (кнопка-триггер с иконкой и поповер со строками).
 */
export function StorageSectionSwitcher({
  value,
  trashCount,
  onChange,
}: {
  value: StorageSectionId;
  trashCount?: number;
  onChange: (next: StorageSectionId) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = SECTION_META[value];
  const Icon = current.icon;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${strings.sectionsLabel}: ${current.label}`}
          aria-expanded={open}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm whitespace-nowrap text-foreground transition-colors hover:bg-accent/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30"
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          <span>{current.label}</span>
          <ChevronDown
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform duration-150',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-60 p-1">
        {STORAGE_SECTIONS.map((id) => {
          const meta = SECTION_META[id];
          const RowIcon = meta.icon;
          const active = id === value;
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? 'true' : undefined}
              onClick={() => {
                onChange(id);
                setOpen(false);
              }}
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm whitespace-nowrap transition-colors',
                active ? 'bg-accent text-foreground' : 'hover:bg-accent/50',
              )}
            >
              <RowIcon
                className="size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden
              />
              <span className="flex-1">{meta.label}</span>
              {id === 'trash' && trashCount !== undefined && trashCount > 0 ? (
                <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
                  {trashCount}
                </span>
              ) : null}
              <span className="flex size-4 shrink-0 items-center justify-center">
                {active ? <Check className="size-4 text-primary" aria-hidden /> : null}
              </span>
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
