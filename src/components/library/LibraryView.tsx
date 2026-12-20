import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  FileMusic,
  FilePlus,
  Folder,
  FolderPlus,
  ListMusic,
  Music,
  Play,
  RefreshCw,
  Search,
  Settings,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  createDefaultLibraryNavigationState,
  type AppSettings,
  type LibraryFolder,
  type LibraryNavigationState,
  type LibrarySortField,
  type ScoreMetadataPatch,
  type ScoreRecord,
  type Setlist,
} from '../../types';
import { formatMessage, formatPitchLabel, useI18n } from '../../i18n';
import { Tooltip } from '../common';
import {
  compareNullableNumber,
  parseNullableTimestamp,
  SortFilterControls,
  type FilterSection,
  type SortOption,
} from './SortFilterControls';
import { SetlistView } from './SetlistView';
import './library.css';

export type LibraryFilterMode = 'all' | 'favorites' | 'recent';
export type LibraryTabMode = 'scores' | 'setlists';

interface ParsedPathInfo {
  rootKind: 'unc' | 'drive' | 'posix' | 'relative';
  drive: string | null;
  isWindows: boolean;
  separator: '\\' | '/';
  segments: string[];
}

interface ScoreFolderMatch {
  relativeFolder: string | null;
  matchedFolderLeaf: string | null;
}

const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const DATA_OR_BLOB_RE = /^(data|blob):/i;
const VERBATIM_UNC_PREFIX_RE = /^\\\\\?\\UNC\\/i;
const VERBATIM_PREFIX_RE = /^\\\\\?\\/i;
const DRIVE_PREFIX_RE = /^[a-zA-Z]:(?:[\\/]|$)/;

function parsePathInfo(rawPath: string): ParsedPathInfo | null {
  const trimmed = rawPath.trim();
  if (!trimmed || URI_SCHEME_RE.test(trimmed) || DATA_OR_BLOB_RE.test(trimmed)) {
    return null;
  }

  let normalizedRaw = trimmed;
  if (VERBATIM_UNC_PREFIX_RE.test(normalizedRaw)) {
    normalizedRaw = `\\\\${normalizedRaw.replace(VERBATIM_UNC_PREFIX_RE, '')}`;
  } else if (VERBATIM_PREFIX_RE.test(normalizedRaw)) {
    normalizedRaw = normalizedRaw.replace(VERBATIM_PREFIX_RE, '');
  }

  let rootKind: ParsedPathInfo['rootKind'];
  let drive: string | null = null;
  let remainder: string;

  if (normalizedRaw.startsWith('\\\\')) {
    rootKind = 'unc';
    remainder = normalizedRaw.slice(2);
  } else if (DRIVE_PREFIX_RE.test(normalizedRaw)) {
    rootKind = 'drive';
    drive = normalizedRaw[0].toLowerCase();
    remainder = normalizedRaw.slice(2);
  } else if (normalizedRaw.startsWith('/')) {
    rootKind = 'posix';
    remainder = normalizedRaw.slice(1);
  } else {
    rootKind = 'relative';
    remainder = normalizedRaw;
  }

  const isWindows =
    rootKind === 'drive' || rootKind === 'unc' || normalizedRaw.includes('\\');
  const separator: '\\' | '/' = isWindows ? '\\' : '/';
  const segments = remainder
    .split(/[\\/]+/)
    .filter((seg) => seg.length > 0 && seg !== '.')
    .map((seg) => seg.normalize('NFC'));

  if (rootKind === 'relative' && segments.length === 0) {
    return null;
  }

  return {
    rootKind,
    drive,
    isWindows,
    separator,
    segments,
  };
}

function getScoreFolderMatch(
  filePath: string,
  folders: readonly LibraryFolder[],
): ScoreFolderMatch {
  const file = parsePathInfo(filePath);
  if (!file || file.segments.length === 0) {
    return { relativeFolder: null, matchedFolderLeaf: null };
  }

  const parentSegments = file.segments.slice(0, -1);
  let bestFolder: ParsedPathInfo | null = null;

  for (const folderEntry of folders) {
    const folder = parsePathInfo(folderEntry.path);
    if (!folder) continue;
    if (folder.rootKind !== file.rootKind || folder.drive !== file.drive) {
      continue;
    }
    if (folder.segments.length > parentSegments.length) {
      continue;
    }

    const caseInsensitive = file.isWindows || folder.isWindows;
    let matches = true;
    for (let i = 0; i < folder.segments.length; i += 1) {
      const fSeg = caseInsensitive
        ? folder.segments[i].toLowerCase()
        : folder.segments[i];
      const pSeg = caseInsensitive
        ? parentSegments[i].toLowerCase()
        : parentSegments[i];
      if (fSeg !== pSeg) {
        matches = false;
        break;
      }
    }

    if (
      matches &&
      (!bestFolder || folder.segments.length > bestFolder.segments.length)
    ) {
      bestFolder = folder;
    }
  }

  if (bestFolder) {
    const sub = parentSegments.slice(bestFolder.segments.length);
    const leaf =
      bestFolder.segments[bestFolder.segments.length - 1] ??
      (bestFolder.rootKind === 'drive' && bestFolder.drive
        ? `${bestFolder.drive.toUpperCase()}:\\`
        : '/');
    return {
      relativeFolder: sub.length > 0 ? sub.join(file.separator) : leaf,
      matchedFolderLeaf: leaf,
    };
  }

  return {
    relativeFolder:
      parentSegments.length > 0
        ? parentSegments[parentSegments.length - 1]
        : null,
    matchedFolderLeaf: null,
  };
}

export function getScoreRelativeFolder(
  filePath: string,
  folders: readonly LibraryFolder[],
): string | null {
  return getScoreFolderMatch(filePath, folders).relativeFolder;
}

export interface LibraryViewProps {
  scores: ScoreRecord[];
  folders: LibraryFolder[];
  setlists: Setlist[];
  settings: AppSettings;
  isScanning?: boolean;
  statusMessage?: string | null;
  onDismissStatus?: () => void;
  onOpenScore: (score: ScoreRecord) => void;
  onOpenSetlist: (setlist: Setlist, startIndex?: number) => void;
  onAddFolder: () => void | Promise<void>;
  onRemoveFolder: (folderId: string) => void | Promise<void>;
  onScanLibrary: (folderId?: string) => void | Promise<void>;
  onOpenPdfFiles: () => void | Promise<void>;
  onUpdateScore: (scoreId: string, patch: ScoreMetadataPatch) => void | Promise<void>;
  onDeleteScore: (scoreId: string) => void | Promise<void>;
  onSetlistsChange: (nextSetlists: Setlist[]) => void;
  onScoresRefresh?: () => void | Promise<void>;
  onOpenSettings: () => void;
  hasLoadedLibraryData?: boolean;
  navigationState?: LibraryNavigationState;
  onNavigationStateChange?: (
    updater: (prev: LibraryNavigationState) => LibraryNavigationState,
  ) => void;
}

export function LibraryView({
  scores,
  folders,
  setlists,
  settings,
  isScanning = false,
  statusMessage,
  onDismissStatus,
  onOpenScore,
  onOpenSetlist,
  onAddFolder,
  onRemoveFolder,
  onScanLibrary,
  onOpenPdfFiles,
  onUpdateScore,
  onDeleteScore,
  onSetlistsChange,
  onScoresRefresh,
  onOpenSettings,
  hasLoadedLibraryData,
  navigationState,
  onNavigationStateChange,
}: LibraryViewProps) {
  const { language, t } = useI18n();
  const [internalNavState, setInternalNavState] = useState<LibraryNavigationState>(
    () => createDefaultLibraryNavigationState(),
  );
  const navState = navigationState ?? internalNavState;
  const updateNavState = onNavigationStateChange ?? setInternalNavState;

  const { activeTab, searchQuery, librarySort, libraryFilters } = navState;
  const [foldersOpen, setFoldersOpen] = useState(false);

  // Tag & title editor modal state
  const [editingScore, setEditingScore] = useState<ScoreRecord | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [tagsDraft, setTagsDraft] = useState<string[]>([]);
  const [newTagDraft, setNewTagDraft] = useState('');
  const [confirmDeleteScore, setConfirmDeleteScore] = useState(false);

  useEffect(() => {
    if (!foldersOpen && !editingScore) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (editingScore) {
          setEditingScore(null);
        } else if (foldersOpen) {
          setFoldersOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [foldersOpen, editingScore]);

  const suggestedChoirTags = useMemo(
    () => [
      t.library.suggestedTags.bass,
      t.library.suggestedTags.tenor,
      t.library.suggestedTags.alto,
      t.library.suggestedTags.soprano,
      t.library.suggestedTags.choir,
      t.library.suggestedTags.christmas,
      t.library.suggestedTags.sacred,
      'A cappella',
    ],
    [t.library.suggestedTags],
  );

  const resumeScore = useMemo(() => {
    const opened = scores.filter((s) => s.lastOpenedAt !== null);
    if (opened.length === 0) return null;
    return opened.sort((a, b) => {
      const ta = a.lastOpenedAt ? Date.parse(a.lastOpenedAt) : 0;
      const tb = b.lastOpenedAt ? Date.parse(b.lastOpenedAt) : 0;
      return tb - ta;
    })[0];
  }, [scores]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of scores) {
      for (const tag of s.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    for (const selectedTag of libraryFilters.tags) {
      if (!counts.has(selectedTag)) {
        counts.set(selectedTag, 0);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], language))
      .map(([tag]) => tag);
  }, [scores, libraryFilters.tags, language]);

  const folderInfoByScoreId = useMemo(() => {
    const map = new Map<
      string,
      { relativeFolder: string | null; searchFolderNorm: string }
    >();
    for (const score of scores) {
      const { relativeFolder, matchedFolderLeaf } = getScoreFolderMatch(
        score.filePath,
        folders,
      );
      const parts: string[] = [];
      if (matchedFolderLeaf) {
        parts.push(matchedFolderLeaf);
      }
      if (relativeFolder && relativeFolder !== matchedFolderLeaf) {
        parts.push(relativeFolder);
      }
      const searchFolderNorm = parts
        .join('/')
        .replace(/[\\/]+/g, '/')
        .normalize('NFC')
        .toLowerCase();
      map.set(score.id, { relativeFolder, searchFolderNorm });
    }
    return map;
  }, [scores, folders]);

  const allRelativeFolders = useMemo(() => {
    const folderSet = new Set<string>();
    for (const info of folderInfoByScoreId.values()) {
      if (info.relativeFolder) {
        folderSet.add(info.relativeFolder);
      }
    }
    for (const selectedFolder of libraryFilters.folders) {
      folderSet.add(selectedFolder);
    }
    return Array.from(folderSet).sort((a, b) =>
      a.localeCompare(b, language, { sensitivity: 'base' }),
    );
  }, [folderInfoByScoreId, libraryFilters.folders, language]);

  const filteredScores = useMemo(() => {
    const q = searchQuery.trim().normalize('NFC').toLowerCase();
    const qFolder = q.replace(/[\\/]+/g, '/');
    const list = scores.filter((score) => {
      if (libraryFilters.favorites && !score.favorite) return false;
      if (libraryFilters.recent && score.lastOpenedAt === null) return false;
      if (
        libraryFilters.hasPitch &&
        !(score.savedPitch && score.savedPitch.midiNotes.length > 0)
      ) {
        return false;
      }
      if (libraryFilters.hasBpm && score.savedBpm === null) return false;
      if (
        libraryFilters.tags.length > 0 &&
        !score.tags.some((tag) => libraryFilters.tags.includes(tag))
      ) {
        return false;
      }
      const folderInfo = folderInfoByScoreId.get(score.id);
      if (
        libraryFilters.folders.length > 0 &&
        (!folderInfo?.relativeFolder ||
          !libraryFilters.folders.includes(folderInfo.relativeFolder))
      ) {
        return false;
      }
      if (!q) return true;
      const folderSearch = folderInfo?.searchFolderNorm ?? '';
      return (
        score.title.normalize('NFC').toLowerCase().includes(q) ||
        score.filename.normalize('NFC').toLowerCase().includes(q) ||
        score.tags.some((tag) => tag.normalize('NFC').toLowerCase().includes(q)) ||
        (qFolder.length > 0 && folderSearch.includes(qFolder))
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (librarySort.field) {
        case 'recent': {
          cmp = compareNullableNumber(
            parseNullableTimestamp(a.lastOpenedAt),
            parseNullableTimestamp(b.lastOpenedAt),
            librarySort.dir,
          );
          break;
        }
        case 'pages': {
          const pagesA = a.pageCount || 1;
          const pagesB = b.pageCount || 1;
          cmp =
            librarySort.dir === 'asc' ? pagesA - pagesB : pagesB - pagesA;
          break;
        }
        case 'bpm': {
          cmp = compareNullableNumber(a.savedBpm, b.savedBpm, librarySort.dir);
          break;
        }
        case 'title':
        default: {
          const titleCmp = a.title.localeCompare(b.title, language, {
            sensitivity: 'base',
          });
          cmp = librarySort.dir === 'asc' ? titleCmp : -titleCmp;
          break;
        }
      }
      if (cmp !== 0) return cmp;
      return a.title.localeCompare(b.title, language, { sensitivity: 'base' });
    });
  }, [
    scores,
    searchQuery,
    libraryFilters,
    librarySort,
    language,
    folderInfoByScoreId,
  ]);

  const sortOptions: SortOption<LibrarySortField>[] = useMemo(
    () => [
      { field: 'title', label: t.library.sortFilter.sortTitle, defaultDir: 'asc' },
      { field: 'recent', label: t.library.sortFilter.sortRecent, defaultDir: 'desc' },
      { field: 'pages', label: t.library.sortFilter.sortPages, defaultDir: 'asc' },
      { field: 'bpm', label: t.library.sortFilter.sortBpm, defaultDir: 'asc' },
    ],
    [t.library.sortFilter],
  );

  const activeFilterCount =
    (libraryFilters.favorites ? 1 : 0) +
    (libraryFilters.recent ? 1 : 0) +
    (libraryFilters.hasPitch ? 1 : 0) +
    (libraryFilters.hasBpm ? 1 : 0) +
    libraryFilters.tags.length +
    libraryFilters.folders.length;

  const filterSections: FilterSection[] = useMemo(() => {
    const toggleBoolean = (
      key: 'favorites' | 'recent' | 'hasPitch' | 'hasBpm',
    ) => {
      updateNavState((prev) => ({
        ...prev,
        libraryFilters: {
          ...prev.libraryFilters,
          [key]: !prev.libraryFilters[key],
        },
      }));
    };

    const toggleArrayValue = (key: 'tags' | 'folders', value: string) => {
      updateNavState((prev) => {
        const current = prev.libraryFilters[key];
        const next = current.includes(value)
          ? current.filter((item) => item !== value)
          : [...current, value];
        return {
          ...prev,
          libraryFilters: {
            ...prev.libraryFilters,
            [key]: next,
          },
        };
      });
    };

    return [
      {
        id: 'status',
        title: t.library.sortFilter.filterSectionStatus,
        items: [
          {
            kind: 'toggle',
            id: 'favorites',
            label: t.library.sortFilter.filterFavorites,
            checked: libraryFilters.favorites,
            onToggle: () => toggleBoolean('favorites'),
          },
          {
            kind: 'toggle',
            id: 'recent',
            label: t.library.sortFilter.filterRecent,
            checked: libraryFilters.recent,
            onToggle: () => toggleBoolean('recent'),
          },
          {
            kind: 'toggle',
            id: 'hasPitch',
            label: t.library.sortFilter.filterHasPitch,
            checked: libraryFilters.hasPitch,
            onToggle: () => toggleBoolean('hasPitch'),
          },
          {
            kind: 'toggle',
            id: 'hasBpm',
            label: t.library.sortFilter.filterHasBpm,
            checked: libraryFilters.hasBpm,
            onToggle: () => toggleBoolean('hasBpm'),
          },
        ],
      },
      {
        id: 'tags',
        title: t.library.sortFilter.filterSectionTags,
        items: allTags.map((tag) => ({
          kind: 'toggle' as const,
          id: `tag:${tag}`,
          label: tag,
          checked: libraryFilters.tags.includes(tag),
          onToggle: () => toggleArrayValue('tags', tag),
        })),
      },
      {
        id: 'folders',
        title: t.library.sortFilter.filterSectionFolders,
        items: allRelativeFolders.map((folder) => ({
          kind: 'toggle' as const,
          id: `folder:${folder}`,
          label: folder,
          checked: libraryFilters.folders.includes(folder),
          onToggle: () => toggleArrayValue('folders', folder),
        })),
      },
    ];
  }, [
    t.library.sortFilter,
    libraryFilters,
    allTags,
    allRelativeFolders,
    updateNavState,
  ]);

  function openTagEditor(score: ScoreRecord) {
    setEditingScore(score);
    setTitleDraft(score.title);
    setTagsDraft([...score.tags]);
    setNewTagDraft('');
    setConfirmDeleteScore(false);
  }

  function handleAddTag(tagText: string) {
    const clean = tagText.trim();
    if (!clean) return;
    if (!tagsDraft.some((existing) => existing.toLowerCase() === clean.toLowerCase())) {
      setTagsDraft([...tagsDraft, clean]);
    }
    setNewTagDraft('');
  }

  async function handleSaveScoreEditor(e: FormEvent) {
    e.preventDefault();
    if (!editingScore) return;
    const cleanTitle = titleDraft.trim() || editingScore.title;
    try {
      await onUpdateScore(editingScore.id, {
        title: cleanTitle,
        tags: tagsDraft,
      });
      setEditingScore(null);
    } catch {
      // Error feedback is handled by parent handler
    }
  }

  async function handleConfirmDeleteScore() {
    if (!editingScore) return;
    try {
      await onDeleteScore(editingScore.id);
      setEditingScore(null);
    } catch {
      // Error feedback is handled by parent handler
    }
  }

  const resumePitchLabel = resumeScore?.savedPitch
    ? formatPitchLabel(
        resumeScore.savedPitch.midiNotes,
        language,
        settings.noteNaming,
      )
    : '';

  return (
    <div className="library-shell">
      <header className="library-header">
        <div className="library-brand-row">
          <h1 className="library-brand-title">
            <Music size={22} />
            <span>{t.appName}</span>
          </h1>
          <div className="library-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'scores'}
              className={`library-tab-btn ${activeTab === 'scores' ? 'is-active' : ''}`}
              onClick={() =>
                updateNavState((prev) => ({ ...prev, activeTab: 'scores' }))
              }
            >
              {t.library.title} ({scores.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'setlists'}
              className={`library-tab-btn ${activeTab === 'setlists' ? 'is-active' : ''}`}
              onClick={() =>
                updateNavState((prev) => ({ ...prev, activeTab: 'setlists' }))
              }
            >
              <ListMusic size={17} />
              <span>
                {t.library.setlistsTab} ({setlists.length})
              </span>
            </button>
          </div>
        </div>

        <div className="library-actions">
          <button
            type="button"
            className="lib-btn"
            onClick={() => void onAddFolder()}
          >
            <FolderPlus size={18} />
            <span>{t.library.addFolder}</span>
          </button>
          <button
            type="button"
            className="lib-btn"
            onClick={() => setFoldersOpen(true)}
          >
            <Folder size={18} />
            <span>
              {t.library.folders} ({folders.length})
            </span>
          </button>
          <button
            type="button"
            className="lib-btn lib-btn-primary"
            onClick={() => void onOpenPdfFiles()}
          >
            <FilePlus size={18} />
            <span>{t.library.openPdf}</span>
          </button>
          <button
            type="button"
            className="lib-btn"
            disabled={isScanning}
            onClick={() => void onScanLibrary()}
            aria-label={t.library.refresh}
          >
            <RefreshCw size={18} className={isScanning ? 'spin-icon' : ''} />
            <span>{isScanning ? t.library.scanning : t.library.refresh}</span>
          </button>
          <Tooltip content={t.library.settings}>
            <button
              type="button"
              className="lib-btn lib-btn-icon"
              onClick={onOpenSettings}
              aria-label={t.library.settings}
            >
              <Settings size={20} />
            </button>
          </Tooltip>
        </div>
      </header>

      {statusMessage && (
        <div className="library-status-banner" role="status">
          <span>{statusMessage}</span>
          {onDismissStatus && (
            <Tooltip content={t.common.close}>
              <button
                type="button"
                className="lib-btn lib-btn-icon"
                onClick={onDismissStatus}
                aria-label={t.common.close}
              >
                <X size={16} />
              </button>
            </Tooltip>
          )}
        </div>
      )}

      <div className="library-scroll scroll-area">
        {activeTab === 'setlists' ? (
          <SetlistView
            setlists={setlists}
            scores={scores}
            settings={settings}
            hasLoadedSetlists={hasLoadedLibraryData}
            onSetlistsChange={onSetlistsChange}
            onOpenSetlist={onOpenSetlist}
            onScoresRefresh={onScoresRefresh}
            selectedSetlistId={navState.selectedSetlistId}
            onSelectedSetlistIdChange={(id) =>
              updateNavState((prev) => ({ ...prev, selectedSetlistId: id }))
            }
            setlistSort={navState.setlistSort}
            onSetlistSortChange={(next) =>
              updateNavState((prev) => ({ ...prev, setlistSort: next }))
            }
            setlistFilters={navState.setlistFilters}
            onSetlistFiltersChange={(next) =>
              updateNavState((prev) => ({ ...prev, setlistFilters: next }))
            }
            setlistItemSort={navState.setlistItemSort}
            onSetlistItemSortChange={(next) =>
              updateNavState((prev) => ({ ...prev, setlistItemSort: next }))
            }
            setlistItemFilters={navState.setlistItemFilters}
            onSetlistItemFiltersChange={(next) =>
              updateNavState((prev) => ({ ...prev, setlistItemFilters: next }))
            }
          />
        ) : (
          <>
            {resumeScore && (
              <button
                type="button"
                className="resume-hero"
                onClick={() => onOpenScore(resumeScore)}
              >
                <div className="resume-hero-top">
                  <span className="resume-eyebrow">{t.library.resumeReading}</span>
                  <span className="score-badge score-badge-accent">
                    <Play size={13} />
                    <span>{t.library.resumeReading}</span>
                  </span>
                </div>
                <div className="resume-hero-main">
                  <div className="resume-hero-info">
                    <h2 className="resume-hero-title">{resumeScore.title}</h2>
                    <div className="resume-hero-meta">
                      {formatMessage(t.library.lastOpenedPage, {
                        page: Math.max(1, resumeScore.lastPage),
                        total: Math.max(1, resumeScore.pageCount || 1),
                      })}
                    </div>
                  </div>
                  <div className="score-badges">
                    {resumeScore.savedBpm && (
                      <span className="score-badge">
                        {resumeScore.savedBpm} {t.common.bpmSuffix}
                        {resumeScore.savedTimeSignature
                          ? ` · ${resumeScore.savedTimeSignature}`
                          : ''}
                      </span>
                    )}
                    {resumePitchLabel && (
                      <span className="score-badge score-badge-accent">
                        <Music size={12} />
                        <span>{resumePitchLabel}</span>
                      </span>
                    )}
                    {resumeScore.tags.map((tag) => (
                      <span key={tag} className="score-badge">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="resume-progress-track">
                  <div
                    className="resume-progress-fill"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          4,
                          (Math.max(1, resumeScore.lastPage) /
                            Math.max(1, resumeScore.pageCount || 1)) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </button>
            )}

            <div className="library-controls">
              <div className="library-toolbar-row">
                <div className="search-box-wrap">
                  <Search size={18} className="search-box-icon" />
                  <input
                    type="search"
                    className="search-box-input"
                    value={searchQuery}
                    onChange={(e) =>
                      updateNavState((prev) => ({
                        ...prev,
                        searchQuery: e.target.value,
                      }))
                    }
                    placeholder={t.library.searchPlaceholder}
                    aria-label={t.library.searchPlaceholder}
                  />
                  {searchQuery && (
                    <Tooltip content={t.library.clearSearch}>
                      <button
                        type="button"
                        className="search-clear-btn"
                        onClick={() =>
                          updateNavState((prev) => ({ ...prev, searchQuery: '' }))
                        }
                        aria-label={t.library.clearSearch}
                      >
                        <X size={18} />
                      </button>
                    </Tooltip>
                  )}
                </div>

                <SortFilterControls
                  sortField={librarySort.field}
                  sortDir={librarySort.dir}
                  sortOptions={sortOptions}
                  onSortChange={(next) =>
                    updateNavState((prev) => ({ ...prev, librarySort: next }))
                  }
                  filterSections={filterSections}
                  activeFilterCount={activeFilterCount}
                  onClearFilters={() =>
                    updateNavState((prev) => ({
                      ...prev,
                      libraryFilters: {
                        favorites: false,
                        recent: false,
                        hasPitch: false,
                        hasBpm: false,
                        tags: [],
                        folders: [],
                      },
                    }))
                  }
                />
              </div>
            </div>

            {scores.length === 0 ? (
              <div className="library-empty">
                <FileMusic size={36} color="var(--accent)" />
                <h3>{t.library.emptyTitle}</h3>
                <p>{t.library.emptyDescription}</p>
                <div className="library-empty-actions">
                  <button
                    type="button"
                    className="lib-btn"
                    onClick={() => void onAddFolder()}
                  >
                    <FolderPlus size={18} />
                    <span>{t.library.addFolder}</span>
                  </button>
                  <button
                    type="button"
                    className="lib-btn lib-btn-primary"
                    onClick={() => void onOpenPdfFiles()}
                  >
                    <FilePlus size={18} />
                    <span>{t.library.openPdf}</span>
                  </button>
                </div>
              </div>
            ) : filteredScores.length === 0 ? (
              <div className="library-empty">
                <p>{t.library.noMatches}</p>
              </div>
            ) : (
              <div className="score-list">
                {filteredScores.map((score) => {
                  const pitchLabel = score.savedPitch
                    ? formatPitchLabel(
                        score.savedPitch.midiNotes,
                        language,
                        settings.noteNaming,
                      )
                    : '';
                  const relativeFolder =
                    folderInfoByScoreId.get(score.id)?.relativeFolder ?? null;
                  return (
                    <article key={score.id} className="score-card">
                      <Tooltip content={score.filePath} fullWidth>
                        <button
                          type="button"
                          className="score-card-open"
                          onClick={() => onOpenScore(score)}
                        >
                        <div className="score-card-body">
                          <div className="score-card-title">{score.title}</div>
                          <div className="score-card-sub">
                            <span>
                              {formatMessage(t.common.pageShort, {
                                page: Math.max(1, score.lastPage),
                                total: Math.max(1, score.pageCount || 1),
                              })}
                            </span>
                            {score.savedBpm && (
                              <span>
                                · {score.savedBpm} {t.common.bpmSuffix}
                              </span>
                            )}
                          </div>
                          {relativeFolder && (
                            <div className="score-card-folder">
                              <Folder size={12} aria-hidden="true" />
                              <span>{relativeFolder}</span>
                            </div>
                          )}
                          {(pitchLabel || score.tags.length > 0) && (
                            <div className="score-badges">
                              {pitchLabel && (
                                <span className="score-badge score-badge-accent">
                                  {pitchLabel}
                                </span>
                              )}
                              {score.tags.map((tag) => (
                                <span key={tag} className="score-badge">
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        </button>
                      </Tooltip>

                      <div className="score-card-actions">
                        <Tooltip
                          content={
                            score.favorite
                              ? t.library.favoriteRemove
                              : t.library.favoriteAdd
                          }
                        >
                          <button
                            type="button"
                            className="lib-btn lib-btn-icon"
                            aria-label={
                              score.favorite
                                ? t.library.favoriteRemove
                                : t.library.favoriteAdd
                            }
                            onClick={() =>
                              void onUpdateScore(score.id, {
                                favorite: !score.favorite,
                              })
                            }
                          >
                            <Star
                              size={18}
                              className={score.favorite ? 'star-active' : undefined}
                              fill={score.favorite ? 'currentColor' : 'none'}
                            />
                          </button>
                        </Tooltip>
                        <Tooltip content={t.library.editTags}>
                          <button
                            type="button"
                            className="lib-btn lib-btn-icon"
                            aria-label={t.library.editTags}
                            onClick={() => openTagEditor(score)}
                          >
                            <Tag size={18} />
                          </button>
                        </Tooltip>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {foldersOpen && (
        <div
          className="lib-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t.library.manageFolders}
          onClick={(e) => {
            if (e.target === e.currentTarget) setFoldersOpen(false);
          }}
        >
          <div className="lib-modal-card">
            <div className="lib-modal-head">
              <h2>{t.library.manageFolders}</h2>
              <Tooltip content={t.common.close}>
                <button
                  type="button"
                  className="lib-btn lib-btn-icon"
                  aria-label={t.common.close}
                  onClick={() => setFoldersOpen(false)}
                >
                  <X size={20} />
                </button>
              </Tooltip>
            </div>
            <div className="lib-modal-body scroll-area">
              {folders.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
                  {t.library.noFolders}
                </p>
              ) : (
                folders.map((folder) => (
                  <div key={folder.id} className="folder-row">
                    <span className="folder-path">{folder.path}</span>
                    <Tooltip content={t.library.refresh}>
                      <button
                        type="button"
                        className="lib-btn lib-btn-icon"
                        aria-label={t.library.refresh}
                        onClick={() => void onScanLibrary(folder.id)}
                      >
                        <RefreshCw size={18} />
                      </button>
                    </Tooltip>
                    <Tooltip content={t.library.removeFolder}>
                      <button
                        type="button"
                        className="lib-btn lib-btn-icon"
                        aria-label={t.library.removeFolder}
                        onClick={() => void onRemoveFolder(folder.id)}
                      >
                        <Trash2 size={18} />
                      </button>
                    </Tooltip>
                  </div>
                ))
              )}
            </div>
            <div className="lib-modal-foot">
              <button
                type="button"
                className="lib-btn"
                onClick={() => void onAddFolder()}
              >
                <FolderPlus size={18} />
                <span>{t.library.addFolder}</span>
              </button>
              <button
                type="button"
                className="lib-btn lib-btn-primary"
                onClick={() => setFoldersOpen(false)}
              >
                {t.common.done}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingScore && (
        <div
          className="lib-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t.library.editTags}
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingScore(null);
          }}
        >
          <form className="lib-modal-card" onSubmit={handleSaveScoreEditor}>
            <div className="lib-modal-head">
              <h2>{t.library.editTags}</h2>
              <Tooltip content={t.common.close}>
                <button
                  type="button"
                  className="lib-btn lib-btn-icon"
                  aria-label={t.common.close}
                  onClick={() => setEditingScore(null)}
                >
                  <X size={20} />
                </button>
              </Tooltip>
            </div>

            <div className="lib-modal-body scroll-area">
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                  {t.library.scoreTitleLabel}
                </span>
                <input
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                />
              </label>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                  {t.library.tagsLabel}
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {tagsDraft.map((tag) => (
                    <span key={tag} className="tag-chip-editable">
                      <span>{tag}</span>
                      <Tooltip content={`${t.common.delete} ${tag}`}>
                        <button
                          type="button"
                          className="tag-chip-remove"
                          aria-label={`${t.common.delete} ${tag}`}
                          onClick={() =>
                            setTagsDraft(tagsDraft.filter((item) => item !== tag))
                          }
                        >
                          <X size={14} />
                        </button>
                      </Tooltip>
                    </span>
                  ))}
                </div>

                <div className="tag-add-row">
                  <input
                    type="text"
                    value={newTagDraft}
                    onChange={(e) => setNewTagDraft(e.target.value)}
                    placeholder={t.library.tagPlaceholder}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddTag(newTagDraft);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="lib-btn"
                    onClick={() => handleAddTag(newTagDraft)}
                  >
                    {t.library.addTag}
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    {t.library.suggestedTagsLabel}
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {suggestedChoirTags.map((preset) => {
                      const already = tagsDraft.some(
                        (item) => item.toLowerCase() === preset.toLowerCase(),
                      );
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={`filter-chip ${already ? 'is-active' : ''}`}
                          onClick={() => {
                            if (already) {
                              setTagsDraft(
                                tagsDraft.filter(
                                  (item) =>
                                    item.toLowerCase() !== preset.toLowerCase(),
                                ),
                              );
                            } else {
                              handleAddTag(preset);
                            }
                          }}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div
                style={{
                  borderTop: '1px solid var(--border-subtle)',
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  {t.library.deleteConfirmHint}
                </span>
                {confirmDeleteScore ? (
                  <button
                    type="button"
                    className="lib-btn lib-btn-danger"
                    onClick={() => void handleConfirmDeleteScore()}
                  >
                    <Trash2 size={18} />
                    <span>{t.common.confirmDelete}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="lib-btn"
                    onClick={() => setConfirmDeleteScore(true)}
                  >
                    <Trash2 size={18} />
                    <span>{t.library.removeScoreRecord}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="lib-modal-foot">
              <button
                type="button"
                className="lib-btn"
                onClick={() => setEditingScore(null)}
              >
                {t.common.cancel}
              </button>
              <button type="submit" className="lib-btn lib-btn-primary">
                {t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
