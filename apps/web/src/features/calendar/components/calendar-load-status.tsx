import { LoaderCircle } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

export function CalendarLoadStatus({
  slow,
  failed,
  retry,
}: {
  slow: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const t = ui.calendar.meetings;
  if (!slow && !failed) return null;
  return (
    <div
      className="absolute top-16 left-1/2 z-40 flex max-w-full -translate-x-1/2 items-center gap-2 rounded-lg bg-popover px-3 py-1 text-label text-muted-foreground ring-1 ring-border"
      role={failed ? 'alert' : 'status'}
    >
      {failed ? (
        <>
          {t.loadError}
          <Button type="button" variant="ghost" onClick={retry}>
            {t.retry}
          </Button>
        </>
      ) : (
        <LoaderCircle className="size-4 animate-spin" aria-label={t.loading} />
      )}
    </div>
  );
}
