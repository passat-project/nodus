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

interface DashboardDialogsProps {
  resetOpen: boolean;
  onResetOpenChange: (open: boolean) => void;
  resetPending: boolean;
  onResetConfirm: () => void;
  conflictOpen: boolean;
  onConflictOpenChange: (open: boolean) => void;
  onConflictReload: () => void;
}

/** Диалоги подтверждения сброса полотна и разрешения конфликта ревизий `409` (#1201, #1466). */
export function DashboardDialogs({
  resetOpen,
  onResetOpenChange,
  resetPending,
  onResetConfirm,
  conflictOpen,
  onConflictOpenChange,
  onConflictReload,
}: DashboardDialogsProps) {
  return (
    <>
      <Dialog open={resetOpen} onOpenChange={onResetOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.home.dashboard.resetConfirmTitle}</DialogTitle>
            <DialogDescription>{ui.home.dashboard.resetConfirmBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onResetOpenChange(false)}>
              {ui.home.dashboard.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={resetPending}
              onClick={onResetConfirm}
            >
              {ui.home.dashboard.resetConfirmAction}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={conflictOpen} onOpenChange={onConflictOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.home.dashboard.conflictTitle}</DialogTitle>
            <DialogDescription>{ui.home.dashboard.conflictBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onConflictOpenChange(false)}>
              {ui.home.dashboard.cancel}
            </Button>
            <Button type="button" onClick={onConflictReload}>
              {ui.home.dashboard.conflictReload}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
