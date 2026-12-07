import { Skeleton } from '@nodus/ui/components/skeleton';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { EMPLOYEE_PROFILE_MIN_W } from '../../../shared/ui/branch-panel.js';

/** Скелетон карточки сотрудника зеркалит анатомию #750: на мобильном — одна
 *  колонка с полосой вкладок, аватаром и полями, на десктопе — профиль слева
 *  и живая колонка чата справа. */
export function EmployeeCardSkeleton({ chatW }: { chatW: number }) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-4 border-b border-border px-4">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-4 w-16" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4">
          <div className="flex items-center gap-4">
            <Skeleton className="size-16 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-3.5 w-1/2" />
            </div>
          </div>
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-8 w-full rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 overflow-x-auto overflow-y-hidden">
      <div
        className="grid min-h-0 min-w-0 flex-1"
        style={{ gridTemplateColumns: `minmax(${EMPLOYEE_PROFILE_MIN_W}px,1fr) auto` }}
      >
        <div
          className="flex min-h-0 flex-col border-r border-border"
          style={{ minWidth: EMPLOYEE_PROFILE_MIN_W }}
        >
          <div className="flex min-h-0 flex-1 items-start gap-8 p-6">
            <Skeleton className="size-44 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-4">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-4 w-2/3" />
              ))}
            </div>
          </div>
        </div>
        <div className="min-h-0 overflow-hidden" style={{ width: chatW }}>
          <div className="flex h-full flex-col">
            <div className="flex h-10 shrink-0 items-center gap-3 border-b border-border px-3">
              <Skeleton className="h-5 w-14" />
              <Skeleton className="h-5 w-16" />
              <Skeleton className="h-5 w-16" />
            </div>
            <div className="flex flex-col gap-3 p-4">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-14 w-2/3" />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
