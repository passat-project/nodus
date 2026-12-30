import type { GoldenCase } from '../golden-set.types.js';
import { ADMIN_CASES_1 } from './admin-cases-1.js';
import { ADMIN_CASES_2 } from './admin-cases-2.js';
import { BATCH_927_CASES } from './batch-927.js';
import { BATCH_928_CASES } from './batch-928.js';
import { BATCH_929_CASES } from './batch-929.js';
import { BATCH_930_CASES } from './batch-930.js';
import { BATCH_931_CASES } from './batch-931.js';
import { BATCH_932_CASES } from './batch-932.js';
import { BATCH_1209_CASES } from './batch-1209.js';
import { BATCH_1246_CASES } from './batch-1246.js';
import { BATCH_1277_CASES } from './batch-1277.js';
import { BATCH_1855_CASES } from './batch-1855.js';
import { EMPLOYEE_CASES_1 } from './employee-cases-1.js';
import { EMPLOYEE_CASES_2 } from './employee-cases-2.js';
import { GIP_CASES_1 } from './gip-cases-1.js';
import { GIP_CASES_2 } from './gip-cases-2.js';
import { SECRETARY_CASES_1 } from './secretary-cases-1.js';
import { SECRETARY_CASES_2 } from './secretary-cases-2.js';

/**
 * Исходные 100 запросов четырёх ролей — база до/после: на них измерен
 * baseline каталога `main` (до партий #927–#932), они же остаются в наборе.
 */
export const GOLDEN_BASE_SET: readonly GoldenCase[] = [
  ...GIP_CASES_1,
  ...GIP_CASES_2,
  ...SECRETARY_CASES_1,
  ...SECRETARY_CASES_2,
  ...ADMIN_CASES_1,
  ...ADMIN_CASES_2,
  ...EMPLOYEE_CASES_1,
  ...EMPLOYEE_CASES_2,
];

/** Золотой набор #926: исходные кейсы + партии инструментов #927–#932 (150). */
export const GOLDEN_SET: readonly GoldenCase[] = [
  ...GOLDEN_BASE_SET,
  ...BATCH_927_CASES,
  ...BATCH_928_CASES,
  ...BATCH_929_CASES,
  ...BATCH_930_CASES,
  ...BATCH_931_CASES,
  ...BATCH_932_CASES,
  ...BATCH_1246_CASES,
  ...BATCH_1277_CASES,
  ...BATCH_1209_CASES,
  ...BATCH_1855_CASES,
];
