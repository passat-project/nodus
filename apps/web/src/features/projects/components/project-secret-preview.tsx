import type { ProjectSecretPreview } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Отдельное окно подтверждения перевода проекта в закрытый (#541, #1794):
 * открывается поверх «Полей проекта» при нажатии «Сохранить», чтобы не
 * растягивать основную форму в длинную скроллящуюся колонку. Показывает,
 * кто войдёт в состав закрытого проекта (участники активных задач и
 * согласующие) и кто потеряет доступ.
 */
export function ProjectMakeSecretDialog({
  open,
  preview,
  loading,
  error,
  submitting,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  preview: ProjectSecretPreview | undefined;
  loading: boolean;
  error: boolean;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const strings = ui.projects.secretPreview;
  const hasMembers = (preview?.willBecomeMembers.length ?? 0) > 0;
  const hasLose = (preview?.willLoseAccess.length ?? 0) > 0;
  const empty = Boolean(preview) && !hasMembers && !hasLose;
  const canConfirm = Boolean(preview) && !loading && !error && !submitting;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onCancel()}>
      <DialogContent
        className="max-w-lg gap-0 p-0 sm:max-w-lg"
        aria-describedby={undefined}
        showCloseButton={false}
      >
        <DialogHeader className="px-5 pt-4 pb-0">
          <DialogTitle className="text-base font-semibold">{strings.title}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <p className="text-muted-foreground">{strings.hint}</p>

          {loading ? (
            <div className="flex flex-col gap-2 py-1" aria-label={strings.loading}>
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          ) : error ? (
            <p role="alert" className="text-sm text-danger">
              {strings.error}
            </p>
          ) : empty ? (
            <p className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-muted-foreground">
              {strings.empty}
            </p>
          ) : preview ? (
            <div
              className={cn(
                'grid max-h-60 items-start gap-x-6 gap-y-3 overflow-y-auto rounded-lg border border-border bg-muted/40 px-3.5 py-3',
                hasMembers && hasLose && 'sm:grid-cols-2',
              )}
            >
              {hasMembers ? (
                <div>
                  <p className="text-label-sm font-semibold tracking-[0.06em] text-muted-foreground uppercase">
                    {strings.willBecome}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {preview.willBecomeMembers.map((item) => (
                      <li key={item.user.id} className="leading-snug">
                        <span className="font-medium">{item.user.displayName}</span>
                        {' — '}
                        <span className="text-muted-foreground">
                          {item.roles.map((role) => strings.roles[role]).join(', ')}
                          {' · '}
                          {strings.tasksCount.replace('{count}', String(item.taskCount))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {hasLose ? (
                <div>
                  <p className="text-label-sm font-semibold tracking-[0.06em] text-muted-foreground uppercase">
                    {strings.willLose}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {preview.willLoseAccess.map((item) => (
                      <li key={`${item.user.id}:${item.kind}`} className="leading-snug">
                        <span className="font-medium">{item.user.displayName}</span>
                        {' — '}
                        <span className="text-muted-foreground">
                          {strings.loseKind[item.kind]}
                          {item.taskCount > 0
                            ? ` · ${strings.tasksCount.replace('{count}', String(item.taskCount))}`
                            : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <DialogFooter className="flex-row items-center justify-end gap-2 px-5 pt-1 pb-4">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>
            {ui.common.cancel}
          </Button>
          <Button type="button" onClick={onConfirm} disabled={!canConfirm}>
            {strings.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Окно подтверждения раскрытия закрытого проекта в открытый (#1794):
 * предупреждает о том, что задачи, чат, лента и файлы станут видны всей компании.
 */
export function ProjectMakeOpenDialog({
  open,
  projectName,
  submitting,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  projectName: string;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const strings = ui.projects.makeOpenConfirm;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onCancel()}>
      <DialogContent
        className="max-w-md gap-0 p-0 sm:max-w-md"
        aria-describedby={undefined}
        showCloseButton={false}
      >
        <DialogHeader className="px-5 pt-4 pb-0">
          <DialogTitle className="text-base font-semibold">{strings.title}</DialogTitle>
        </DialogHeader>
        <p className="px-5 py-4 text-sm text-muted-foreground">
          {strings.body.replace('{name}', projectName)}
        </p>
        <DialogFooter className="flex-row items-center justify-end gap-2 px-5 pt-1 pb-4">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>
            {ui.common.cancel}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={submitting}>
            {strings.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
