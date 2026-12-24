import { useEffect, useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';

interface ReportNameDialogProps {
  open: boolean;
  title: string;
  label: string;
  initialName: string;
  /** Максимальная длина вводимого названия (80 — для папок, 120 — для отчётов). */
  maxLength?: number;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string) => void;
}

/** Универсальный диалог ввода названия (создание/переименование папки или переименование отчёта). */
export function ReportNameDialog({
  open,
  title,
  label,
  initialName,
  maxLength = 80,
  pending,
  onOpenChange,
  onSubmit,
}: ReportNameDialogProps) {
  const [name, setName] = useState(initialName);

  useEffect(() => {
    if (open) setName(initialName);
  }, [initialName, open]);

  const trimmed = name.trim();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed && !pending) onSubmit(trimmed);
          }}
          className="space-y-4"
        >
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">{label}</label>
            <Input
              value={name}
              maxLength={maxLength}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {ui.home.dashboard.cancel}
            </Button>
            <Button type="submit" disabled={!trimmed || pending}>
              {ui.home.dashboard.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
