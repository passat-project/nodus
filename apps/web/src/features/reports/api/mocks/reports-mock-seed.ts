import {
  SYSTEM_REPORT_TEMPLATES,
  type DashboardDocumentV2,
  type ReportFolderSection,
  type ReportShareRule,
  type ReportSummary,
} from '@nodus/contracts';

import { userIds } from '../../../../shared/mocks/data/users.js';
import { DEMO_CORP_PHOTO_1, buildAdventDemoDocument } from './reports-mock-docs.js';

export { DEMO_CORP_PHOTO_1 };

export interface MockFolderRecord {
  id: string;
  section: ReportFolderSection;
  ownerId: string | null;
  parentId: string | null;
  name: string;
  sortOrder: number;
}

export interface MockReportRecord {
  base: Omit<ReportSummary, 'isFavorite' | 'sharedWithMe' | 'canEdit' | 'canShare' | 'canDelete'>;
  revision: number;
  document: DashboardDocumentV2;
  shares: ReportShareRule[];
}

export const FOLDER_IDS = {
  management: '00000000-0000-4000-8000-00000000f001',
  projects: '00000000-0000-4000-8000-00000000f002',
  projectsSub: '00000000-0000-4000-8000-00000000f005',
  corporate: '00000000-0000-4000-8000-00000000f003',
  myDrafts: '00000000-0000-4000-8000-00000000f004',
};

export const DEMO_REPORT_IDS = {
  laborOvertime: '00000000-0000-4000-8000-00000000a001',
  correspondence: '00000000-0000-4000-8000-00000000a002',
  adventGallery: '00000000-0000-4000-8000-00000000a003',
  myFocus: '00000000-0000-4000-8000-00000000a004',
  sharedWithMe: '00000000-0000-4000-8000-00000000a005',
  tplContract: '00000000-0000-4000-8000-00000000b001',
  tplPortfolio: '00000000-0000-4000-8000-00000000b002',
  tplPersonalLabor: '00000000-0000-4000-8000-00000000b003',
};

/** Создаёт начальное состояние демо-папок, 5 системных шаблонов и отчётов для MSW (#1466, #1843). */
export function buildInitialMockReportsState(): {
  folders: MockFolderRecord[];
  reports: MockReportRecord[];
  favorites: Set<string>;
} {
  const now = new Date().toISOString();
  const tplPersonalLabor = SYSTEM_REPORT_TEMPLATES[0]!;
  const tplContract = SYSTEM_REPORT_TEMPLATES[1]!;
  const tplPortfolio = SYSTEM_REPORT_TEMPLATES[2]!;
  const tplLabor = SYSTEM_REPORT_TEMPLATES[3]!;
  const tplCorr = SYSTEM_REPORT_TEMPLATES[4]!;

  const folders: MockFolderRecord[] = [
    {
      id: FOLDER_IDS.management,
      section: 'shared',
      ownerId: null,
      parentId: null,
      name: 'Руководство',
      sortOrder: 0,
    },
    {
      id: FOLDER_IDS.projects,
      section: 'shared',
      ownerId: null,
      parentId: null,
      name: 'Проектный офис',
      sortOrder: 1,
    },
    {
      id: FOLDER_IDS.projectsSub,
      section: 'shared',
      ownerId: null,
      parentId: FOLDER_IDS.projects,
      name: 'Объекты 2026',
      sortOrder: 0,
    },
    {
      id: FOLDER_IDS.corporate,
      section: 'shared',
      ownerId: null,
      parentId: null,
      name: 'Корпоративная жизнь',
      sortOrder: 2,
    },
    {
      id: FOLDER_IDS.myDrafts,
      section: 'personal',
      ownerId: userIds.klimovich,
      parentId: null,
      name: 'Рабочие сводки',
      sortOrder: 0,
    },
  ];

  const adventDoc = buildAdventDemoDocument();

  const reports: MockReportRecord[] = [
    {
      base: {
        id: DEMO_REPORT_IDS.laborOvertime,
        section: 'shared',
        scopeKind: 'company',
        projectId: null,
        portfolioId: null,
        folderId: FOLDER_IDS.management,
        ownerId: userIds.klimovich,
        title: tplLabor.title,
        description: tplLabor.description,
        icon: tplLabor.icon,
        isSystem: true,
        updatedAt: now,
      },
      revision: 1,
      document: tplLabor.document(),
      shares: [{ subjectKind: 'all', subjectId: null, level: 'view' }],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.correspondence,
        section: 'shared',
        scopeKind: 'company',
        projectId: null,
        portfolioId: null,
        folderId: FOLDER_IDS.management,
        ownerId: userIds.klimovich,
        title: tplCorr.title,
        description: tplCorr.description,
        icon: tplCorr.icon,
        isSystem: true,
        updatedAt: now,
      },
      revision: 1,
      document: tplCorr.document(),
      shares: [{ subjectKind: 'all', subjectId: null, level: 'view' }],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.adventGallery,
        section: 'shared',
        scopeKind: 'company',
        projectId: null,
        portfolioId: null,
        folderId: FOLDER_IDS.corporate,
        ownerId: userIds.klimovich,
        title: 'Адвент-календарь и фотогалерея',
        description: 'Витрина медиа-виджетов: ежедневная открытка по ссылке и фото с корпоратива',
        icon: 'sparkles',
        isSystem: false,
        updatedAt: now,
      },
      revision: 1,
      document: adventDoc,
      shares: [{ subjectKind: 'all', subjectId: null, level: 'view' }],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.myFocus,
        section: 'personal',
        scopeKind: 'personal',
        projectId: null,
        portfolioId: null,
        folderId: null,
        ownerId: userIds.klimovich,
        title: tplPersonalLabor.title,
        description: tplPersonalLabor.description,
        icon: tplPersonalLabor.icon,
        isSystem: false,
        updatedAt: now,
      },
      revision: 1,
      document: tplPersonalLabor.document(),
      shares: [],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.sharedWithMe,
        section: 'personal',
        scopeKind: 'portfolio',
        projectId: null,
        portfolioId: null,
        folderId: null,
        ownerId: userIds.klevantovich,
        title: 'Портфель жилых объектов (от ГИПа)',
        description: 'Коллега поделился этим личным отчётом для просмотра',
        icon: 'folder',
        isSystem: false,
        updatedAt: now,
      },
      revision: 1,
      document: tplPortfolio.document(),
      shares: [
        {
          subjectKind: 'user',
          subjectId: userIds.klimovich,
          subjectLabel: 'М. Климович',
          level: 'view',
        },
      ],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.tplPersonalLabor,
        section: 'templates',
        scopeKind: 'personal',
        projectId: null,
        portfolioId: null,
        folderId: null,
        ownerId: null,
        title: tplPersonalLabor.title,
        description: tplPersonalLabor.description,
        icon: tplPersonalLabor.icon,
        isSystem: true,
        updatedAt: now,
      },
      revision: 1,
      document: tplPersonalLabor.document(),
      shares: [],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.tplContract,
        section: 'templates',
        scopeKind: 'project',
        projectId: null,
        portfolioId: null,
        folderId: null,
        ownerId: null,
        title: tplContract.title,
        description: tplContract.description,
        icon: tplContract.icon,
        isSystem: true,
        updatedAt: now,
      },
      revision: 1,
      document: tplContract.document(),
      shares: [],
    },
    {
      base: {
        id: DEMO_REPORT_IDS.tplPortfolio,
        section: 'templates',
        scopeKind: 'portfolio',
        projectId: null,
        portfolioId: null,
        folderId: null,
        ownerId: null,
        title: tplPortfolio.title,
        description: tplPortfolio.description,
        icon: tplPortfolio.icon,
        isSystem: true,
        updatedAt: now,
      },
      revision: 1,
      document: tplPortfolio.document(),
      shares: [],
    },
  ];

  return { folders, reports, favorites: new Set([DEMO_REPORT_IDS.laborOvertime]) };
}
