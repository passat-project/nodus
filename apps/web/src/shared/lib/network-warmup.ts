type NetworkInformation = { saveData?: boolean; effectiveType?: string };
const slowNetworks = new Set(['slow-2g', '2g']);

/** Не занимаем канал фоновыми запросами при экономии трафика или на 2G. */
export function networkAllowsWarmup(connection: NetworkInformation | undefined): boolean {
  return !(connection?.saveData || slowNetworks.has(connection?.effectiveType ?? ''));
}

export function browserAllowsWarmup(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    networkAllowsWarmup((navigator as Navigator & { connection?: NetworkInformation }).connection)
  );
}
