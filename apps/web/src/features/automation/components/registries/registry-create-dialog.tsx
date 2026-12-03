import { useState } from 'react';
import { errorMessages, ui, type Registry } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { useCreateRegistry } from '../../../../shared/registries/api/registries-api.js';

interface RegistryCreateDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (registry: Registry) => void;
}

/**
 * Диалог создания нового реестра (#636):
 * название, краткое описание и переключатель режима «только добавление».
 */
export function RegistryCreateDialog({ open, onClose, onCreated }: RegistryCreateDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [appendOnly, setAppendOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createMutation = useCreateRegistry();

  const handleClose = () => {
    setName('');
    setDescription('');
    setAppendOnly(false);
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(ui.registries.namePlaceholder);
      return;
    }
    setError(null);
    try {
      const created = await createMutation.mutateAsync({
        name: trimmed,
        description: description.trim() || null,
        appendOnly,
      });
      handleClose();
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{ui.registries.createTitle}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reg-create-name" className="text-xs font-medium text-foreground">
              {ui.registries.nameLabel}
            </label>
            <Input
              id="reg-create-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={ui.registries.namePlaceholder}
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reg-create-desc" className="text-xs font-medium text-foreground">
              {ui.registries.descriptionLabel}
            </label>
            <Textarea
              id="reg-create-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={ui.registries.descriptionPlaceholder}
              rows={2}
            />
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
            <Checkbox
              checked={appendOnly}
              onCheckedChange={(checked) => setAppendOnly(Boolean(checked))}
              className="mt-0.5"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">
                {ui.registries.appendOnlyLabel}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {ui.registries.appendOnlyHint}
              </span>
            </span>
          </label>
          {error ? <p className="text-xs text-danger">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              <span className="leading-none pt-px">{ui.common.cancel}</span>
            </Button>
            <Button type="submit" disabled={createMutation.isPending}>
              <span className="leading-none pt-px">{ui.common.create}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
