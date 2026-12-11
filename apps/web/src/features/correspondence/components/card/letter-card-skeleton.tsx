import { Skeleton } from '@nodus/ui/components/skeleton';

import { useIsMobile } from '../../../../shared/lib/use-mobile.js';

/** Скелет карточки письма зеркалит её анатомию (#55): на мобильном — одна
 *  колонка с полосой вкладок и полями, на десктопе — колонка данных `dataW`
 *  и область документа без скачка границы при подстановке данных. */
export function LetterCardSkeleton({ dataW }: { dataW: number }) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-4 border-b border-border px-4">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-12" />
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-hidden p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-full rounded-lg" />
          ))}
          <Skeleton className="h-14 w-full rounded-xl" />
        </div>
        <div className="flex h-16 shrink-0 items-center gap-2 border-t border-border px-4">
          <Skeleton className="h-10 flex-1 rounded-lg" />
          <Skeleton className="size-10 shrink-0 rounded-lg" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-5">
        <Skeleton className="h-8 w-44 rounded-lg" />
        <Skeleton className="ml-auto h-4 w-28" />
        <Skeleton className="h-6 w-28" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          className="@container content-fade flex min-h-0 shrink-0 flex-col border-r border-border"
          style={{ width: dataW }}
        >
          <div className="min-h-0 flex-1 overflow-hidden p-6">
            <div className="mx-auto mt-5 grid w-full max-w-4xl grid-cols-2 gap-x-12 gap-y-3 @min-[55rem]:max-w-6xl">
              {Array.from({ length: 10 }, (_, i) => (
                <Skeleton key={i} className="h-7 w-full" />
              ))}
            </div>
            <div className="mx-auto mt-8 flex w-full max-w-4xl gap-3 @min-[55rem]:max-w-6xl">
              <Skeleton className="h-12 w-64" />
              <Skeleton className="h-12 w-64" />
            </div>
          </div>
          <div className="flex h-16 shrink-0 items-center gap-2 border-t border-border px-5">
            <Skeleton className="h-8 w-44" />
          </div>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
          <div className="flex h-10 items-center gap-4 border-b border-border px-4">
            <Skeleton className="h-4 w-14" />
            <Skeleton className="h-4 w-12" />
          </div>
          <div className="content-fade p-6">
            <Skeleton className="mx-auto h-[28rem] w-full max-w-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
