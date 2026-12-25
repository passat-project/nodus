import { useEffect, useMemo, useRef, useState } from 'react';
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
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useCreateResourceType } from '../../../../shared/calendar/calendar-api.js';
import { ColorSwatchRow } from '../../../../shared/ui/color-swatch-row.js';
import { IconPickPopover } from '../../../../shared/ui/icon-pick-popover.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { RESOURCE_ICON_LIST, RESOURCE_TONES, resourceToneOf } from '../../lib/resource-visual.js';

const TONE_KEYS = RESOURCE_TONES.map((tone) => tone.key);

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
  const submittingRef = useRef(false);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('Box');
  const [color, setColor] = useState('blue');

  const iconOptions = useMemo(
    () =>
      RESOURCE_ICON_LIST.map(({ name: iconName, label, Icon }) => ({
        value: iconName,
        label,
        glyph: <Icon className="size-4" strokeWidth={1.75} />,
      })),
    [],
  );

  useEffect(() => {
    if (!open) return;
    setName('');
    setIcon('Box');
    setColor('blue');
  }, [open]);

  /** Отправка формы создания типа ресурса с синхронным замком от двойного клика. */
  const handleSubmit = async () => {
    if (submittingRef.current || create.isPending) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    submittingRef.current = true;
    try {
      const created = await create.mutateAsync({ name: trimmed, icon, color });
      toast.success(t.createdSuccess);
      setName('');
      onCreated(created);
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : ui.common.saveError;
      toast.error(msg);
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent
        className="max-w-md"
        showCloseButton={false}
        aria-describedby={undefined}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t.createTypeTitle}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <PanelField label={t.fields.name}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.fields.namePlaceholder}
              className="h-8 shrink-0"
              autoFocus
            />
          </PanelField>
          <PanelField label={t.fields.icon}>
            <IconPickPopover
              value={icon}
              ariaLabel={t.fields.icon}
              options={iconOptions}
              onSelect={setIcon}
            />
          </PanelField>
          <PanelField label={t.fields.color}>
            <ColorSwatchRow
              ariaLabel={t.fields.color}
              value={color}
              options={TONE_KEYS}
              swatchOf={(key) => resourceToneOf(key).dot}
              nameOf={(key) => resourceToneOf(key).label}
              onSelect={setColor}
            />
          </PanelField>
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
