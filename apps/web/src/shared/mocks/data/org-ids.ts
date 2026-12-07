/** Демо-id управленческих подразделений (#84, #1060). Люди — `users.ts`,
 *  сами подразделения и сборка дерева — `departments.ts` (без циклов импортов). */
const did = (n: number): string => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const departmentIds = {
  /** Компания → [Проектное → BIM-отдел, Административное]. */
  company: did(1),
  project: did(2),
  bim: did(3),
  admin: did(4),
};
