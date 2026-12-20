import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Folder,
  FolderPlus,
  ListMusic,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  createDefaultLibraryNavigationState,
  type AppSettings,
  type CreateFromFolderMode,
  type FolderInspectionResult,
  type ScoreRecord,
  type Setlist,
  type SetlistFilters,
  type SetlistItem,
  type SetlistItemFilters,
  type SetlistItemSortField,
  type SetlistSortField,
  type SortDirection,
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
import {
  createSetlist,
  createSetlistsFromFolder,
  deleteSetlist,
  inspectPlaylistFolder,
  isTauriEnv,
  renameSetlist,
  setSetlistItems,
  syncSetlistFolder,
} from '../../services/tauriApi';

export interface SetlistViewProps {
  setlists: Setlist[];
  scores: ScoreRecord[];
  settings: AppSettings;
  onSetlistsChange: (nextSetlists: Setlist[]) => void;
  onOpenSetlist: (setlist: Setlist, startIndex?: number) => void;
  onScoresRefresh?: () => void | Promise<void>;
  selectedSetlistId?: string | null;
  onSelectedSetlistIdChange?: (id: string | null) => void;
  setlistSort?: { field: SetlistSortField; dir: SortDirection };
  onSetlistSortChange?: (next: {
    field: SetlistSortField;
    dir: SortDirection;
  }) => void;
  setlistFilters?: SetlistFilters;
  onSetlistFiltersChange?: (next: SetlistFilters) => void;
  setlistItemSort?: { field: SetlistItemSortField; dir: SortDirection };
  onSetlistItemSortChange?: (next: {
    field: SetlistItemSortField;
    dir: SortDirection;
  }) => void;
  setlistItemFilters?: SetlistItemFilters;
  onSetlistItemFiltersChange?: (next: SetlistItemFilters) => void;
  hasLoadedSetlists?: boolean;
}

export function SetlistView({
  setlists,
  scores,
  settings,
  onSetlistsChange,
  onOpenSetlist,
  onScoresRefresh,
  selectedSetlistId: selectedSetlistIdProp,
  onSelectedSetlistIdChange,
  setlistSort: setlistSortProp,
  onSetlistSortChange,
  setlistFilters: setlistFiltersProp,
  onSetlistFiltersChange,
  setlistItemSort: setlistItemSortProp,
  onSetlistItemSortChange,
  setlistItemFilters: setlistItemFiltersProp,
  onSetlistItemFiltersChange,
  hasLoadedSetlists,
}: SetlistViewProps) {
  const { language, t } = useI18n();
  const defaults = useMemo(() => createDefaultLibraryNavigationState(), []);

  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    setlists[0]?.id ?? null,
  );
  const isControlledSelectedId = selectedSetlistIdProp !== undefined;
  const selectedId = isControlledSelectedId
    ? selectedSetlistIdProp
    : internalSelectedId;
  const setSelectedId = useCallback(
    (id: string | null) => {
      if (onSelectedSetlistIdChange) {
        onSelectedSetlistIdChange(id);
      }
      if (!isControlledSelectedId) {
        setInternalSelectedId(id);
      }
    },
    [isControlledSelectedId, onSelectedSetlistIdChange],
  );

  const [internalSetlistSort, setInternalSetlistSort] = useState(
    defaults.setlistSort,
  );
  const setlistSort = setlistSortProp ?? internalSetlistSort;
  const updateSetlistSort = useCallback(
    (next: { field: SetlistSortField; dir: SortDirection }) => {
      if (onSetlistSortChange) {
        onSetlistSortChange(next);
      }
      if (setlistSortProp === undefined) {
        setInternalSetlistSort(next);
      }
    },
    [onSetlistSortChange, setlistSortProp],
  );

  const [internalSetlistFilters, setInternalSetlistFilters] = useState(
    defaults.setlistFilters,
  );
  const setlistFilters = setlistFiltersProp ?? internalSetlistFilters;
  const updateSetlistFilters = useCallback(
    (next: SetlistFilters) => {
      if (onSetlistFiltersChange) {
        onSetlistFiltersChange(next);
      }
      if (setlistFiltersProp === undefined) {
        setInternalSetlistFilters(next);
      }
    },
    [onSetlistFiltersChange, setlistFiltersProp],
  );

  const [internalSetlistItemSort, setInternalSetlistItemSort] = useState(
    defaults.setlistItemSort,
  );
  const setlistItemSort = setlistItemSortProp ?? internalSetlistItemSort;
  const updateSetlistItemSort = useCallback(
    (next: { field: SetlistItemSortField; dir: SortDirection }) => {
      if (onSetlistItemSortChange) {
        onSetlistItemSortChange(next);
      }
      if (setlistItemSortProp === undefined) {
        setInternalSetlistItemSort(next);
      }
    },
    [onSetlistItemSortChange, setlistItemSortProp],
  );

  const [internalSetlistItemFilters, setInternalSetlistItemFilters] = useState(
    defaults.setlistItemFilters,
  );
  const setlistItemFilters = setlistItemFiltersProp ?? internalSetlistItemFilters;
  const updateSetlistItemFilters = useCallback(
    (next: SetlistItemFilters) => {
      if (onSetlistItemFiltersChange) {
        onSetlistItemFiltersChange(next);
      }
      if (setlistItemFiltersProp === undefined) {
        setInternalSetlistItemFilters(next);
      }
    },
    [onSetlistItemFiltersChange, setlistItemFiltersProp],
  );
  const [newName, setNewName] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [folderChoice, setFolderChoice] = useState<FolderInspectionResult | null>(null);
  const [syncingSetlistId, setSyncingSetlistId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!pickerOpen && !folderChoice) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (pickerOpen) {
          setPickerOpen(false);
          setPickerQuery('');
        } else if (folderChoice && !busy) {
          setFolderChoice(null);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [pickerOpen, folderChoice, busy]);

  const hasSeenNonEmptySetlistsRef = useRef(setlists.length > 0);
  if (setlists.length > 0) {
    hasSeenNonEmptySetlistsRef.current = true;
  }

  useEffect(() => {
    if (hasLoadedSetlists === false) {
      return;
    }
    if (setlists.length === 0) {
      if (
        selectedId !== null &&
        (hasLoadedSetlists === true ||
          hasSeenNonEmptySetlistsRef.current ||
          !isControlledSelectedId)
      ) {
        setSelectedId(null);
      }
      return;
    }
    if (!selectedId || !setlists.some((s) => s.id === selectedId)) {
      setSelectedId(setlists[0].id);
    }
  }, [hasLoadedSetlists, setlists, selectedId, setSelectedId, isControlledSelectedId]);

  const scoreById = useMemo(() => {
    const map = new Map<string, ScoreRecord>();
    for (const s of scores) {
      map.set(s.id, s);
    }
    return map;
  }, [scores]);

  const filteredSetlists = useMemo(() => {
    const filtered = setlists.filter((s) => {
      const isFolderLinked = Boolean(s.sourceFolderPath);
      if (setlistFilters.source === 'folder' && !isFolderLinked) return false;
      if (setlistFilters.source === 'manual' && isFolderLinked) return false;
      if (setlistFilters.emptiness === 'non_empty' && s.items.length === 0) {
        return false;
      }
      if (setlistFilters.emptiness === 'empty' && s.items.length > 0) {
        return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (setlistSort.field) {
        case 'created': {
          cmp = compareNullableNumber(
            parseNullableTimestamp(a.createdAt),
            parseNullableTimestamp(b.createdAt),
            setlistSort.dir,
          );
          break;
        }
        case 'count': {
          cmp =
            setlistSort.dir === 'asc'
              ? a.items.length - b.items.length
              : b.items.length - a.items.length;
          break;
        }
        case 'name':
        default: {
          const nameCmp = a.name.localeCompare(b.name, language, {
            sensitivity: 'base',
          });
          cmp = setlistSort.dir === 'asc' ? nameCmp : -nameCmp;
          break;
        }
      }
      if (cmp !== 0) return cmp;
      return a.name.localeCompare(b.name, language, { sensitivity: 'base' });
    });
  }, [setlists, setlistFilters, setlistSort, language]);

  const setlistSortOptions: SortOption<SetlistSortField>[] = useMemo(
    () => [
      { field: 'name', label: t.library.sortFilter.sortName, defaultDir: 'asc' },
      {
        field: 'created',
        label: t.library.sortFilter.sortCreated,
        defaultDir: 'desc',
      },
      {
        field: 'count',
        label: t.library.sortFilter.sortPieceCount,
        defaultDir: 'desc',
      },
    ],
    [t.library.sortFilter],
  );

  const activeSetlistFilterCount =
    (setlistFilters.source !== 'all' ? 1 : 0) +
    (setlistFilters.emptiness !== 'all' ? 1 : 0);

  const setlistFilterSections: FilterSection[] = useMemo(
    () => [
      {
        id: 'source',
        title: t.library.sortFilter.filterSectionSource,
        items: [
          {
            kind: 'radio',
            id: 'source-all',
            label: t.library.sortFilter.filterAll,
            selected: setlistFilters.source === 'all',
            onSelect: () =>
              updateSetlistFilters({ ...setlistFilters, source: 'all' }),
          },
          {
            kind: 'radio',
            id: 'source-folder',
            label: t.library.sortFilter.filterFolderLinked,
            selected: setlistFilters.source === 'folder',
            onSelect: () =>
              updateSetlistFilters({ ...setlistFilters, source: 'folder' }),
          },
          {
            kind: 'radio',
            id: 'source-manual',
            label: t.library.sortFilter.filterManual,
            selected: setlistFilters.source === 'manual',
            onSelect: () =>
              updateSetlistFilters({ ...setlistFilters, source: 'manual' }),
          },
        ],
      },
      {
        id: 'content',
        title: t.library.sortFilter.filterSectionContent,
        items: [
          {
            kind: 'radio',
            id: 'emptiness-all',
            label: t.library.sortFilter.filterAll,
            selected: setlistFilters.emptiness === 'all',
            onSelect: () =>
              updateSetlistFilters({ ...setlistFilters, emptiness: 'all' }),
          },
          {
            kind: 'radio',
            id: 'emptiness-non-empty',
            label: t.library.sortFilter.filterNonEmpty,
            selected: setlistFilters.emptiness === 'non_empty',
            onSelect: () =>
              updateSetlistFilters({
                ...setlistFilters,
                emptiness: 'non_empty',
              }),
          },
          {
            kind: 'radio',
            id: 'emptiness-empty',
            label: t.library.sortFilter.filterEmpty,
            selected: setlistFilters.emptiness === 'empty',
            onSelect: () =>
              updateSetlistFilters({ ...setlistFilters, emptiness: 'empty' }),
          },
        ],
      },
    ],
    [t.library.sortFilter, setlistFilters, updateSetlistFilters],
  );

  const selectedSetlist = useMemo(
    () => setlists.find((s) => s.id === selectedId) ?? null,
    [setlists, selectedId],
  );

  const sortedItems = useMemo(() => {
    if (!selectedSetlist) return [];
    return [...selectedSetlist.items].sort((a, b) => a.position - b.position);
  }, [selectedSetlist]);

  const indexedItems = useMemo(() => {
    let resolvedCount = 0;
    return sortedItems.map((item, rawIdx) => {
      const score = scoreById.get(item.scoreId);
      const resolvedIdx = score ? resolvedCount++ : null;
      return { item, rawIdx, resolvedIdx, score };
    });
  }, [sortedItems, scoreById]);

  const hasAvailableScoresToOpen = indexedItems.some(
    (entry) => entry.resolvedIdx !== null,
  );

  const setlistItemTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of indexedItems) {
      if (!entry.score) continue;
      for (const tag of entry.score.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    for (const selectedTag of setlistItemFilters.tags) {
      if (!counts.has(selectedTag)) {
        counts.set(selectedTag, 0);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], language))
      .map(([tag]) => tag);
  }, [indexedItems, setlistItemFilters.tags, language]);

  const activeItemFilterCount =
    (setlistItemFilters.favorites ? 1 : 0) +
    (setlistItemFilters.hasPitch ? 1 : 0) +
    (setlistItemFilters.hasBpm ? 1 : 0) +
    setlistItemFilters.tags.length;
  const hasActiveItemFilters = activeItemFilterCount > 0;
  const isCustomView =
    setlistItemSort.field !== 'position' ||
    setlistItemSort.dir === 'desc' ||
    hasActiveItemFilters;

  const visibleItems = useMemo(() => {
    const filtered = indexedItems.filter((entry) => {
      const { score } = entry;
      if (setlistItemFilters.favorites && !score?.favorite) return false;
      if (
        setlistItemFilters.hasPitch &&
        !(score?.savedPitch && score.savedPitch.midiNotes.length > 0)
      ) {
        return false;
      }
      if (
        setlistItemFilters.hasBpm &&
        (score?.savedBpm === null || score?.savedBpm === undefined)
      ) {
        return false;
      }
      if (
        setlistItemFilters.tags.length > 0 &&
        !(score && score.tags.some((tag) => setlistItemFilters.tags.includes(tag)))
      ) {
        return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (setlistItemSort.field) {
        case 'title': {
          const titleA = a.score?.title ?? a.item.scoreId;
          const titleB = b.score?.title ?? b.item.scoreId;
          const titleCmp = titleA.localeCompare(titleB, language, {
            sensitivity: 'base',
          });
          cmp = setlistItemSort.dir === 'asc' ? titleCmp : -titleCmp;
          break;
        }
        case 'recent': {
          cmp = compareNullableNumber(
            parseNullableTimestamp(a.score?.lastOpenedAt),
            parseNullableTimestamp(b.score?.lastOpenedAt),
            setlistItemSort.dir,
          );
          break;
        }
        case 'pages': {
          cmp = compareNullableNumber(
            a.score ? a.score.pageCount || 1 : null,
            b.score ? b.score.pageCount || 1 : null,
            setlistItemSort.dir,
          );
          break;
        }
        case 'bpm': {
          cmp = compareNullableNumber(
            a.score?.savedBpm ?? null,
            b.score?.savedBpm ?? null,
            setlistItemSort.dir,
          );
          break;
        }
        case 'position':
        default: {
          cmp =
            setlistItemSort.dir === 'asc'
              ? a.rawIdx - b.rawIdx
              : b.rawIdx - a.rawIdx;
          break;
        }
      }
      if (cmp !== 0) return cmp;
      return a.rawIdx - b.rawIdx;
    });
  }, [indexedItems, setlistItemFilters, setlistItemSort, language]);

  const setlistItemSortOptions: SortOption<SetlistItemSortField>[] = useMemo(
    () => [
      {
        field: 'position',
        label: t.library.sortFilter.sortSetlistOrder,
        defaultDir: 'asc',
      },
      { field: 'title', label: t.library.sortFilter.sortTitle, defaultDir: 'asc' },
      {
        field: 'recent',
        label: t.library.sortFilter.sortRecent,
        defaultDir: 'desc',
      },
      { field: 'pages', label: t.library.sortFilter.sortPages, defaultDir: 'asc' },
      { field: 'bpm', label: t.library.sortFilter.sortBpm, defaultDir: 'asc' },
    ],
    [t.library.sortFilter],
  );

  const setlistItemFilterSections: FilterSection[] = useMemo(() => {
    const toggleBoolean = (key: 'favorites' | 'hasPitch' | 'hasBpm') => {
      updateSetlistItemFilters({
        ...setlistItemFilters,
        [key]: !setlistItemFilters[key],
      });
    };

    const toggleTag = (tag: string) => {
      const nextTags = setlistItemFilters.tags.includes(tag)
        ? setlistItemFilters.tags.filter((item) => item !== tag)
        : [...setlistItemFilters.tags, tag];
      updateSetlistItemFilters({
        ...setlistItemFilters,
        tags: nextTags,
      });
    };

    return [
      {
        id: 'status',
        title: t.library.sortFilter.filterSectionStatus,
        items: [
          {
            kind: 'toggle',
            id: 'item-favorites',
            label: t.library.sortFilter.filterFavorites,
            checked: setlistItemFilters.favorites,
            onToggle: () => toggleBoolean('favorites'),
          },
          {
            kind: 'toggle',
            id: 'item-hasPitch',
            label: t.library.sortFilter.filterHasPitch,
            checked: setlistItemFilters.hasPitch,
            onToggle: () => toggleBoolean('hasPitch'),
          },
          {
            kind: 'toggle',
            id: 'item-hasBpm',
            label: t.library.sortFilter.filterHasBpm,
            checked: setlistItemFilters.hasBpm,
            onToggle: () => toggleBoolean('hasBpm'),
          },
        ],
      },
      {
        id: 'tags',
        title: t.library.sortFilter.filterSectionTags,
        items: setlistItemTags.map((tag) => ({
          kind: 'toggle' as const,
          id: `item-tag:${tag}`,
          label: tag,
          checked: setlistItemFilters.tags.includes(tag),
          onToggle: () => toggleTag(tag),
        })),
      },
    ];
  }, [
    t.library.sortFilter,
    setlistItemFilters,
    setlistItemTags,
    updateSetlistItemFilters,
  ]);

  const availableScoresToAdd = useMemo(() => {
    const existingIds = new Set(sortedItems.map((i) => i.scoreId));
    const q = pickerQuery.trim().toLowerCase();
    return scores.filter((score) => {
      if (existingIds.has(score.id)) return false;
      if (!q) return true;
      return (
        score.title.toLowerCase().includes(q) ||
        score.filename.toLowerCase().includes(q) ||
        score.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [scores, sortedItems, pickerQuery]);

  async function handleCreateSetlist(e: FormEvent) {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await createSetlist(trimmed);
      onSetlistsChange([...setlists, created]);
      setSelectedId(created.id);
      setNewName('');
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedSetlist || busy) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await renameSetlist(selectedSetlist.id, trimmed);
      onSetlistsChange(
        setlists.map((s) => (s.id === updated.id ? updated : s)),
      );
      setIsRenaming(false);
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSetlist(id: string) {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await deleteSetlist(id);
      const next = setlists.filter((s) => s.id !== id);
      onSetlistsChange(next);
      setConfirmDeleteId(null);
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null);
      }
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setBusy(false);
    }
  }

  async function persistItems(nextItems: SetlistItem[]) {
    if (!selectedSetlist || busy) return;
    const normalized = nextItems.map((item, idx) => ({
      scoreId: item.scoreId,
      position: idx,
    }));
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await setSetlistItems(selectedSetlist.id, normalized);
      onSetlistsChange(
        setlists.map((s) => (s.id === updated.id ? updated : s)),
      );
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveItem(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= sortedItems.length) return;
    const copy = [...sortedItems];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    await persistItems(copy);
  }

  async function handleRemoveItem(index: number) {
    const copy = sortedItems.filter((_, i) => i !== index);
    await persistItems(copy);
  }

  async function handleAddScore(scoreId: string) {
    const next = [
      ...sortedItems,
      { scoreId, position: sortedItems.length },
    ];
    await persistItems(next);
  }

  async function runCreateFromFolder(
    folderPath: string,
    mode: CreateFromFolderMode,
  ) {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const created = await createSetlistsFromFolder(folderPath, mode);
      await onScoresRefresh?.();
      if (created.length === 0) {
        setStatusMessage(t.setlists.noPdfsInFolder);
      } else {
        onSetlistsChange([...setlists, ...created]);
        setSelectedId(created[0].id);
        setStatusMessage(
          formatMessage(t.setlists.folderImportSummary, {
            count: created.length,
          }),
        );
      }
      setFolderChoice(null);
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setBusy(false);
    }
  }

  async function handlePickFolder() {
    if (busy) return;
    if (!isTauriEnv()) {
      setStatusMessage(t.setlists.folderActionNonTauri);
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const inspection = await inspectPlaylistFolder();
      if (!inspection) {
        setBusy(false);
        return;
      }
      if (inspection.totalPdfCount === 0) {
        setStatusMessage(t.setlists.noPdfsInFolder);
        setBusy(false);
        return;
      }
      if (inspection.hasPdfSubfolders) {
        setFolderChoice(inspection);
        setBusy(false);
        return;
      }
      const created = await createSetlistsFromFolder(
        inspection.folderPath,
        'single',
      );
      await onScoresRefresh?.();
      if (created.length === 0) {
        setStatusMessage(t.setlists.noPdfsInFolder);
      } else {
        onSetlistsChange([...setlists, ...created]);
        setSelectedId(created[0].id);
        setStatusMessage(
          formatMessage(t.setlists.folderImportSummary, {
            count: created.length,
          }),
        );
      }
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncFolder(setlistId: string) {
    if (busy) return;
    setBusy(true);
    setSyncingSetlistId(setlistId);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await syncSetlistFolder(setlistId);
      await onScoresRefresh?.();
      onSetlistsChange(
        setlists.map((s) => (s.id === updated.id ? updated : s)),
      );
      setStatusMessage(
        formatMessage(t.setlists.folderSyncSummary, {
          count: updated.items.length,
        }),
      );
    } catch {
      setErrorMessage(t.errors.setlistActionFailed);
    } finally {
      setSyncingSetlistId(null);
      setBusy(false);
    }
  }

  return (
    <>
      {errorMessage && (
        <div className="library-status-banner" role="alert">
          <span>{errorMessage}</span>
          <Tooltip content={t.common.close}>
            <button
              type="button"
              className="lib-btn lib-btn-icon"
              onClick={() => setErrorMessage(null)}
              aria-label={t.common.close}
            >
              <X size={16} />
            </button>
          </Tooltip>
        </div>
      )}
      {statusMessage && (
        <div className="library-status-banner" role="status">
          <span>{statusMessage}</span>
          <Tooltip content={t.common.close}>
            <button
              type="button"
              className="lib-btn lib-btn-icon"
              onClick={() => setStatusMessage(null)}
              aria-label={t.common.close}
            >
              <X size={16} />
            </button>
          </Tooltip>
        </div>
      )}
      <div className="setlists-layout">
      <section className="setlist-sidebar" aria-label={t.setlists.title}>
        <form className="setlist-create-form" onSubmit={handleCreateSetlist}>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t.setlists.setlistNamePlaceholder}
            aria-label={t.setlists.newSetlist}
          />
          <button
            type="submit"
            className="lib-btn lib-btn-primary"
            disabled={busy || !newName.trim()}
          >
            <Plus size={18} />
            <span>{t.setlists.create}</span>
          </button>
        </form>

        <button
          type="button"
          className="lib-btn setlist-folder-btn"
          disabled={busy}
          onClick={() => void handlePickFolder()}
        >
          <FolderPlus size={18} />
          <span>{t.setlists.fromFolder}</span>
        </button>

        {setlists.length > 0 && (
          <SortFilterControls
            compact
            sortField={setlistSort.field}
            sortDir={setlistSort.dir}
            sortOptions={setlistSortOptions}
            onSortChange={updateSetlistSort}
            filterSections={setlistFilterSections}
            activeFilterCount={activeSetlistFilterCount}
            onClearFilters={() =>
              updateSetlistFilters({ source: 'all', emptiness: 'all' })
            }
          />
        )}

        {setlists.length === 0 ? (
          <div className="library-empty" style={{ margin: '8px 0', padding: '18px' }}>
            <ListMusic size={28} color="var(--accent)" />
            <h3>{t.setlists.emptyList}</h3>
            <p>{t.setlists.emptyListDescription}</p>
          </div>
        ) : filteredSetlists.length === 0 ? (
          <div className="library-empty" style={{ margin: '8px 0', padding: '18px' }}>
            <p>{t.library.sortFilter.noMatchingSetlists}</p>
          </div>
        ) : (
          filteredSetlists.map((setlist) => (
            <button
              key={setlist.id}
              type="button"
              className={`setlist-nav-item ${setlist.id === selectedSetlist?.id ? 'is-selected' : ''}`}
              onClick={() => {
                setSelectedId(setlist.id);
                setIsRenaming(false);
                setConfirmDeleteId(null);
              }}
            >
              <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {setlist.name}
              </span>
              <span className="score-badge">
                {formatMessage(t.common.piecesCount, {
                  count: setlist.items.length,
                })}
              </span>
            </button>
          ))
        )}
      </section>

      <section className="setlist-detail">
        {!selectedSetlist ? (
          <div className="library-empty">
            <ListMusic size={34} color="var(--accent)" />
            <h3>{t.setlists.emptyList}</h3>
            <p>{t.setlists.emptyListDescription}</p>
          </div>
        ) : (
          <>
            <div className="setlist-detail-header">
              {isRenaming ? (
                <form
                  onSubmit={handleRenameSubmit}
                  style={{ display: 'flex', gap: 8, flex: 1, flexWrap: 'wrap' }}
                >
                  <input
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    aria-label={t.setlists.renameTitle}
                    autoFocus
                    style={{ flex: 1, minWidth: 160 }}
                  />
                  <button type="submit" className="lib-btn lib-btn-primary" disabled={busy}>
                    <Check size={18} />
                    <span>{t.common.save}</span>
                  </button>
                  <Tooltip content={t.common.cancel}>
                    <button
                      type="button"
                      className="lib-btn lib-btn-icon"
                      aria-label={t.common.cancel}
                      onClick={() => setIsRenaming(false)}
                    >
                      <X size={18} />
                    </button>
                  </Tooltip>
                </form>
              ) : (
                <>
                  <div className="setlist-detail-main">
                    <h2 className="setlist-detail-title">{selectedSetlist.name}</h2>
                    <div className="setlist-detail-sub">
                      <span className="setlist-detail-count">
                        {formatMessage(t.common.piecesCount, {
                          count: sortedItems.length,
                        })}
                      </span>
                      {selectedSetlist.sourceFolderPath && (
                        <Tooltip content={selectedSetlist.sourceFolderPath}>
                          <div className="setlist-folder-meta">
                            <Folder size={13} aria-hidden="true" />
                            <span>
                              {formatMessage(t.setlists.folderLinkedLabel, {
                                path: selectedSetlist.sourceFolderPath,
                              })}
                            </span>
                          </div>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                  <div className="setlist-detail-actions">
                    <button
                      type="button"
                      className="lib-btn lib-btn-primary"
                      disabled={sortedItems.length === 0 || !hasAvailableScoresToOpen}
                      onClick={() => onOpenSetlist(selectedSetlist, 0)}
                    >
                      <Play size={18} />
                      <span>{t.setlists.openInReader}</span>
                    </button>
                    {selectedSetlist.sourceFolderPath && (
                      <button
                        type="button"
                        className="lib-btn"
                        disabled={busy}
                        onClick={() => void handleSyncFolder(selectedSetlist.id)}
                      >
                        <RefreshCw
                          size={18}
                          className={
                            syncingSetlistId === selectedSetlist.id ? 'spin-icon' : ''
                          }
                        />
                        <span>
                          {syncingSetlistId === selectedSetlist.id
                            ? t.setlists.syncingFolder
                            : t.setlists.syncFolder}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="lib-btn"
                      onClick={() => setPickerOpen(true)}
                    >
                      <Plus size={18} />
                      <span>{t.setlists.addScore}</span>
                    </button>
                    <Tooltip content={t.common.rename}>
                      <button
                        type="button"
                        className="lib-btn lib-btn-icon"
                        aria-label={t.common.rename}
                        onClick={() => {
                          setRenameDraft(selectedSetlist.name);
                          setIsRenaming(true);
                        }}
                      >
                        <Pencil size={18} />
                      </button>
                    </Tooltip>
                    {confirmDeleteId === selectedSetlist.id ? (
                      <button
                        type="button"
                        className="lib-btn lib-btn-danger"
                        disabled={busy}
                        onClick={() => handleDeleteSetlist(selectedSetlist.id)}
                      >
                        <Trash2 size={18} />
                        <span>{t.common.confirmDelete}</span>
                      </button>
                    ) : (
                      <Tooltip content={t.common.delete}>
                        <button
                          type="button"
                          className="lib-btn lib-btn-icon"
                          aria-label={t.common.delete}
                          onClick={() => setConfirmDeleteId(selectedSetlist.id)}
                        >
                          <Trash2 size={18} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </>
              )}
            </div>

            {(sortedItems.length > 0 || hasActiveItemFilters) && (
              <SortFilterControls
                sortField={setlistItemSort.field}
                sortDir={setlistItemSort.dir}
                sortOptions={setlistItemSortOptions}
                onSortChange={updateSetlistItemSort}
                filterSections={setlistItemFilterSections}
                activeFilterCount={activeItemFilterCount}
                onClearFilters={() =>
                  updateSetlistItemFilters({
                    favorites: false,
                    hasPitch: false,
                    hasBpm: false,
                    tags: [],
                  })
                }
              />
            )}

            {sortedItems.length === 0 ? (
              <div className="library-empty">
                <p>{t.setlists.emptyItems}</p>
                <button
                  type="button"
                  className="lib-btn lib-btn-primary"
                  onClick={() => setPickerOpen(true)}
                >
                  <Plus size={18} />
                  <span>{t.setlists.addScore}</span>
                </button>
              </div>
            ) : visibleItems.length === 0 ? (
              <div className="library-empty">
                <p>{t.library.sortFilter.noMatchingItems}</p>
              </div>
            ) : (
              <div className="setlist-items-list">
                {visibleItems.map((entry) => {
                  const { item, rawIdx, resolvedIdx, score } = entry;
                  const pitchLabel = score?.savedPitch
                    ? formatPitchLabel(
                        score.savedPitch.midiNotes,
                        language,
                        settings.noteNaming,
                      )
                    : '';
                  return (
                    <div key={`${item.scoreId}-${rawIdx}`} className="setlist-item-row">
                      <span className="setlist-item-pos">{rawIdx + 1}</span>
                      <button
                        type="button"
                        className="setlist-item-info"
                        disabled={resolvedIdx === null}
                        style={{
                          justifyContent: 'flex-start',
                          textAlign: 'left',
                          padding: '4px 6px',
                        }}
                        onClick={() => {
                          if (resolvedIdx !== null) {
                            onOpenSetlist(selectedSetlist, resolvedIdx);
                          }
                        }}
                      >
                        <div style={{ minWidth: 0, width: '100%' }}>
                          <div className="setlist-item-title">
                            {score ? score.title : item.scoreId}
                          </div>
                          {score && (
                            <div className="setlist-item-meta">
                              {formatMessage(t.common.pagesCount, {
                                count: score.pageCount || 1,
                              })}
                              {score.savedBpm ? ` · ${score.savedBpm} ${t.common.bpmSuffix}` : ''}
                              {pitchLabel ? ` · ${pitchLabel}` : ''}
                            </div>
                          )}
                        </div>
                      </button>
                      <div className="setlist-item-controls">
                        <Tooltip
                          content={t.setlists.moveUp}
                          disabledReason={
                            isCustomView
                              ? t.library.sortFilter.reorderDisabledTooltip
                              : undefined
                          }
                        >
                          <button
                            type="button"
                            className="lib-btn lib-btn-icon"
                            disabled={isCustomView || rawIdx === 0 || busy}
                            aria-label={t.setlists.moveUp}
                            onClick={() => handleMoveItem(rawIdx, -1)}
                          >
                            <ArrowUp size={18} />
                          </button>
                        </Tooltip>
                        <Tooltip
                          content={t.setlists.moveDown}
                          disabledReason={
                            isCustomView
                              ? t.library.sortFilter.reorderDisabledTooltip
                              : undefined
                          }
                        >
                          <button
                            type="button"
                            className="lib-btn lib-btn-icon"
                            disabled={
                              isCustomView ||
                              rawIdx === sortedItems.length - 1 ||
                              busy
                            }
                            aria-label={t.setlists.moveDown}
                            onClick={() => handleMoveItem(rawIdx, 1)}
                          >
                            <ArrowDown size={18} />
                          </button>
                        </Tooltip>
                        <Tooltip content={t.setlists.removeItem}>
                          <button
                            type="button"
                            className="lib-btn lib-btn-icon"
                            disabled={busy}
                            aria-label={t.setlists.removeItem}
                            onClick={() => handleRemoveItem(rawIdx)}
                          >
                            <X size={18} />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>

      {pickerOpen && selectedSetlist && (
        <div
          className="lib-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t.setlists.chooseScore}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPickerOpen(false);
              setPickerQuery('');
            }
          }}
        >
          <div className="lib-modal-card">
            <div className="lib-modal-head">
              <h2>{t.setlists.chooseScore}</h2>
              <Tooltip content={t.common.close}>
                <button
                  type="button"
                  className="lib-btn lib-btn-icon"
                  aria-label={t.common.close}
                  onClick={() => {
                    setPickerOpen(false);
                    setPickerQuery('');
                  }}
                >
                  <X size={20} />
                </button>
              </Tooltip>
            </div>
            <div className="lib-modal-body scroll-area">
              <input
                type="search"
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder={t.library.searchPlaceholder}
                aria-label={t.library.searchPlaceholder}
              />
              {availableScoresToAdd.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
                  {t.setlists.allScoresAdded}
                </p>
              ) : (
                availableScoresToAdd.map((score) => (
                  <button
                    key={score.id}
                    type="button"
                    className="folder-row"
                    style={{ width: '100%', textAlign: 'left', justifyContent: 'space-between' }}
                    disabled={busy}
                    onClick={() => handleAddScore(score.id)}
                  >
                    <span style={{ fontWeight: 600 }}>{score.title}</span>
                    <Plus size={18} color="var(--accent)" />
                  </button>
                ))
              )}
            </div>
            <div className="lib-modal-foot">
              <button
                type="button"
                className="lib-btn lib-btn-primary"
                onClick={() => {
                  setPickerOpen(false);
                  setPickerQuery('');
                }}
              >
                {t.common.done}
              </button>
            </div>
          </div>
        </div>
      )}

      {folderChoice && (
        <div
          className="lib-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t.setlists.folderChoiceTitle}
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) {
              setFolderChoice(null);
            }
          }}
        >
          <div className="lib-modal-card">
            <div className="lib-modal-head">
              <h2>{t.setlists.folderChoiceTitle}</h2>
              <Tooltip content={t.common.close}>
                <button
                  type="button"
                  className="lib-btn lib-btn-icon"
                  aria-label={t.common.close}
                  disabled={busy}
                  onClick={() => setFolderChoice(null)}
                >
                  <X size={20} />
                </button>
              </Tooltip>
            </div>
            <div className="lib-modal-body">
              <p style={{ margin: 0, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {formatMessage(t.setlists.folderChoiceDescription, {
                  name: folderChoice.folderName,
                  subfolders: folderChoice.subfolderCount,
                  count: folderChoice.totalPdfCount,
                })}
              </p>
              <div className="setlist-folder-choice-actions">
                <button
                  type="button"
                  className="lib-btn lib-btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void runCreateFromFolder(folderChoice.folderPath, 'single')
                  }
                >
                  {t.setlists.folderSingleOption}
                </button>
                <button
                  type="button"
                  className="lib-btn"
                  disabled={busy}
                  onClick={() =>
                    void runCreateFromFolder(
                      folderChoice.folderPath,
                      'per_subfolder',
                    )
                  }
                >
                  {t.setlists.folderPerSubfolderOption}
                </button>
              </div>
            </div>
            <div className="lib-modal-foot">
              <button
                type="button"
                className="lib-btn"
                disabled={busy}
                onClick={() => setFolderChoice(null)}
              >
                {t.common.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
