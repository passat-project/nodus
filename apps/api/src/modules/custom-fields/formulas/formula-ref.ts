import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import type { FormulaContextCache, FormulaContextService } from './formula-context.service.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** UUID-форма цели: мусор в старых значениях не должен ронять Prisma
 *  (500/«ядовитая ячейка») — такой источник просто недоступен. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Цель атрибута-ссылки (#632, Р7 г): только своё дерево и не конфиденциальные;
 *  письмо/контрагент источниками атрибутов V1 не являются (O5). */
export async function resolveRefSource(
  host: FormulaRecordData,
  number: number,
  snapshot: FormulaRegistrySnapshot,
  tx: TransactionClient | undefined,
  cache: FormulaContextCache,
  context: Pick<FormulaContextService, 'record'>,
  actor?: ProjectActor,
): Promise<FormulaRecordData | null> {
  const definition = snapshot.byNumber.get(number);
  if (!definition) return null;
  const raw = host.values[definition.id];
  if (raw === undefined || raw === null || Array.isArray(raw) || typeof raw === 'object') {
    return null;
  }
  const targetId = String(raw);
  if (!UUID_RE.test(targetId)) return null;
  switch (definition.type) {
    case 'task':
    case 'node':
    case 'project': {
      const hostProject = host.kind === 'project' ? host.id : host.projectId;
      // Без проекта «своё дерево» не определено: без актора такую ссылку не
      // резолвим вовсе, с актором — решает видимость цели (Р7).
      if (hostProject === null && !actor) return null;
      const target = await context.record(definition.type, targetId, actor, tx, cache);
      // SEC-08: без актора (общий пересчёт) задачи ограниченных типов не должны
      // утекать в общевидимые ячейки через ref_field. Папки внутри того же
      // закрытого проекта доступны своему проекту (BIZ-12), кроме писем.
      const sameSecretNode =
        target !== null &&
        target.kind === 'node' &&
        hostProject !== null &&
        hostProject === target.projectId &&
        host.kind !== 'letter';
      if (!target || (target.confidential && !sameSecretNode) || (!actor && target.restricted)) {
        return null;
      }
      // Цель обязана быть в проекте хоста (Р7 г) — если у хоста есть проект.
      // Строка реестра без проекта с актором читает видимую ему цель.
      if (hostProject !== null && (target.projectId ?? null) !== hostProject) return null;
      if (
        hostProject === null &&
        host.kind !== 'registry_row' &&
        (target.projectId ?? null) !== null
      ) {
        return null;
      }
      // Секретный проект цели: внутри того же секретного проекта задача/папка/строка
      // вправе читать ссылки на сущности своего проекта (BIZ-12); для писем и
      // внешних хостов секретный проект по-прежнему закрыт.
      if (target.kind !== 'project' && target.projectId) {
        const project = await context.record('project', target.projectId, actor, tx, cache);
        const sameSecretProject =
          hostProject !== null && hostProject === target.projectId && host.kind !== 'letter';
        if (!project || (project.confidential && !sameSecretProject)) return null;
      }
      return target;
    }
    case 'registry_row': {
      // Строка реестра по ссылке (#636, #557): общепортальная строка (`projectId === null`)
      // доступна из любого проекта; проектная — только своего проекта (или с актором),
      // причём без актора (фоновый пересчёт) секретный проект цели закрыт (SEC-1),
      // а `refHost` позволяет прочесть собственную строку задачи/папки в открытом реестре.
      const refHost = actor
        ? undefined
        : {
            kind: host.kind,
            id: host.id,
            projectId: host.projectId,
            nodeId: host.nodeId,
          };
      const target = await context.record(
        'registry_row',
        targetId,
        actor,
        tx,
        cache,
        false,
        refHost,
      );
      if (!target) return null;
      const hostProject = host.kind === 'project' ? host.id : host.projectId;
      if (target.projectId !== null && target.projectId !== hostProject && !actor) {
        return null;
      }
      if (target.projectId !== null) {
        const project = await context.record('project', target.projectId, actor, tx, cache);
        // Внутри того же секретного проекта задача/папка вправе материализовать ссылку
        // на собственную строку реестра (симметрия с веткой `task`/`node`, #557).
        const sameSecretProject =
          hostProject !== null && hostProject === target.projectId && host.kind !== 'letter';
        if (!project || (!actor && project.confidential && !sameSecretProject)) return null;
      }
      return target;
    }
    default:
      return null;
  }
}
