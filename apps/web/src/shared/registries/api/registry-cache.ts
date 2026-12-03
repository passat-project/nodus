import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { ListResult, Registry, RegistryRow } from '@nodus/contracts';

/** Снимок кэша списка реестров для оптимистичного отката (I4). */
export type RegistryListEntry = [readonly unknown[], Registry[] | undefined];
/** Снимок кэша страниц строк реестра для оптимистичного отката (I4). */
export type RowPagesEntry = [readonly unknown[], InfiniteData<ListResult<RegistryRow>> | undefined];

/** Снимает снимок списков и карточки реестра и применяет оптимистичный патч. */
export function patchRegistryCaches(
  queryClient: QueryClient,
  listPrefix: readonly unknown[],
  detailKey: readonly unknown[],
  id: string,
  updater: (reg: Registry) => Registry,
) {
  const prevLists = queryClient.getQueriesData<Registry[]>({
    queryKey: listPrefix,
  }) as RegistryListEntry[];
  const prevDetail = queryClient.getQueryData<Registry>(detailKey);
  for (const [key, list] of prevLists) {
    if (!list) continue;
    queryClient.setQueryData(
      key,
      list.map((r) => (r.id === id ? updater(r) : r)),
    );
  }
  if (prevDetail) queryClient.setQueryData(detailKey, updater(prevDetail));
  return { prevLists, prevDetail, detailKey };
}

/** Откатывает оптимистичный патч реестра при ошибке мутации. */
export function rollbackRegistryCaches(
  queryClient: QueryClient,
  ctx?: { prevLists: RegistryListEntry[]; prevDetail?: Registry; detailKey: readonly unknown[] },
) {
  if (!ctx) return;
  for (const [key, data] of ctx.prevLists) queryClient.setQueryData(key, data);
  queryClient.setQueryData(ctx.detailKey, ctx.prevDetail);
}

/** Снимает снимок страниц строк реестра и применяет оптимистичный патч. */
export function patchRowPages(
  queryClient: QueryClient,
  rowsRootKey: readonly unknown[],
  updater: (page: ListResult<RegistryRow>) => ListResult<RegistryRow>,
): RowPagesEntry[] {
  const prev = queryClient.getQueriesData<InfiniteData<ListResult<RegistryRow>>>({
    queryKey: rowsRootKey,
  }) as RowPagesEntry[];
  for (const [key, data] of prev) {
    if (!data) continue;
    queryClient.setQueryData<InfiniteData<ListResult<RegistryRow>>>(key, {
      ...data,
      pages: data.pages.map(updater),
    });
  }
  return prev;
}
