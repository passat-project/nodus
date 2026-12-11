import { useCallback, useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Permission } from '@nodus/contracts';

import { useProcessTypes } from '../features/automation/api/automation-api.js';
import { ProcessTypeSettingsDialog } from '../features/automation/components/processes/process-type-settings-dialog.js';
import { ProjectTypeSettingsDialog } from '../features/projects/components/project-type-settings-dialog.js';
import { NodeKindSettingsDialog } from '../features/projects/node-kinds/components/node-kind-settings-dialog.js';
import { useNodeKinds } from '../shared/api/node-kinds.js';
import { useProjectTypes } from '../shared/api/projects-list.js';
import { useAuthStore } from '../shared/auth-store.js';
import { useTypeSettingsStore, type TypeSettingsTarget } from '../shared/ui/type-settings-store.js';
import { parseCardStack, serializeCardStack } from './shell/card-stack.js';

/** Закрывает карточку сущности из стека URL после её архивации в окне настроек. */
function useDropCard() {
  const navigate = useNavigate();
  return useCallback(
    (drop: { kind: string; id: string }) => {
      void navigate({
        to: '.',
        replace: true,
        search: (prev) => {
          const rest = parseCardStack(prev.cards).filter(
            (ref) => !(ref.kind === drop.kind && ref.id === drop.id),
          );
          return { ...prev, cards: serializeCardStack(rest) };
        },
      });
    },
    [navigate],
  );
}

/**
 * Окно настроек типа — лёгкий резидентный хост шелла (#857, #1431).
 * Вынесен из `automation-hosts.tsx`, чтобы AppShell не затягивал в стартовый
 * бандл `@xyflow/react` и тяжёлые экраны конструктора маршрутов.
 */
export function TypeSettingsHost() {
  const target = useTypeSettingsStore((s) => s.target);
  // Пока окно настроек закрыто, списки типов не запрашиваем (аудит PERF-15).
  if (!target) return null;
  return <TypeSettingsDialogBody target={target} />;
}

/** Содержимое окна настроек типа: монтируется и грузит списки только при открытии окна. */
function TypeSettingsDialogBody({ target }: { target: TypeSettingsTarget }) {
  const dropCard = useDropCard();
  // Селектор возвращает ссылку из стора без создания нового `[]` на каждом рендере (PERF-07).
  const canSetup =
    useAuthStore((s) => s.user?.permissions)?.includes(Permission.PROJECT_SETUP_MANAGE) ?? false;

  const process = useProcessTypes('include');
  const projects = useProjectTypes(true);
  const kinds = useNodeKinds();
  const processType =
    target.kind === 'process-type'
      ? process.data?.find((entry) => entry.id === target.id)
      : undefined;
  const projectType =
    target.kind === 'project-type'
      ? projects.data?.find((entry) => entry.id === target.id)
      : undefined;
  const kind =
    target.kind === 'node-kind' ? kinds.data?.find((entry) => entry.id === target.id) : undefined;
  // Сущность окна пропала, пока оно было открыто (архив из другого окна) — закрываем.
  const missing =
    !processType &&
    !projectType &&
    !kind &&
    !process.isLoading &&
    !projects.isLoading &&
    !kinds.isLoading;
  useEffect(() => {
    if (missing) useTypeSettingsStore.getState().closeSettings();
  }, [missing]);

  const archived = (id: string) => {
    useTypeSettingsStore.getState().closeSettings();
    dropCard({ kind: target.kind, id });
  };
  const close = () => useTypeSettingsStore.getState().closeSettings();

  return (
    <>
      {processType ? (
        <ProcessTypeSettingsDialog
          type={processType}
          onClose={close}
          onArchived={() => archived(processType.id)}
        />
      ) : null}
      {projectType ? (
        <ProjectTypeSettingsDialog
          type={projectType}
          canSetup={canSetup}
          onClose={close}
          onArchived={() => archived(projectType.id)}
        />
      ) : null}
      {kind ? (
        <NodeKindSettingsDialog
          kind={kind}
          canSetup={canSetup}
          onClose={close}
          onArchived={() => archived(kind.id)}
        />
      ) : null}
    </>
  );
}
