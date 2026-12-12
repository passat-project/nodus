import {
  SYSTEM_REPORT_TEMPLATES,
  type DashboardDocumentV2,
  type ReportFolderSection,
  type ReportShareRule,
  type ReportSummary,
} from '@nodus/contracts';

import { userIds } from '../../../../shared/mocks/data/users.js';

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
};

export const DEMO_CORP_PHOTO_1 = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500"><defs><linearGradient id="p1" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#312e81"/><stop offset="100%" stop-color="#1e40af"/></linearGradient></defs><rect width="800" height="500" fill="url(#p1)"/><circle cx="670" cy="110" r="90" fill="#818cf8" fill-opacity="0.22"/><text x="400" y="220" fill="#ffffff" font-family="sans-serif" font-size="34" font-weight="700" text-anchor="middle">Корпоратив 2026</text><text x="400" y="268" fill="#c7d2fe" font-family="sans-serif" font-size="22" text-anchor="middle">Команда ГИПов на награждении</text></svg>',
)}`;

const DEMO_CORP_PHOTO_2 = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500"><defs><linearGradient id="p2" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#065f46"/><stop offset="100%" stop-color="#0f766e"/></linearGradient></defs><rect width="800" height="500" fill="url(#p2)"/><circle cx="140" cy="100" r="85" fill="#34d399" fill-opacity="0.22"/><text x="400" y="220" fill="#ffffff" font-family="sans-serif" font-size="34" font-weight="700" text-anchor="middle">ЖК «Северный берег»</text><text x="400" y="268" fill="#a7f3d0" font-family="sans-serif" font-size="22" text-anchor="middle">Выезд архитектурного отдела</text></svg>',
)}`;

const DEMO_CORP_PHOTO_3 = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500"><defs><linearGradient id="p3" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7c2d12"/><stop offset="100%" stop-color="#b45309"/></linearGradient></defs><rect width="800" height="500" fill="url(#p3)"/><circle cx="640" cy="370" r="105" fill="#fbbf24" fill-opacity="0.2"/><text x="400" y="220" fill="#ffffff" font-family="sans-serif" font-size="34" font-weight="700" text-anchor="middle">День проектировщика</text><text x="400" y="268" fill="#fde68a" font-family="sans-serif" font-size="22" text-anchor="middle">Офис Минск · Итоги квартала</text></svg>',
)}`;

const DEMO_ADVENT_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="360" viewBox="0 0 960 360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#16233a"/><stop offset="55%" stop-color="#1e40af"/><stop offset="100%" stop-color="#0f766e"/></linearGradient></defs><rect width="960" height="360" fill="url(#g)"/><circle cx="840" cy="80" r="100" fill="#fbbf24" fill-opacity="0.16"/><circle cx="140" cy="290" r="78" fill="#38bdf8" fill-opacity="0.14"/><text x="480" y="112" fill="#fde68a" font-family="sans-serif" font-size="18" font-weight="600" letter-spacing="2" text-anchor="middle">АДВЕНТ-КАЛЕНДАРЬ · 12 ДЕКАБРЯ</text><text x="480" y="176" fill="#ffffff" font-family="sans-serif" font-size="38" font-weight="700" text-anchor="middle">День проектного вдохновения</text><text x="480" y="226" fill="#dbeafe" font-family="sans-serif" font-size="18" text-anchor="middle">Открытка по внешней ссылке обновляется автоматически каждый день (_d=YYYY-MM-DD)</text></svg>',
)}`;

/** Создаёт начальное состояние демо-папок, 4 системных шаблонов и отчётов для MSW (#1466). */
export function buildInitialMockReportsState(): {
  folders: MockFolderRecord[];
  reports: MockReportRecord[];
  favorites: Set<string>;
} {
  const now = new Date().toISOString();
  const tplContract = SYSTEM_REPORT_TEMPLATES[0]!;
  const tplPortfolio = SYSTEM_REPORT_TEMPLATES[1]!;
  const tplLabor = SYSTEM_REPORT_TEMPLATES[2]!;
  const tplCorr = SYSTEM_REPORT_TEMPLATES[3]!;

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

  const adventDoc: DashboardDocumentV2 = {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'standard' },
    defaults: { period: '30d' },
    globalFilters: [],
    pages: [
      {
        id: 'main',
        title: 'Основная',
        widgets: [
          {
            id: 'adv-banner',
            kind: 'media',
            title: 'Адвент-календарь декабря',
            subtitle: 'Ежедневная открытка по внешней ссылке без кэширования',
            layout: { x: 0, y: 0, w: 12, h: 5 },
            displayMode: 'single',
            fit: 'cover',
            autoPlaySeconds: 0,
            items: [
              {
                id: 'adv-1',
                source: 'url',
                url: DEMO_ADVENT_SVG,
                cacheBustDaily: true,
                caption: 'Нажмите на открытку, чтобы открыть на весь экран',
              },
            ],
          },
          {
            id: 'corp-gallery',
            kind: 'media',
            title: 'Фотогалерея корпоратива',
            subtitle: 'Фото из хранилища портала — нажмите на любой кадр для лайтбокса',
            layout: { x: 0, y: 5, w: 12, h: 5 },
            displayMode: 'grid',
            fit: 'cover',
            autoPlaySeconds: 0,
            items: [
              {
                id: 'cg-1',
                source: 'url',
                url: DEMO_CORP_PHOTO_1,
                cacheBustDaily: false,
                caption: 'Команда ГИПов на награждении',
              },
              {
                id: 'cg-2',
                source: 'url',
                url: DEMO_CORP_PHOTO_2,
                cacheBustDaily: false,
                caption: 'Выезд на ЖК «Северный берег»',
              },
              {
                id: 'cg-3',
                source: 'url',
                url: DEMO_CORP_PHOTO_3,
                cacheBustDaily: false,
                caption: 'День проектировщика в Минске',
              },
            ],
          },
        ],
      },
    ],
  };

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
        scopeKind: 'company',
        projectId: null,
        portfolioId: null,
        folderId: FOLDER_IDS.myDrafts,
        ownerId: userIds.klimovich,
        title: 'Мой контроль сроков и нагрузки',
        description: 'Личная сводка по задачам и трудозатратам',
        icon: 'chart',
        isSystem: false,
        updatedAt: now,
      },
      revision: 1,
      document: tplPortfolio.document(),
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
