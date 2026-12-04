import type { Logger } from '@nestjs/common';

import { withSavepoint } from '../../core/database/savepoint.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { ProjectValuesWriter } from './project-values.writer.js';

/**
 * Вычисляет и материализует формулы привязки (`field_bindings.default_formula`)
 * для проекта или папки структуры внутри SAVEPOINT (BIZ-08).
 */
export async function materializeProjectHostBindings(args: {
  tx: TransactionClient;
  cells: FormulaCells;
  writer: ProjectValuesWriter;
  hostKind: 'project' | 'node';
  projectId: string;
  hostId: string;
  actorId: string | null;
  placeId?: string | null;
  includeActor?: boolean;
  log?: Pick<Logger, 'warn'> | { debug: (...a: unknown[]) => void };
}): Promise<void> {
  const { tx, cells, writer, hostKind, projectId, hostId, actorId, placeId, includeActor, log } =
    args;
  if (!cells.computeBindingValues) return;
  const computed = await cells.computeBindingValues(tx, hostKind, hostId, {
    ...(placeId !== undefined ? { placeId } : {}),
  });
  if (computed.changedFields.length === 0) return;
  for (const fieldId of computed.changedFields) {
    try {
      await withSavepoint(tx, `pbf_${fieldId.slice(0, 8)}`, async () => {
        if (hostKind === 'project') {
          await writer.writeProject(
            tx,
            actorId,
            projectId,
            fieldId,
            computed.values[fieldId] ?? null,
          );
        } else {
          await writer.writeNode(
            tx,
            actorId,
            projectId,
            hostId,
            fieldId,
            computed.values[fieldId] ?? null,
            { includeActor: includeActor === true },
          );
        }
      });
    } catch (error) {
      if (log && 'debug' in log) {
        log.debug(
          {
            hostKind,
            hostId,
            fieldId,
            error: error instanceof Error ? error.message : String(error),
          },
          'Формула привязки проекта/папки не записана',
        );
      }
    }
  }
}
