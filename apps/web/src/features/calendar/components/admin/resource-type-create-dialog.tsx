import { useEffect, useState } from 'react';
import { ui, type ResourceType } from '@nodus/contracts';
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
import { toast } from 'sonner';

import { useCreateResourceType } from '../../../../shared/calendar/calendar-api.js';
import { ApiError } from '../../../../shared/api-client.js';
import { RESOURCE_ICON_LIST, RESOURCE_TONES } from '../../lib/resource-visual.js';

/** Диалог создания нового типа ресурса в `Автоматизация → Ресурсы` (#470). */
export function ResourceTypeCreateDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (created: ResourceType) => void;
}) {
  const t = ui.calendar.admin;
  const create = useCreateResourceType();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('Box');
  const [color, setColor] = useState('blue');

  useEffect(() => {
    if (!open) return;
    setName('');
    setIcon('Box');
    setColor('blue');
  }, [open]);

  /** Отправка формы создания типа ресурса. */
  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const created = await create.mutateAsync({ name: trimmed, icon, color });
      toast.success(t.createdSuccess);
      setName('');
      onCreated(created);
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : ui.common.saveError;
      toast.error(msg);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent
        className="max-w-md"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t.createTypeTitle}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-foreground">{t.fields.name}</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.fields.namePlaceholder}
              className="h-8 shrink-0"
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-foreground">{t.fields.icon}</span>
            <div className="flex flex-wrap gap-1.5">
              {RESOURCE_ICON_LIST.map(({ name: iconName, label: iconLabel, Icon }) => (
                <button
                  key={iconName}
                  type="button"
                  onClick={() => setIcon(iconName)}
                  aria-label={iconLabel}
                  title={iconLabel}
                  className={cn(
                    'flex size-8 items-center justify-center rounded-lg border transition-colors',
                    icon === iconName
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-card text-muted-foreground hover:bg-accent',
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.75} />
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-foreground">{t.fields.color}</span>
            <div className="flex flex-wrap gap-2">
              {RESOURCE_TONES.map((tone) => (
                <button
                  key={tone.key}
                  type="button"
                  title={tone.label}
                  onClick={() => setColor(tone.key)}
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full border transition-transform',
                    color === tone.key
                      ? 'border-foreground ring-2 ring-ring'
                      : 'border-transparent',
                  )}
                >
                  <span className={cn('size-4 rounded-full', tone.dot)} />
                </button>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            size="default"
            disabled={!name.trim() || create.isPending}
            onClick={() => void handleSubmit()}
          >
            {ui.common.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
