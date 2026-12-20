import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type {
  AppSettings,
  Bookmark,
  LibraryFolder,
  LibraryScanResult,
  PageAnnotations,
  ScoreFilter,
  ScoreMetadataPatch,
  ScoreRecord,
  Setlist,
  SetlistItem,
} from '../../../src/types';
import { createSamplePdfBytes, sha256HexSync } from './pdfFixtures';

export const SONERNA_ROOT_PATH = 'C:\\Users\\Test\\Documents\\Noter\\Sönerna';

export interface VirtualTree {
  rootPath: string;
  /** Map of relative POSIX-style paths (e.g. `_Dryckesvisor/Dryckesvisor/Helan_går!.pdf`) to file bytes. */
  files: Map<string, Uint8Array>;
}

export interface SubfolderInspection {
  name: string;
  path: string;
  pdfCount: number;
}

export interface FolderInspectionResult {
  folderPath: string;
  folderName: string;
  hasPdfSubfolders: boolean;
  subfolderCount: number;
  subfolders: SubfolderInspection[];
  rootPdfCount: number;
  totalPdfCount: number;
}

export type FolderSyncMode = 'single' | 'subfolder' | 'direct';

export interface FolderLinkedSetlist extends Setlist {
  sourceFolderPath?: string | null;
  folderSyncMode?: FolderSyncMode | null;
  lastSyncedAt?: string | null;
}

export interface IpcCallRecord {
  cmd: string;
  args: unknown;
  options?: unknown;
}

export interface TauriIpcMockOptions {
  tree?: VirtualTree;
  rootPath?: string;
  virtualFiles?: Record<string, Uint8Array>;
  initialSettings?: Record<string, unknown>;
  initialFolders?: LibraryFolder[];
  initialScores?: ScoreRecord[];
  initialSetlists?: FolderLinkedSetlist[];
  initialBookmarks?: Bookmark[];
  initialAnnotations?: PageAnnotations[];
  selectedLibraryFolderPath?: string | null;
  selectedPlaylistFolderPath?: string | null;
  selectedBackupJson?: string | null;
  onInvoke?: (cmd: string, args: unknown) => Promise<unknown> | unknown;
}

export interface TauriIpcMockHandle {
  calls: IpcCallRecord[];
  getCalls: (cmd?: string) => IpcCallRecord[];
  clearCalls: () => void;
  addFile: (filePath: string, bytes: Uint8Array) => void;
  removeFile: (filePath: string) => void;
  setSelectedLibraryFolder: (folderPath: string | null) => void;
  setSelectedPlaylistFolder: (folderPath: string | null) => void;
  setSelectedBackupJson: (json: string | null) => void;
  getState: () => {
    settings: Record<string, unknown>;
    folders: LibraryFolder[];
    scores: ScoreRecord[];
    setlists: FolderLinkedSetlist[];
    bookmarks: Bookmark[];
    annotations: PageAnnotations[];
    exportedBackups: Array<{ defaultFilename: string; jsonContent: string }>;
    exportedPdfs: Array<{ defaultFilename: string; bytes: Uint8Array }>;
  };
  uninstall: () => void;
}

const DEFAULT_TOOL_STATE = {
  tool: 'highlighter',
  highlighterColor: '#f7c948',
  highlighterSize: 'm',
  highlighterOpacity: 0.48,
  penColor: '#d64545',
  penSize: 'm',
  penOpacity: 1,
  shapeType: 'slur',
  shapeColor: '#d64545',
  shapeSize: 'm',
  shapeOpacity: 1,
  stampType: 'breath',
  stampColor: '#d64545',
  stampSize: 'm',
  stampOpacity: 1,
  textColor: '#141416',
  textSize: 'm',
  textOpacity: 1,
};

const DEFAULT_LIBRARY_NAVIGATION = {
  activeTab: 'scores',
  selectedSetlistId: null,
  searchQuery: '',
  librarySort: { field: 'title', dir: 'asc' },
  libraryFilters: {
    favorites: false,
    recent: false,
    hasPitch: false,
    hasBpm: false,
    tags: [],
    folders: [],
  },
  setlistSort: { field: 'name', dir: 'asc' },
  setlistFilters: {
    source: 'all',
    emptiness: 'all',
  },
  setlistItemSort: { field: 'position', dir: 'asc' },
  setlistItemFilters: {
    favorites: false,
    hasPitch: false,
    hasBpm: false,
    tags: [],
  },
};

const DEFAULT_READER_PREFERENCES = {
  zoomScale: 1,
  halfPageMode: null,
};

const DEFAULT_ANNOTATION_PREFERENCES = {
  showAllAnnotations: true,
  activeLayerId: 'default',
  toolbarCollapsed: false,
};

const DEFAULT_METRONOME_PREFERENCES = {
  bpm: 100,
  timeSignature: '4/4',
  audible: false,
  volume: 0.7,
  collapsed: false,
};

const DEFAULT_PIANO_PREFERENCES = {
  startMidi: 36,
  volume: 0.75,
  hold: false,
  collapsed: false,
};

const BASE_DEFAULT_SETTINGS: Record<string, unknown> = {
  language: 'sv',
  noteNaming: 'auto',
  theme: 'dark',
  paperTint: 'none',
  referencePitchHz: 440,
  swipeEnabled: true,
  tapZonesEnabled: true,
  halfPageModeDefault: false,
  autoCropDefault: true,
  defaultVoiceProfile: 'bass',
  wakeLockEnabled: true,
  readingMode: 'page',
  twoFingerGesturesEnabled: true,
  annotationToolbarDock: 'top',
  annotationToolState: { ...DEFAULT_TOOL_STATE },
  libraryNavigation: { ...DEFAULT_LIBRARY_NAVIGATION },
  readerPreferences: { ...DEFAULT_READER_PREFERENCES },
  annotationPreferences: { ...DEFAULT_ANNOTATION_PREFERENCES },
  metronomePreferences: { ...DEFAULT_METRONOME_PREFERENCES },
  pianoPreferences: { ...DEFAULT_PIANO_PREFERENCES },
};

function mergeMockSettings(
  base: Record<string, unknown>,
  patch?: Record<string, unknown>,
): Record<string, unknown> {
  const src = patch ?? {};
  const baseLibNav = (base.libraryNavigation as Record<string, unknown> | undefined) ?? DEFAULT_LIBRARY_NAVIGATION;
  const srcLibNav = (src.libraryNavigation as Record<string, unknown> | undefined) ?? {};
  const mergedLibNav = {
    ...DEFAULT_LIBRARY_NAVIGATION,
    ...baseLibNav,
    ...srcLibNav,
    librarySort: {
      ...DEFAULT_LIBRARY_NAVIGATION.librarySort,
      ...((baseLibNav.librarySort as Record<string, unknown> | undefined) ?? {}),
      ...((srcLibNav.librarySort as Record<string, unknown> | undefined) ?? {}),
    },
    libraryFilters: {
      ...DEFAULT_LIBRARY_NAVIGATION.libraryFilters,
      ...((baseLibNav.libraryFilters as Record<string, unknown> | undefined) ?? {}),
      ...((srcLibNav.libraryFilters as Record<string, unknown> | undefined) ?? {}),
    },
    setlistSort: {
      ...DEFAULT_LIBRARY_NAVIGATION.setlistSort,
      ...((baseLibNav.setlistSort as Record<string, unknown> | undefined) ?? {}),
      ...((srcLibNav.setlistSort as Record<string, unknown> | undefined) ?? {}),
    },
    setlistFilters: {
      ...DEFAULT_LIBRARY_NAVIGATION.setlistFilters,
      ...((baseLibNav.setlistFilters as Record<string, unknown> | undefined) ?? {}),
      ...((srcLibNav.setlistFilters as Record<string, unknown> | undefined) ?? {}),
    },
    setlistItemSort: {
      ...DEFAULT_LIBRARY_NAVIGATION.setlistItemSort,
      ...((baseLibNav.setlistItemSort as Record<string, unknown> | undefined) ?? {}),
      ...((srcLibNav.setlistItemSort as Record<string, unknown> | undefined) ?? {}),
    },
    setlistItemFilters: {
      ...DEFAULT_LIBRARY_NAVIGATION.setlistItemFilters,
      ...((baseLibNav.setlistItemFilters as Record<string, unknown> | undefined) ?? {}),
      ...((srcLibNav.setlistItemFilters as Record<string, unknown> | undefined) ?? {}),
    },
  };
  return {
    ...base,
    ...src,
    annotationToolState: {
      ...DEFAULT_TOOL_STATE,
      ...((base.annotationToolState as Record<string, unknown> | undefined) ?? {}),
      ...((src.annotationToolState as Record<string, unknown> | undefined) ?? {}),
    },
    libraryNavigation: mergedLibNav,
    readerPreferences: {
      ...DEFAULT_READER_PREFERENCES,
      ...((base.readerPreferences as Record<string, unknown> | undefined) ?? {}),
      ...((src.readerPreferences as Record<string, unknown> | undefined) ?? {}),
    },
    annotationPreferences: {
      ...DEFAULT_ANNOTATION_PREFERENCES,
      ...((base.annotationPreferences as Record<string, unknown> | undefined) ?? {}),
      ...((src.annotationPreferences as Record<string, unknown> | undefined) ?? {}),
    },
    metronomePreferences: {
      ...DEFAULT_METRONOME_PREFERENCES,
      ...((base.metronomePreferences as Record<string, unknown> | undefined) ?? {}),
      ...((src.metronomePreferences as Record<string, unknown> | undefined) ?? {}),
    },
    pianoPreferences: {
      ...DEFAULT_PIANO_PREFERENCES,
      ...((base.pianoPreferences as Record<string, unknown> | undefined) ?? {}),
      ...((src.pianoPreferences as Record<string, unknown> | undefined) ?? {}),
    },
  };
}

const naturalCollator = new Intl.Collator('sv', {
  numeric: true,
  sensitivity: 'base',
});

export function naturalCompare(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

function normalizeSep(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
}

function normalizeKey(rawPath: string): string {
  return normalizeSep(rawPath).toLowerCase();
}

function joinWinPath(base: string, relPosix: string): string {
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanRel = relPosix.replace(/^[\\/]+/, '').replace(/\//g, '\\');
  return cleanRel ? `${cleanBase}\\${cleanRel}` : cleanBase;
}

function isInsideDir(candidate: string, dir: string): boolean {
  const c = normalizeKey(candidate);
  const d = normalizeKey(dir);
  return c === d || c.startsWith(`${d}/`);
}

function relativeToDir(candidate: string, dir: string): string | null {
  const cNorm = normalizeSep(candidate);
  const dNorm = normalizeSep(dir);
  const cKey = cNorm.toLowerCase();
  const dKey = dNorm.toLowerCase();
  if (!cKey.startsWith(`${dKey}/`)) {
    return null;
  }
  return cNorm.slice(dNorm.length + 1);
}

function leafName(rawPath: string): string {
  const norm = normalizeSep(rawPath);
  const parts = norm.split('/');
  return parts[parts.length - 1] || rawPath;
}

function isPdfBytes(filePath: string, bytes: Uint8Array): boolean {
  if (!filePath.toLowerCase().endsWith('.pdf')) {
    return false;
  }
  if (bytes.length < 5) {
    return false;
  }
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function deriveTitleFromFilename(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  const rawStem = (dotIdx > 0 ? filename.slice(0, dotIdx) : filename).trim();
  if (!rawStem) return 'Namnlös not';
  const hadSpaces = rawStem.includes(' ');
  let replaced = rawStem.replace(/_/g, ' ');
  if (!hadSpaces) {
    replaced = replaced.replace(/-/g, ' ');
  }
  const collapsed = replaced.replace(/\s+/g, ' ').trim();
  return collapsed || rawStem;
}

/**
 * Builds an in-memory virtual directory tree faithfully mirroring the `@Sönerna` reference folder
 * edge cases: root PDF, depth-3 and depth-4 nested PDFs, non-PDF files (`.mp3`, `.mscz`, `.mscz~`),
 * non-PDF-only dotfolders (`.mscbackup`), NFD-decomposed Swedish names, natural-sort numbering,
 * duplicate filenames with identical SHA-256, and renamed identical-SHA-256 pairs.
 */
export async function createSonernaVirtualTree(
  rootPath = SONERNA_ROOT_PATH,
): Promise<VirtualTree> {
  const files = new Map<string, Uint8Array>();

  const [
    arrakPdf,
    helanPdf,
    punschenPdf,
    lunkaPdf,
    julJulPdf,
    hundradeArPdf,
    ackAckPdf,
    inParadisumPdf,
    furuskogenPdf,
    brahmsPdf,
    varsangerPdf,
    love1Pdf,
    love2Pdf,
    love10Pdf,
    psalm24SharedPdf,
    dingDongPdf,
    staffansvisanPdf,
    gladSasomSharedPdf,
  ] = await Promise.all([
    createSamplePdfBytes(2, { title: 'Arrak eller död', seed: 'arrak-eller-dod' }),
    createSamplePdfBytes(1, { title: 'Helan går!', seed: 'helan-gar' }),
    createSamplePdfBytes(2, { title: 'Punschen kommer', seed: 'punschen-kommer' }),
    createSamplePdfBytes(2, { title: 'Så lunka vi så småningom', seed: 'sa-lunka-vi' }),
    createSamplePdfBytes(3, { title: 'Jul, jul, strålande jul', seed: 'jul-jul' }),
    createSamplePdfBytes(2, { title: 'Om ett hundrade år', seed: 'hundrade-ar' }),
    createSamplePdfBytes(1, { title: 'ack ack test', seed: 'ack-ack-test' }),
    createSamplePdfBytes(4, { title: 'In Paradisum', seed: 'in-paradisum' }),
    createSamplePdfBytes(3, { title: 'I furuskogen', seed: 'i-furuskogen' }),
    createSamplePdfBytes(2, { title: 'Brahms översättning', seed: 'brahms-oversattning' }),
    createSamplePdfBytes(2, { title: 'Vårsånger', seed: 'varsanger' }),
    createSamplePdfBytes(2, { title: '4 Songs of Love No. 1', seed: 'love-no-1' }),
    createSamplePdfBytes(2, { title: '4 Songs of Love No. 2', seed: 'love-no-2' }),
    createSamplePdfBytes(2, { title: '4 Songs of Love No. 10', seed: 'love-no-10' }),
    createSamplePdfBytes(2, { title: 'Psalm 24 --- Wennerberg', seed: 'psalm-24-wennerberg-shared' }),
    createSamplePdfBytes(2, { title: 'Ding Dong! Merrily on High', seed: 'ding-dong' }),
    createSamplePdfBytes(1, { title: 'Staffansvisan', seed: 'staffansvisan' }),
    createSamplePdfBytes(2, { title: 'Glad såsom fågeln', seed: 'glad-sasom-fageln-shared' }),
  ]);

  // Root-level PDF
  files.set('Arrak eller död.pdf', arrakPdf);

  // Depth-3 nested PDFs with 0 direct PDFs in _Dryckesvisor/
  files.set('_Dryckesvisor/Dryckesvisor/Helan_går!.pdf', helanPdf);
  files.set('_Dryckesvisor/Dryckesvisor/Punschen kommer.pdf', punschenPdf);
  files.set('_Dryckesvisor/Dryckesvisor/Så lunka vi så småningom.pdf', lunkaPdf);

  // Depth-2, 3, and 4 nested PDFs + non-PDF files + non-PDF-only dotfolder
  files.set('2024-12 Julprojekt/Jul, jul, strålande jul.pdf', julJulPdf);
  files.set('2024-12 Julprojekt/Om ett hundrade a\u030ar.pdf', hundradeArPdf);
  files.set('2024-12 Julprojekt/rehearsal_bass.mp3', new TextEncoder().encode('FAKE_MP3_DATA'));
  files.set('2024-12 Julprojekt/Scores/ack ack test.pdf', ackAckPdf);
  files.set('2024-12 Julprojekt/Scores/In Paradisum Galina Grigorjeva v1.pdf', inParadisumPdf);
  files.set(
    '2024-12 Julprojekt/Scores/I furuskogen - Peterson-Berger/I furuskogen - Peterson-Berger.pdf',
    furuskogenPdf,
  );
  files.set(
    '2024-12 Julprojekt/Scores/I furuskogen - Peterson-Berger/I furuskogen - Peterson-Berger.mscz',
    new TextEncoder().encode('FAKE_MSCZ_DATA'),
  );
  files.set(
    '2024-12 Julprojekt/Scores/.mscbackup/.hanjnal inspired.mscz~',
    new TextEncoder().encode('FAKE_MSCZ_BACKUP_DATA'),
  );

  // NFD decomposed Swedish filename
  files.set('2024-09 höstprojekt med vnk/Brahms o\u0308versa\u0308ttning.pdf', brahmsPdf);
  files.set('2024-09 höstprojekt med vnk/Vårsånger.pdf', varsangerPdf);

  // Natural sort sequence (No. 1, No. 2, No. 10)
  files.set('2025-03 Sånger från Norden/4 Songs of Love_ No. 1.pdf', love1Pdf);
  files.set('2025-03 Sånger från Norden/4 Songs of Love_ No. 2.pdf', love2Pdf);
  files.set('2025-03 Sånger från Norden/4 Songs of Love_ No. 10.pdf', love10Pdf);

  // Duplicate filename & identical SHA-256 across concert folders
  files.set('2025-12 julkonsert/Psalm 24 --- Wennerberg.pdf', psalm24SharedPdf);
  files.set('2026-12 julkonsert/Psalm 24 --- Wennerberg.pdf', new Uint8Array(psalm24SharedPdf));
  files.set('2026-12 julkonsert/Ding Dong! Merrily on High.pdf', dingDongPdf);
  files.set('2026-12 julkonsert/Staffansvisan.pdf', staffansvisanPdf);

  // Renamed files with identical SHA-256 across folders
  files.set('2024-04 Valborgskonsert/Glad såsom fågeln_Vårsång.pdf', gladSasomSharedPdf);
  files.set(
    '2025-04 Valborgskonsert/Vårsång (Glad såsom fågeln) --- Prins Gustaf.pdf',
    new Uint8Array(gladSasomSharedPdf),
  );

  return { rootPath, files };
}

/**
 * Optional helper to materialize a `VirtualTree` into a real temporary directory on disk.
 * Callers are responsible for invoking the returned `cleanup()` function in `afterEach`.
 */
export async function buildSonernaTempDir(
  tree?: VirtualTree,
  baseDir?: string,
): Promise<{ rootPath: string; cleanup: () => Promise<void> }> {
  const resolvedTree = tree ?? (await createSonernaVirtualTree());
  const parent = baseDir ?? tmpdir();
  const rootPath = await mkdtemp(path.join(parent, 'notlasare-sonerna-'));

  for (const [relPosix, bytes] of resolvedTree.files.entries()) {
    const absPath = path.join(rootPath, ...relPosix.split('/'));
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, bytes);
  }

  return {
    rootPath,
    cleanup: async () => {
      await rm(rootPath, { recursive: true, force: true });
    },
  };
}

/**
 * Installs a stateful Tauri IPC mock at `window.__TAURI_INTERNALS__` that records every
 * command invocation and faithfully models Notläsare's SQLite/filesystem contracts.
 */
export function installTauriIpcMock(
  options: TauriIpcMockOptions = {},
): TauriIpcMockHandle {
  const rootPath = options.rootPath ?? options.tree?.rootPath ?? SONERNA_ROOT_PATH;
  const virtualFileMap = new Map<string, { fullPath: string; bytes: Uint8Array }>();

  const putVirtualFile = (rawPath: string, bytes: Uint8Array) => {
    const isAbs = /^[a-zA-Z]:[\\/]/.test(rawPath) || rawPath.startsWith('/');
    const fullPath = isAbs ? rawPath : joinWinPath(rootPath, rawPath);
    virtualFileMap.set(normalizeKey(fullPath), { fullPath, bytes });
  };

  if (options.tree) {
    for (const [relPosix, bytes] of options.tree.files.entries()) {
      putVirtualFile(joinWinPath(options.tree.rootPath, relPosix), bytes);
    }
  }
  if (options.virtualFiles) {
    for (const [filePath, bytes] of Object.entries(options.virtualFiles)) {
      putVirtualFile(filePath, bytes);
    }
  }

  let settings: Record<string, unknown> = mergeMockSettings(
    BASE_DEFAULT_SETTINGS,
    options.initialSettings,
  );

  const folders: LibraryFolder[] = [...(options.initialFolders ?? [])];
  const scores: ScoreRecord[] = [...(options.initialScores ?? [])];
  const setlists: FolderLinkedSetlist[] = (options.initialSetlists ?? []).map((s) => ({
    ...s,
    items: [...s.items],
  }));
  const bookmarks: Bookmark[] = [...(options.initialBookmarks ?? [])];
  const annotationsMap = new Map<string, PageAnnotations>();
  for (const ann of options.initialAnnotations ?? []) {
    annotationsMap.set(`${ann.scoreId}::${ann.pageNum}`, ann);
  }

  const exportedBackups: Array<{ defaultFilename: string; jsonContent: string }> = [];
  const exportedPdfs: Array<{ defaultFilename: string; bytes: Uint8Array }> = [];

  let selectedLibraryFolderPath = options.selectedLibraryFolderPath ?? rootPath;
  let selectedPlaylistFolderPath = options.selectedPlaylistFolderPath ?? rootPath;
  let selectedBackupJson = options.selectedBackupJson ?? null;
  let wakeLockEnabled = false;
  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}-${idSeq++}`;

  const calls: IpcCallRecord[] = [];
  const callbacks = new Map<number, (payload: unknown) => void>();
  let callbackSeq = 1;

  const listVirtualPdfsInside = (
    dirPath: string,
    recursive: boolean,
  ): Array<{ fullPath: string; filename: string; sha256: string }> => {
    const results: Array<{ fullPath: string; filename: string; sha256: string }> = [];
    for (const entry of virtualFileMap.values()) {
      const rel = relativeToDir(entry.fullPath, dirPath);
      if (rel === null) continue;
      if (!recursive && rel.includes('/')) continue;
      if (!isPdfBytes(entry.fullPath, entry.bytes)) continue;
      results.push({
        fullPath: entry.fullPath,
        filename: leafName(entry.fullPath),
        sha256: sha256HexSync(entry.bytes),
      });
    }
    return results;
  };

  const reconcileDiscoveredPdfs = (
    discovered: Array<{ fullPath: string; filename: string; sha256: string }>,
  ): { added: number; updated: number; matchedScores: ScoreRecord[] } => {
    let added = 0;
    let updated = 0;
    const reconciledIds = new Set<string>();
    const matchedScores: ScoreRecord[] = [];

    for (const pdf of discovered) {
      const existingByPath = scores.find(
        (s) => normalizeKey(s.filePath) === normalizeKey(pdf.fullPath),
      );
      if (existingByPath) {
        if (existingByPath.sha256 !== pdf.sha256) {
          existingByPath.sha256 = pdf.sha256;
          updated += 1;
        }
        reconciledIds.add(existingByPath.id);
        matchedScores.push(existingByPath);
        continue;
      }

      const movedCandidate = scores.find(
        (s) =>
          s.sha256 === pdf.sha256 &&
          !reconciledIds.has(s.id) &&
          !virtualFileMap.has(normalizeKey(s.filePath)),
      );
      if (movedCandidate) {
        movedCandidate.filePath = pdf.fullPath;
        movedCandidate.filename = pdf.filename;
        movedCandidate.sha256 = pdf.sha256;
        reconciledIds.add(movedCandidate.id);
        updated += 1;
        matchedScores.push(movedCandidate);
        continue;
      }

      const created: ScoreRecord = {
        id: nextId('score'),
        filePath: pdf.fullPath,
        sha256: pdf.sha256,
        title: deriveTitleFromFilename(pdf.filename),
        filename: pdf.filename,
        pageCount: 0,
        lastPage: 1,
        lastOpenedAt: null,
        favorite: false,
        tags: [],
        crop: null,
        savedBpm: null,
        savedTimeSignature: null,
        savedPitch: null,
      };
      scores.push(created);
      reconciledIds.add(created.id);
      added += 1;
      matchedScores.push(created);
    }

    return { added, updated, matchedScores };
  };

  const inspectFolder = (folderPath: string): FolderInspectionResult => {
    const pdfs = listVirtualPdfsInside(folderPath, true);
    let rootPdfCount = 0;
    const subfolderCounts = new Map<string, number>();

    for (const pdf of pdfs) {
      const rel = relativeToDir(pdf.fullPath, folderPath);
      if (!rel) continue;
      const parts = rel.split('/');
      if (parts.length === 1) {
        rootPdfCount += 1;
      } else {
        const topSub = parts[0];
        subfolderCounts.set(topSub, (subfolderCounts.get(topSub) ?? 0) + 1);
      }
    }

    const subfolders: SubfolderInspection[] = Array.from(subfolderCounts.entries())
      .sort(([a], [b]) => naturalCompare(a, b))
      .map(([name, pdfCount]) => ({
        name,
        path: joinWinPath(folderPath, name),
        pdfCount,
      }));

    return {
      folderPath,
      folderName: leafName(folderPath),
      hasPdfSubfolders: subfolders.length > 0,
      subfolderCount: subfolders.length,
      subfolders,
      rootPdfCount,
      totalPdfCount: pdfs.length,
    };
  };

  const invokeHandler = async (
    cmd: string,
    args: unknown = {},
    invokeOptions?: unknown,
  ): Promise<unknown> => {
    calls.push({ cmd, args, options: invokeOptions });

    if (options.onInvoke) {
      const override = await options.onInvoke(cmd, args);
      if (override !== undefined) {
        return override;
      }
    }

    const payload = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;

    switch (cmd) {
      case 'get_settings':
        return mergeMockSettings(BASE_DEFAULT_SETTINGS, settings) as unknown as AppSettings;

      case 'save_settings': {
        const next = (payload.settings ?? {}) as Record<string, unknown>;
        const rawPitch =
          typeof next.referencePitchHz === 'number' ? next.referencePitchHz : 440;
        settings = mergeMockSettings(settings, {
          ...next,
          referencePitchHz: Math.min(444, Math.max(438, rawPitch)),
        });
        return settings as unknown as AppSettings;
      }

      case 'list_library_folders':
        return [...folders];

      case 'pick_and_add_library_folder': {
        if (!selectedLibraryFolderPath) return null;
        const existing = folders.find(
          (f) => normalizeKey(f.path) === normalizeKey(selectedLibraryFolderPath!),
        );
        if (existing) return existing;
        const created: LibraryFolder = {
          id: nextId('folder'),
          path: selectedLibraryFolderPath,
          addedAt: new Date().toISOString(),
        };
        folders.push(created);
        return created;
      }

      case 'remove_library_folder': {
        const folderId = String(payload.folderId ?? '');
        const idx = folders.findIndex((f) => f.id === folderId);
        if (idx !== -1) folders.splice(idx, 1);
        return undefined;
      }

      case 'scan_library': {
        const folderId = payload.folderId as string | undefined;
        const targetFolders = folderId
          ? folders.filter((f) => f.id === folderId)
          : folders;
        const discovered: Array<{ fullPath: string; filename: string; sha256: string }> = [];
        const seenPaths = new Set<string>();
        for (const f of targetFolders) {
          for (const pdf of listVirtualPdfsInside(f.path, true)) {
            const key = normalizeKey(pdf.fullPath);
            if (!seenPaths.has(key)) {
              seenPaths.add(key);
              discovered.push(pdf);
            }
          }
        }
        const { added, updated } = reconcileDiscoveredPdfs(discovered);
        const roots = targetFolders.map((f) => f.path);
        const missing = scores.filter((s) => {
          const inScope =
            roots.length === 0 || roots.some((r) => isInsideDir(s.filePath, r));
          return inScope && !virtualFileMap.has(normalizeKey(s.filePath));
        }).length;
        const res: LibraryScanResult = {
          added,
          updated,
          missing,
          scores: [...scores],
        };
        return res;
      }

      case 'pick_and_import_pdf_files':
        return [];

      case 'list_scores': {
        const filter = payload.filter as ScoreFilter | undefined;
        let result = [...scores];
        if (filter?.setlistId) {
          const sl = setlists.find((s) => s.id === filter.setlistId);
          if (!sl) return [];
          const byId = new Map(scores.map((s) => [s.id, s]));
          result = [...sl.items]
            .sort((a, b) => a.position - b.position)
            .map((item) => byId.get(item.scoreId))
            .filter((s): s is ScoreRecord => Boolean(s));
        }
        if (filter?.favoriteOnly) {
          result = result.filter((s) => s.favorite);
        }
        if (filter?.tag?.trim()) {
          const tagLc = filter.tag.trim().toLowerCase();
          result = result.filter((s) => s.tags.some((t) => t.toLowerCase() === tagLc));
        }
        if (filter?.query?.trim()) {
          const q = filter.query.trim().normalize('NFC').toLowerCase();
          result = result.filter(
            (s) =>
              s.title.normalize('NFC').toLowerCase().includes(q) ||
              s.filename.normalize('NFC').toLowerCase().includes(q) ||
              s.filePath.normalize('NFC').toLowerCase().includes(q) ||
              s.tags.some((t) => t.normalize('NFC').toLowerCase().includes(q)),
          );
        }
        return result;
      }

      case 'get_score': {
        const scoreId = String(payload.scoreId ?? '');
        return scores.find((s) => s.id === scoreId) ?? null;
      }

      case 'update_score_metadata': {
        const scoreId = String(payload.scoreId ?? '');
        const patch = (payload.patch ?? {}) as ScoreMetadataPatch;
        const target = scores.find((s) => s.id === scoreId);
        if (!target) throw new Error(`Score not found: ${scoreId}`);
        Object.assign(target, patch);
        return { ...target };
      }

      case 'delete_score_record': {
        const scoreId = String(payload.scoreId ?? '');
        const idx = scores.findIndex((s) => s.id === scoreId);
        if (idx !== -1) scores.splice(idx, 1);
        for (const sl of setlists) {
          sl.items = sl.items.filter((i) => i.scoreId !== scoreId);
        }
        return undefined;
      }

      case 'read_pdf_bytes': {
        const scoreId = String(payload.scoreId ?? '');
        const score = scores.find((s) => s.id === scoreId);
        if (!score) throw new Error(`Score not found: ${scoreId}`);
        const entry = virtualFileMap.get(normalizeKey(score.filePath));
        if (!entry) throw new Error(`PDF file not found: ${score.filePath}`);
        return entry.bytes.buffer.slice(
          entry.bytes.byteOffset,
          entry.bytes.byteOffset + entry.bytes.byteLength,
        );
      }

      case 'export_pdf_with_dialog': {
        const bytes =
          args instanceof Uint8Array
            ? args
            : args instanceof ArrayBuffer
              ? new Uint8Array(args)
              : new Uint8Array(0);
        const headers = (invokeOptions as { headers?: Record<string, string> } | undefined)
          ?.headers;
        const defaultFilename = decodeURIComponent(
          headers?.['x-default-filename'] ?? 'export.pdf',
        );
        exportedPdfs.push({ defaultFilename, bytes });
        return true;
      }

      case 'export_backup_with_dialog': {
        exportedBackups.push({
          defaultFilename: String(payload.defaultFilename ?? 'backup.json'),
          jsonContent: String(payload.jsonContent ?? ''),
        });
        return true;
      }

      case 'import_backup_with_dialog':
        return selectedBackupJson;

      case 'list_bookmarks': {
        const scoreId = String(payload.scoreId ?? '');
        return bookmarks
          .filter((b) => b.scoreId === scoreId)
          .sort((a, b) => a.pageNum - b.pageNum);
      }

      case 'upsert_bookmark': {
        const input = (payload.bookmark ?? {}) as {
          id?: string;
          scoreId: string;
          pageNum: number;
          label: string;
        };
        if (input.id) {
          const existing = bookmarks.find((b) => b.id === input.id);
          if (existing) {
            existing.pageNum = input.pageNum;
            existing.label = input.label;
            return { ...existing };
          }
        }
        const created: Bookmark = {
          id: input.id || nextId('bookmark'),
          scoreId: input.scoreId,
          pageNum: input.pageNum,
          label: input.label,
          createdAt: new Date().toISOString(),
        };
        bookmarks.push(created);
        return { ...created };
      }

      case 'delete_bookmark': {
        const bookmarkId = String(payload.bookmarkId ?? '');
        const idx = bookmarks.findIndex((b) => b.id === bookmarkId);
        if (idx !== -1) bookmarks.splice(idx, 1);
        return undefined;
      }

      case 'list_setlists':
        return setlists.map((s) => ({ ...s, items: [...s.items] }));

      case 'create_setlist': {
        const name = String(payload.name ?? '').trim();
        if (!name) throw new Error('Setlist name cannot be empty');
        const rawSourceFolderPath =
          payload.sourceFolderPath ?? payload.source_folder_path ?? null;
        const rawFolderSyncMode =
          payload.folderSyncMode ?? payload.folder_sync_mode ?? null;
        const rawLastSyncedAt =
          payload.lastSyncedAt ?? payload.last_synced_at ?? null;
        const created: FolderLinkedSetlist = {
          id: nextId('setlist'),
          name,
          createdAt: new Date().toISOString(),
          items: [],
          sourceFolderPath:
            typeof rawSourceFolderPath === 'string' && rawSourceFolderPath.trim()
              ? rawSourceFolderPath
              : null,
          folderSyncMode:
            rawFolderSyncMode === 'single' ||
            rawFolderSyncMode === 'subfolder' ||
            rawFolderSyncMode === 'direct'
              ? rawFolderSyncMode
              : null,
          lastSyncedAt:
            typeof rawLastSyncedAt === 'string' && rawLastSyncedAt.trim()
              ? rawLastSyncedAt
              : null,
        };
        setlists.push(created);
        return { ...created, items: [] };
      }

      case 'rename_setlist': {
        const setlistId = String(payload.setlistId ?? '');
        const name = String(payload.name ?? '').trim();
        const target = setlists.find((s) => s.id === setlistId);
        if (!target) throw new Error(`Setlist not found: ${setlistId}`);
        target.name = name;
        return { ...target, items: [...target.items] };
      }

      case 'delete_setlist': {
        const setlistId = String(payload.setlistId ?? '');
        const idx = setlists.findIndex((s) => s.id === setlistId);
        if (idx !== -1) setlists.splice(idx, 1);
        return undefined;
      }

      case 'set_setlist_items': {
        const setlistId = String(payload.setlistId ?? '');
        const items = (payload.items ?? []) as SetlistItem[];
        const target = setlists.find((s) => s.id === setlistId);
        if (!target) throw new Error(`Setlist not found: ${setlistId}`);
        target.items = [...items].sort((a, b) => a.position - b.position);
        return { ...target, items: [...target.items] };
      }

      case 'get_page_annotations': {
        const scoreId = String(payload.scoreId ?? '');
        const pageNum = Number(payload.pageNum ?? 1);
        const found = annotationsMap.get(`${scoreId}::${pageNum}`);
        if (found) return found;
        return {
          scoreId,
          pageNum,
          layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
          items: [],
          updatedAt: '',
        };
      }

      case 'get_score_annotations': {
        const scoreId = String(payload.scoreId ?? '');
        return Array.from(annotationsMap.values())
          .filter((a) => a.scoreId === scoreId)
          .sort((a, b) => a.pageNum - b.pageNum);
      }

      case 'save_page_annotations': {
        const ann = payload.annotations as PageAnnotations;
        const saved: PageAnnotations = {
          ...ann,
          layers:
            ann.layers.length > 0
              ? ann.layers
              : [{ id: 'default', name: 'Anteckningar', visible: true }],
          updatedAt: new Date().toISOString(),
        };
        annotationsMap.set(`${saved.scoreId}::${saved.pageNum}`, saved);
        return saved;
      }

      case 'set_wake_lock': {
        wakeLockEnabled = Boolean(payload.enabled);
        return wakeLockEnabled;
      }

      // Folder-based playlists & sync commands (F10 / F11)
      case 'pick_playlist_folder':
        return selectedPlaylistFolderPath;

      case 'inspect_playlist_folder': {
        const folderPath =
          typeof payload.folderPath === 'string' && payload.folderPath.trim()
            ? payload.folderPath
            : selectedPlaylistFolderPath;
        if (!folderPath) return null;
        return inspectFolder(folderPath);
      }

      case 'create_setlists_from_folder': {
        const folderPath = String(payload.folderPath ?? '');
        const mode = (payload.mode as 'single' | 'per_subfolder') ?? 'single';
        const inspection = inspectFolder(folderPath);
        if (inspection.totalPdfCount === 0) {
          return [];
        }
        const now = new Date().toISOString();
        const createdList: FolderLinkedSetlist[] = [];
        const dedupScores = (scoresList: ScoreRecord[]): SetlistItem[] => {
          const seen = new Set<string>();
          const items: SetlistItem[] = [];
          for (const s of scoresList) {
            if (seen.has(s.id)) continue;
            seen.add(s.id);
            items.push({ scoreId: s.id, position: items.length });
          }
          return items;
        };

        if (mode === 'single' || !inspection.hasPdfSubfolders) {
          const pdfs = listVirtualPdfsInside(folderPath, true).sort(
            (a, b) =>
              naturalCompare(a.filename, b.filename) ||
              naturalCompare(a.fullPath, b.fullPath),
          );
          const { matchedScores } = reconcileDiscoveredPdfs(pdfs);
          const sl: FolderLinkedSetlist = {
            id: nextId('setlist'),
            name: inspection.folderName,
            createdAt: now,
            items: dedupScores(matchedScores),
            sourceFolderPath: folderPath,
            folderSyncMode: 'single',
            lastSyncedAt: now,
          };
          setlists.push(sl);
          createdList.push({ ...sl, items: [...sl.items] });
          return createdList;
        }

        for (const sub of inspection.subfolders) {
          const pdfs = listVirtualPdfsInside(sub.path, true).sort(
            (a, b) =>
              naturalCompare(a.filename, b.filename) ||
              naturalCompare(a.fullPath, b.fullPath),
          );
          const { matchedScores } = reconcileDiscoveredPdfs(pdfs);
          const sl: FolderLinkedSetlist = {
            id: nextId('setlist'),
            name: sub.name,
            createdAt: now,
            items: dedupScores(matchedScores),
            sourceFolderPath: sub.path,
            folderSyncMode: 'single',
            lastSyncedAt: now,
          };
          setlists.push(sl);
          createdList.push({ ...sl, items: [...sl.items] });
        }

        if (inspection.rootPdfCount > 0) {
          const rootPdfs = listVirtualPdfsInside(folderPath, false).sort(
            (a, b) =>
              naturalCompare(a.filename, b.filename) ||
              naturalCompare(a.fullPath, b.fullPath),
          );
          const { matchedScores } = reconcileDiscoveredPdfs(rootPdfs);
          const sl: FolderLinkedSetlist = {
            id: nextId('setlist'),
            name: `${inspection.folderName} (övriga)`,
            createdAt: now,
            items: dedupScores(matchedScores),
            sourceFolderPath: folderPath,
            folderSyncMode: 'direct',
            lastSyncedAt: now,
          };
          setlists.push(sl);
          createdList.push({ ...sl, items: [...sl.items] });
        }

        return createdList;
      }

      case 'sync_setlist_folder': {
        const setlistId = String(payload.setlistId ?? '');
        const target = setlists.find((s) => s.id === setlistId);
        if (!target) throw new Error(`Setlist not found: ${setlistId}`);
        if (!target.sourceFolderPath) {
          throw new Error(`Setlist ${setlistId} is not linked to a folder`);
        }

        const recursive = target.folderSyncMode !== 'direct';
        const discovered = listVirtualPdfsInside(target.sourceFolderPath, recursive).sort(
          (a, b) =>
            naturalCompare(a.filename, b.filename) ||
            naturalCompare(a.fullPath, b.fullPath),
        );
        const { matchedScores } = reconcileDiscoveredPdfs(discovered);

        const existingScoreIds = new Set(target.items.map((item) => item.scoreId));
        const seenNew = new Set<string>();
        const newScores: ScoreRecord[] = [];
        for (const s of matchedScores) {
          if (existingScoreIds.has(s.id) || seenNew.has(s.id)) continue;
          seenNew.add(s.id);
          newScores.push(s);
        }

        const maxPos = target.items.reduce(
          (max, item) => Math.max(max, item.position),
          -1,
        );
        const appended: SetlistItem[] = newScores.map((s, idx) => ({
          scoreId: s.id,
          position: maxPos + 1 + idx,
        }));

        target.items = [...target.items, ...appended];
        target.lastSyncedAt = new Date().toISOString();
        return { ...target, items: [...target.items] };
      }

      default:
        throw new Error(`Unhandled mocked Tauri IPC command: ${cmd}`);
    }
  };

  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
    invoke: invokeHandler,
    transformCallback: (cb: (payload: unknown) => void) => {
      const id = callbackSeq++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => {
      callbacks.delete(id);
    },
    convertFileSrc: (filePath: string) =>
      `asset://localhost/${encodeURIComponent(filePath)}`,
  };

  return {
    calls,
    getCalls: (cmd?: string) =>
      cmd ? calls.filter((c) => c.cmd === cmd) : [...calls],
    clearCalls: () => {
      calls.length = 0;
    },
    addFile: (filePath: string, bytes: Uint8Array) => {
      putVirtualFile(filePath, bytes);
    },
    removeFile: (filePath: string) => {
      const isAbs = /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('/');
      const fullPath = isAbs ? filePath : joinWinPath(rootPath, filePath);
      virtualFileMap.delete(normalizeKey(fullPath));
    },
    setSelectedLibraryFolder: (folderPath: string | null) => {
      selectedLibraryFolderPath = folderPath;
    },
    setSelectedPlaylistFolder: (folderPath: string | null) => {
      selectedPlaylistFolderPath = folderPath;
    },
    setSelectedBackupJson: (json: string | null) => {
      selectedBackupJson = json;
    },
    getState: () => ({
      settings: { ...settings },
      folders: [...folders],
      scores: [...scores],
      setlists: setlists.map((s) => ({ ...s, items: [...s.items] })),
      bookmarks: [...bookmarks],
      annotations: Array.from(annotationsMap.values()),
      exportedBackups: [...exportedBackups],
      exportedPdfs: [...exportedPdfs],
    }),
    uninstall: () => {
      delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    },
  };
}
