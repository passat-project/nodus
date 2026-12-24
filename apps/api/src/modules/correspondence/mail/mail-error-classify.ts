/** Сетевые и инфраструктурные коды ошибок, при которых сдвигать курсор IMAP нельзя. */
const INFRA_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'EAI_AGAIN',
  'ECONNABORTED',
  'ESOCKET',
  'NoConnection',
  'ConnectionNotAvailable',
  'P1000',
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2028',
  'P2034',
  '40P01',
  '40001',
  '55P03',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

/** Определяет инфраструктурный сбой (IMAP/сеть/MinIO/PostgreSQL/таймаут),
 *  при котором письмо нельзя считать проблемным и нельзя сдвигать курсор. */
export function isInfrastructureMailError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const err = error as {
    code?: unknown;
    name?: unknown;
    statusCode?: unknown;
    $metadata?: { httpStatusCode?: unknown };
    authenticationFailed?: unknown;
    cause?: unknown;
  };
  if (err.authenticationFailed === true) return true;
  if (typeof err.code === 'string') {
    if (
      INFRA_ERROR_CODES.has(err.code) ||
      err.code.startsWith('UND_ERR_') ||
      err.code.startsWith('08')
    ) {
      return true;
    }
  }
  if (typeof err.name === 'string') {
    if (
      err.name === 'PrismaClientInitializationError' ||
      err.name === 'PrismaClientRustPanicError' ||
      err.name === 'TimeoutError' ||
      err.name === 'AbortError' ||
      err.name === 'ServiceUnavailable' ||
      err.name === 'NetworkingError'
    ) {
      return true;
    }
  }
  const httpStatus =
    typeof err.statusCode === 'number'
      ? err.statusCode
      : typeof err.$metadata?.httpStatusCode === 'number'
        ? err.$metadata.httpStatusCode
        : null;
  if (httpStatus !== null && httpStatus >= 500) return true;
  if (err.cause && err.cause !== error && isInfrastructureMailError(err.cause)) return true;
  return false;
}
