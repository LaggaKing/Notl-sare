import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Bookmark, BookmarkPlus, Trash2, X } from 'lucide-react';
import type {
  AppSettings,
  Bookmark as ScoreBookmark,
  CropMode,
  CropSettings,
  NormalizedRect,
  SavedPitch,
  ScoreMetadataPatch,
  ScoreRecord,
  Setlist,
} from '../../types';
import { formatMessage, useI18n } from '../../i18n';
import {
  clampNormalizedRect,
  FULL_PAGE_RECT,
  loadPdfDocument,
  PdfScoreDocument,
  type RenderedPage,
} from '../../pdf';
import {
  deleteBookmark,
  listBookmarks,
  readPdfBytes,
  upsertBookmark,
} from '../../services/tauriApi';
import { CropControlsBar, CropOverlay } from './CropOverlay';
import { Tooltip } from '../common';
import { ReaderHud } from './ReaderHud';
import {
  SCROLL_PAGE_GAP_PX,
  buildScrollFrameMetricsFromBoxes,
  captureScrollFocalAnchorFromFrames,
  clampNumber,
  computeAnchoredScrollOffset,
  computeFittedLayout,
  computeScrollPageBoxes,
  computeVisibleAndPinnedWindow,
  findActiveScrollPage,
  resolveScrollTargetFromFocalAnchor,
  type ScrollFocalAnchor,
  type ScrollFrameRectMetric,
  type ScrollPageBox,
} from './scrollLayout';
import {
  createTwoFingerGestureRecognizer,
  type TwoFingerGestureRecognizer,
  type TwoFingerGestureType,
} from './twoFingerGesture';
import './reader.css';

export interface PinchPoint {
  x: number;
  y: number;
}

export interface PinchPanPointerInput {
  pointerId: number;
  clientX: number;
  clientY: number;
}

export interface PinchPanHandlers {
  onPinchPanStart: (pointers: PinchPanPointerInput[]) => void;
  onPinchPanMove: (pointers: PinchPanPointerInput[]) => void;
  onPinchPanEnd: () => void;
}

export interface AnnotationOverlayContext {
  score: ScoreRecord;
  pageNum: number;
  pageWidth: number;
  pageHeight: number;
  isAnnotating: boolean;
  showAnnotations: boolean;
  zoomScale: number;
  pinchHandlers: PinchPanHandlers;
  multiTouchActiveRef?: { current: boolean };
  registerMultiTouchAbort?: (listener: () => void) => () => void;
}

export interface ReaderViewProps {
  score: ScoreRecord;
  settings: AppSettings;
  initialPage?: number;
  setlist?: Setlist | null;
  setlistScores?: ScoreRecord[];
  setlistIndex?: number;
  onSelectSetlistScore?: (nextIndex: number, targetPage: number) => void;
  onBackToLibrary: () => void;
  onUpdateScore: (scoreId: string, patch: ScoreMetadataPatch) => void | Promise<void>;
  onPageChange?: (pageNum: number) => void;
  onPageCountReady?: (pageCount: number) => void;
  onVisiblePagesChange?: (pages: number[]) => void;
  onOpenSettings: () => void;
  onPlaySavedPitch?: (pitch: SavedPitch) => void;
  isAnnotating?: boolean;
  onAnnotatingChange?: (annotating: boolean) => void;
  showAnnotations?: boolean;
  onShowAnnotationsChange?: (visible: boolean) => void;
  metronomeOpen?: boolean;
  onMetronomeOpenChange?: (open: boolean) => void;
  pianoOpen?: boolean;
  onPianoOpenChange?: (open: boolean) => void;
  modalOpen?: boolean;
  restoreEpoch?: number;
  annotationsReady?: boolean;
  onError?: (message: string) => void;
  onTwoFingerGesture?: (gesture: TwoFingerGestureType) => void;
  initialZoomScale?: number;
  onZoomScaleChange?: (scale: number) => void;
  initialHalfPageMode?: boolean | null;
  onHalfPageModeChange?: (enabled: boolean) => void;
  renderPageOverlay?: (ctx: AnnotationOverlayContext) => ReactNode;
  annotationToolbarSlot?: ReactNode;
  metronomeSlot?: ReactNode;
  pianoSlot?: ReactNode;
}

interface ViewTransform {
  scale: number;
  panX: number;
  panY: number;
}

interface PendingScrollAnchorState {
  anchor: ScrollFocalAnchor;
  fallbackLeft: number;
  fallbackTop: number;
  usesDomOrBoxes: boolean;
}

function readLiveDomScrollFrames(sc: HTMLElement): ScrollFrameRectMetric[] | null {
  const scRect = sc.getBoundingClientRect();
  if (scRect.width <= 0 || scRect.height <= 0) return null;
  const frameEls = Array.from(
    sc.querySelectorAll('.reader-scroll-flow > .reader-crop-frame[data-page-num]'),
  ) as HTMLElement[];
  if (frameEls.length === 0) return null;

  const metrics: ScrollFrameRectMetric[] = [];
  for (const el of frameEls) {
    const pageNum = Number(el.getAttribute('data-page-num'));
    if (!Number.isFinite(pageNum) || pageNum < 1) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    metrics.push({
      pageNum,
      contentLeft: sc.scrollLeft + (rect.left - scRect.left),
      contentTop: sc.scrollTop + (rect.top - scRect.top),
      width: rect.width,
      height: rect.height,
    });
  }
  return metrics.length > 0 ? metrics : null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  if (!el) return false;
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  ) {
    return true;
  }
  return Boolean(el.closest('input, textarea, [contenteditable="true"]'));
}

const IDENTITY_TRANSFORM: ViewTransform = { scale: 1, panX: 0, panY: 0 };

function clampZoomScale(scale: number | undefined): number {
  if (scale === undefined || !Number.isFinite(scale)) return 1;
  const clamped = Math.max(1, Math.min(4, scale));
  return clamped <= 1.01 ? 1 : clamped;
}

function resolveHalfPageMode(
  initialHalfPageMode: boolean | null | undefined,
  halfPageModeDefault: boolean,
): boolean {
  return initialHalfPageMode !== null && initialHalfPageMode !== undefined
    ? initialHalfPageMode
    : halfPageModeDefault;
}

function RenderedCanvasMirror({
  rendered,
  width,
  height,
  onEvicted,
}: {
  rendered: RenderedPage | null;
  width: number;
  height: number;
  onEvicted?: (evicted: RenderedPage) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useLayoutEffect(() => {
    const target = canvasRef.current;
    if (!target || !rendered) return;
    if (rendered.canvas.width === 0 || rendered.canvas.height === 0) {
      onEvicted?.(rendered);
      return;
    }
    if (
      target.width !== rendered.pixelWidth ||
      target.height !== rendered.pixelHeight
    ) {
      target.width = rendered.pixelWidth;
      target.height = rendered.pixelHeight;
    }
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(rendered.canvas, 0, 0);
  }, [rendered, onEvicted]);

  return (
    <canvas
      ref={canvasRef}
      className="reader-page-canvas"
      style={{ width, height }}
    />
  );
}

export function ReaderView({
  score,
  settings,
  initialPage,
  setlist = null,
  setlistScores = [],
  setlistIndex = 0,
  onSelectSetlistScore,
  onBackToLibrary,
  onUpdateScore,
  onPageChange,
  onPageCountReady,
  onVisiblePagesChange,
  onOpenSettings,
  onPlaySavedPitch,
  isAnnotating: controlledAnnotating,
  onAnnotatingChange,
  showAnnotations: controlledShowAnnotations,
  onShowAnnotationsChange,
  metronomeOpen: controlledMetronomeOpen,
  onMetronomeOpenChange,
  pianoOpen: controlledPianoOpen,
  onPianoOpenChange,
  modalOpen = false,
  restoreEpoch = 0,
  annotationsReady: _annotationsReady = true,
  onError,
  onTwoFingerGesture,
  initialZoomScale,
  onZoomScaleChange,
  initialHalfPageMode,
  onHalfPageModeChange,
  renderPageOverlay,
  annotationToolbarSlot,
  metronomeSlot,
  pianoSlot,
}: ReaderViewProps) {
  const { t } = useI18n();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? window.innerWidth : 780,
    height: typeof window !== 'undefined' ? window.innerHeight : 1160,
  });

  const readingMode = settings.readingMode ?? 'page';
  const isScrollMode = readingMode !== 'page';

  // PDF document & rendering state
  const [pdfDoc, setPdfDoc] = useState<PdfScoreDocument | null>(null);
  const [loadErrorCode, setLoadErrorCode] = useState<'load' | 'empty' | 'render' | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [pageCount, setPageCount] = useState(Math.max(1, score.pageCount || 1));
  const [currentPage, setCurrentPage] = useState(Math.max(1, score.lastPage || 1));
  const [renderedCurrent, setRenderedCurrent] = useState<RenderedPage | null>(null);
  const [renderedNext, setRenderedNext] = useState<RenderedPage | null>(null);
  const [renderedPagesMap, setRenderedPagesMap] = useState<Record<number, RenderedPage>>({});
  const [pageDimensionsMap, setPageDimensionsMap] = useState<
    Record<number, { width: number; height: number }>
  >({});
  const [dimensionsLoadedUpTo, setDimensionsLoadedUpTo] = useState(0);
  const [scrollPos, setScrollPos] = useState(0);
  const [renderEpoch, setRenderEpoch] = useState(0);
  const retriedEvictedRef = useRef<WeakSet<RenderedPage>>(new WeakSet());
  const handleCanvasEvicted = useCallback((evicted: RenderedPage) => {
    if (retriedEvictedRef.current.has(evicted)) return;
    retriedEvictedRef.current.add(evicted);
    setRenderEpoch((n) => n + 1);
  }, []);

  // Reader UI state
  const [hudVisible, setHudVisible] = useState(false);
  const [hudHeights, setHudHeights] = useState<{ top: number; bottom: number }>({
    top: 0,
    bottom: 0,
  });
  const handleHudHeightsChange = useCallback(
    (next: { top: number; bottom: number }) => {
      setHudHeights((prev) =>
        prev.top === next.top && prev.bottom === next.bottom ? prev : next,
      );
    },
    [],
  );
  const [halfPageMode, setHalfPageMode] = useState(() =>
    resolveHalfPageMode(initialHalfPageMode, settings.halfPageModeDefault),
  );
  const [halfTurnPending, setHalfTurnPending] = useState(false);
  const [isCropping, setIsCropping] = useState(false);
  const [cropDraftRect, setCropDraftRect] = useState<NormalizedRect>({
    x: 0.04,
    y: 0.04,
    width: 0.92,
    height: 0.92,
  });

  // Uncontrolled fallbacks for Stage 3 tool toggles
  const [uncontrolledAnnotating, setUncontrolledAnnotating] = useState(false);
  const [uncontrolledShowAnnotations, setUncontrolledShowAnnotations] = useState(true);
  const [uncontrolledMetronomeOpen, setUncontrolledMetronomeOpen] = useState(false);
  const [uncontrolledPianoOpen, setUncontrolledPianoOpen] = useState(false);

  const isAnnotating = controlledAnnotating ?? uncontrolledAnnotating;
  const showAnnotations = controlledShowAnnotations ?? uncontrolledShowAnnotations;
  const metronomeOpen = controlledMetronomeOpen ?? uncontrolledMetronomeOpen;
  const pianoOpen = controlledPianoOpen ?? uncontrolledPianoOpen;

  const setAnnotating = useCallback(
    (next: boolean) => {
      if (next) {
        setHalfTurnPending(false);
      }
      if (onAnnotatingChange) {
        onAnnotatingChange(next);
      } else {
        setUncontrolledAnnotating(next);
      }
    },
    [onAnnotatingChange],
  );

  const setShowAnnotations = useCallback(
    (next: boolean) => {
      if (onShowAnnotationsChange) {
        onShowAnnotationsChange(next);
      } else {
        setUncontrolledShowAnnotations(next);
      }
    },
    [onShowAnnotationsChange],
  );

  const setMetronomeOpen = useCallback(
    (next: boolean) => {
      if (onMetronomeOpenChange) {
        onMetronomeOpenChange(next);
      } else {
        setUncontrolledMetronomeOpen(next);
      }
    },
    [onMetronomeOpenChange],
  );

  const setPianoOpen = useCallback(
    (next: boolean) => {
      if (onPianoOpenChange) {
        onPianoOpenChange(next);
      } else {
        setUncontrolledPianoOpen(next);
      }
    },
    [onPianoOpenChange],
  );

  // Bookmarks state
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [bookmarks, setBookmarks] = useState<ScoreBookmark[]>([]);
  const [bookmarkDraft, setBookmarkDraft] = useState('');

  // Zoom / Pan state
  const initialClampedZoom = clampZoomScale(initialZoomScale);
  const [transform, setTransform] = useState<ViewTransform>(() => ({
    scale: initialClampedZoom,
    panX: 0,
    panY: 0,
  }));
  const transformRef = useRef<ViewTransform>({
    scale: initialClampedZoom,
    panX: 0,
    panY: 0,
  });
  const committedScrollScaleRef = useRef<number>(initialClampedZoom);
  const pendingScrollAnchorRef = useRef<PendingScrollAnchorState | null>(null);
  const isApplyingZoomAnchorRef = useRef(false);
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const onZoomScaleChangeRef = useRef(onZoomScaleChange);
  onZoomScaleChangeRef.current = onZoomScaleChange;
  const onHalfPageModeChangeRef = useRef(onHalfPageModeChange);
  onHalfPageModeChangeRef.current = onHalfPageModeChange;
  const updateTransform = useCallback((next: ViewTransform) => {
    transformRef.current = next;
    setTransform(next);
  }, []);

  const prevRestoreEpochRef = useRef(restoreEpoch);
  const pendingRestoreZoomHydrationRef = useRef(false);
  const prevInitialZoomOnRestoreRef = useRef(initialZoomScale);
  useEffect(() => {
    const restoreChanged = prevRestoreEpochRef.current !== restoreEpoch;
    if (restoreChanged) {
      prevRestoreEpochRef.current = restoreEpoch;
      pendingRestoreZoomHydrationRef.current = true;
    }
    const zoomPropChanged = prevInitialZoomOnRestoreRef.current !== initialZoomScale;
    prevInitialZoomOnRestoreRef.current = initialZoomScale;
    if (!restoreChanged && !(pendingRestoreZoomHydrationRef.current && zoomPropChanged)) {
      return;
    }
    if (zoomPropChanged) {
      pendingRestoreZoomHydrationRef.current = false;
    }
    if (initialZoomScale !== undefined) {
      const nextScale = clampZoomScale(initialZoomScale);
      pendingScrollAnchorRef.current = null;
      committedScrollScaleRef.current = nextScale;
      updateTransform(
        nextScale === 1
          ? IDENTITY_TRANSFORM
          : { scale: nextScale, panX: 0, panY: 0 },
      );
    }
  }, [restoreEpoch, initialZoomScale, updateTransform]);

  const prevHalfPageSyncRef = useRef({
    restoreEpoch,
    initialHalfPageMode,
    halfPageModeDefault: settings.halfPageModeDefault,
  });
  useEffect(() => {
    const prev = prevHalfPageSyncRef.current;
    if (
      prev.restoreEpoch === restoreEpoch &&
      prev.initialHalfPageMode === initialHalfPageMode &&
      prev.halfPageModeDefault === settings.halfPageModeDefault
    ) {
      return;
    }
    prevHalfPageSyncRef.current = {
      restoreEpoch,
      initialHalfPageMode,
      halfPageModeDefault: settings.halfPageModeDefault,
    };
    const resolved = resolveHalfPageMode(
      initialHalfPageMode,
      settings.halfPageModeDefault,
    );
    setHalfPageMode(resolved);
    if (!resolved) {
      setHalfTurnPending(false);
    }
  }, [restoreEpoch, initialHalfPageMode, settings.halfPageModeDefault]);

  const scrollPageLayoutsRef = useRef<
    Array<{
      pageNum: number;
      layout: ReturnType<typeof computeFittedLayout>;
    }>
  >([]);

  const captureScrollAnchor = useCallback(
    (
      clientX: number | null,
      clientY: number | null,
      fromScale: number,
      toScale: number,
      panDx = 0,
      panDy = 0,
    ) => {
      if (!isScrollMode) return;
      if (Math.abs(toScale - fromScale) <= 1e-6) return;
      const sc = scrollContainerRef.current;
      if (!sc) return;

      const mode: 'vertical' | 'horizontal' =
        readingMode === 'horizontal' ? 'horizontal' : 'vertical';
      const scRect = sc.getBoundingClientRect();
      const clientW = sc.clientWidth || viewportSizeRef.current.width;
      const clientH = sc.clientHeight || viewportSizeRef.current.height;
      const hasScRect = scRect.width > 0 && scRect.height > 0;

      const rawOffsetX =
        clientX !== null
          ? hasScRect
            ? clientX - scRect.left
            : clientX
          : clientW / 2;
      const rawOffsetY =
        clientY !== null
          ? hasScRect
            ? clientY - scRect.top
            : clientY
          : clientH / 2;
      const viewportOffsetX = clampNumber(rawOffsetX, 0, clientW);
      const viewportOffsetY = clampNumber(rawOffsetY, 0, clientH);
      const captureOffsetX = clampNumber(viewportOffsetX - panDx, 0, clientW);
      const captureOffsetY = clampNumber(viewportOffsetY - panDy, 0, clientH);

      const existing = pendingScrollAnchorRef.current;
      if (existing) {
        existing.anchor = {
          ...existing.anchor,
          toScale,
          viewportOffsetX,
          viewportOffsetY,
        };
        existing.fallbackLeft = Math.max(
          0,
          computeAnchoredScrollOffset(
            existing.fallbackLeft,
            captureOffsetX,
            fromScale,
            toScale,
          ) - panDx,
        );
        existing.fallbackTop = Math.max(
          0,
          computeAnchoredScrollOffset(
            existing.fallbackTop,
            captureOffsetY,
            fromScale,
            toScale,
          ) - panDy,
        );
        return;
      }

      const domFrames = readLiveDomScrollFrames(sc);
      const hasMockedScrollExtents = sc.scrollHeight > 0 || sc.scrollWidth > 0;
      const boxFrames = buildScrollFrameMetricsFromBoxes(
        scrollBoxesRef.current,
        scrollPageLayoutsRef.current,
        mode,
        clientW,
        clientH,
      );
      const sourceFrames = domFrames ?? boxFrames;
      const captured = captureScrollFocalAnchorFromFrames(
        sourceFrames,
        mode,
        sc.scrollLeft,
        sc.scrollTop,
        clientW,
        clientH,
        captureOffsetX,
        captureOffsetY,
        fromScale,
        toScale,
      );

      const anchor: ScrollFocalAnchor = captured
        ? {
            ...captured,
            viewportOffsetX,
            viewportOffsetY,
          }
        : {
            mode,
            pageNum: currentPageRef.current,
            relX: 0.5,
            relY: 0.5,
            viewportOffsetX,
            viewportOffsetY,
            fromScale,
            toScale,
          };

      pendingScrollAnchorRef.current = {
        anchor,
        fallbackLeft: Math.max(
          0,
          computeAnchoredScrollOffset(
            sc.scrollLeft,
            captureOffsetX,
            fromScale,
            toScale,
          ) - panDx,
        ),
        fallbackTop: Math.max(
          0,
          computeAnchoredScrollOffset(
            sc.scrollTop,
            captureOffsetY,
            fromScale,
            toScale,
          ) - panDy,
        ),
        usesDomOrBoxes: Boolean(domFrames || hasMockedScrollExtents),
      };
    },
    [isScrollMode, readingMode],
  );

  const resetZoom = useCallback(() => {
    const prevScale = transformRef.current.scale;
    if (Math.abs(prevScale - 1) <= 1e-6) {
      if (Math.abs(committedScrollScaleRef.current - 1) <= 1e-6) {
        pendingScrollAnchorRef.current = null;
      }
      if (transformRef.current.panX !== 0 || transformRef.current.panY !== 0) {
        updateTransform(IDENTITY_TRANSFORM);
      }
      return;
    }
    if (isScrollMode && scrollContainerRef.current && prevScale > 1.01) {
      captureScrollAnchor(null, null, prevScale, 1);
    } else if (Math.abs(committedScrollScaleRef.current - 1) <= 1e-6) {
      pendingScrollAnchorRef.current = null;
    }
    updateTransform(IDENTITY_TRANSFORM);
    onZoomScaleChangeRef.current?.(1);
  }, [captureScrollAnchor, isScrollMode, updateTransform]);

  const effectiveHalfPageMode = !isScrollMode && halfPageMode;

  useEffect(() => {
    if (isScrollMode) {
      setHalfTurnPending(false);
    }
  }, [isScrollMode]);

  const userScrolledSinceSyncRef = useRef(false);
  const pendingScrollSyncRef = useRef(false);
  const pendingSyncTargetPageRef = useRef<number | null>(null);
  const prevSyncDepsRef = useRef<{
    pdfDoc: PdfScoreDocument | null;
    readingMode: AppSettings['readingMode'];
    initialPage: number | undefined;
    setlistIndex: number;
    isScrollMode: boolean;
  } | null>(null);

  const lastPageDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLastPageRef = useRef<{ scoreId: string; page: number } | null>(null);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const onUpdateScoreRef = useRef(onUpdateScore);
  onUpdateScoreRef.current = onUpdateScore;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;

  const flushPendingLastPage = useCallback(() => {
    if (lastPageDebounceRef.current !== null) {
      clearTimeout(lastPageDebounceRef.current);
      lastPageDebounceRef.current = null;
    }
    const pending = pendingLastPageRef.current;
    if (pending) {
      pendingLastPageRef.current = null;
      void onUpdateScoreRef.current(pending.scoreId, { lastPage: pending.page });
    }
  }, []);

  useEffect(() => {
    return () => {
      flushPendingLastPage();
    };
  }, [score.id, flushPendingLastPage]);

  // Auto-close Metronome/Piano overlays when entering annotation mode
  useEffect(() => {
    if (isAnnotating) {
      if (metronomeOpen) setMetronomeOpen(false);
      if (pianoOpen) setPianoOpen(false);
    }
  }, [isAnnotating, metronomeOpen, pianoOpen, setMetronomeOpen, setPianoOpen]);

  // Keep stage dimensions measured cleanly
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Load bookmarks when score or restore epoch changes
  useEffect(() => {
    let cancelled = false;
    listBookmarks(score.id)
      .then((items) => {
        if (!cancelled) {
          setBookmarks(items);
        }
      })
      .catch(() => {
        if (!cancelled) setBookmarks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [score.id, restoreEpoch]);

  // Load PDF document whenever score file changes
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PdfScoreDocument | null = null;

    setLoadingPdf(true);
    setLoadErrorCode(null);
    setRenderedCurrent(null);
    setRenderedNext(null);
    setRenderedPagesMap({});
    setPageDimensionsMap({});
    setDimensionsLoadedUpTo(0);
    setScrollPos(0);
    setHalfTurnPending(false);
    setIsCropping(false);
    pendingScrollAnchorRef.current = null;
    pinchStateRef.current = null;
    pinchSourceRef.current = null;
    isApplyingZoomAnchorRef.current = false;
    userScrolledSinceSyncRef.current = false;
    pendingScrollSyncRef.current = false;
    pendingSyncTargetPageRef.current = null;
    if (transformRef.current.panX !== 0 || transformRef.current.panY !== 0) {
      updateTransform({
        scale: transformRef.current.scale,
        panX: 0,
        panY: 0,
      });
    }

    async function openPdf() {
      try {
        const bytes = await readPdfBytes(score.id, score.filePath);
        if (cancelled) return;
        const doc = await loadPdfDocument(bytes);
        if (cancelled) {
          await doc.destroy();
          return;
        }
        if (doc.pageCount === 0) {
          await doc.destroy();
          if (!cancelled) {
            setPdfDoc(null);
            setLoadErrorCode('empty');
          }
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        const total = doc.pageCount;
        setPageCount(total);
        onPageCountReady?.(total);

        const requestedPage =
          initialPage === -1
            ? total
            : initialPage !== undefined
              ? initialPage
              : score.lastPage || 1;
        const clamped = Math.max(1, Math.min(total, requestedPage));
        setCurrentPage(clamped);
        onPageChange?.(clamped);

        const patch: ScoreMetadataPatch = {
          lastOpenedAt: new Date().toISOString(),
          lastPage: clamped,
        };
        if (score.pageCount !== total) {
          patch.pageCount = total;
        }
        void onUpdateScore(score.id, patch);
      } catch {
        if (!cancelled) {
          setLoadErrorCode('load');
          setPdfDoc(null);
        }
      } finally {
        if (!cancelled) {
          setLoadingPdf(false);
        }
      }
    }

    void openPdf();

    return () => {
      cancelled = true;
      setPdfDoc(null);
      if (loadedDoc) {
        void loadedDoc.destroy();
      }
    };
    // Intentionally keyed to score.id & filePath so metadata updates do not reload PDF.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score.id, score.filePath]);

  // Fetch page dimensions across 1..pageCount for accurate scroll-mode geometry
  useEffect(() => {
    if (!pdfDoc) {
      setPageDimensionsMap({});
      setDimensionsLoadedUpTo(0);
      return;
    }
    let cancelled = false;
    const total = pdfDoc.pageCount;

    async function loadDimensions() {
      const batchSize = 12;
      for (let start = 1; start <= total; start += batchSize) {
        if (cancelled) return;
        const end = Math.min(total, start + batchSize - 1);
        const entries: Array<[number, { width: number; height: number }]> = [];
        await Promise.all(
          Array.from({ length: end - start + 1 }, (_, i) => start + i).map(
            async (p) => {
              try {
                const dim = await pdfDoc!.getPageDimensions(p);
                entries.push([p, { width: dim.width, height: dim.height }]);
              } catch {
                // Keep fallback dimensions if page metrics are unavailable
              }
            },
          ),
        );
        if (cancelled) return;
        if (entries.length > 0) {
          setPageDimensionsMap((prev) => {
            const next = { ...prev };
            for (const [p, dim] of entries) {
              next[p] = dim;
            }
            return next;
          });
        }
        setDimensionsLoadedUpTo(end);
      }
    }

    void loadDimensions();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc]);

  const desiredRenderPixelWidth = useMemo(() => {
    const dpr =
      typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2.5) : 1;
    const zoomBoost = transform.scale > 1.75 ? 1.5 : transform.scale > 1.2 ? 1.25 : 1;
    return Math.round(viewportSize.width * dpr * zoomBoost);
  }, [viewportSize.width, transform.scale]);

  // Crop resolution logic
  const effectiveCropMode: CropMode =
    score.crop?.mode ?? (settings.autoCropDefault ? 'auto' : 'none');

  const getCropRectForPage = useCallback(
    (pageNum: number, rendered: RenderedPage | null): NormalizedRect => {
      if (isCropping) {
        return FULL_PAGE_RECT;
      }
      if (effectiveCropMode === 'none') {
        return FULL_PAGE_RECT;
      }
      if (effectiveCropMode === 'manual') {
        return score.crop?.manualBox ?? FULL_PAGE_RECT;
      }
      return (
        score.crop?.autoCache?.[pageNum] ??
        rendered?.autoCrop ??
        pdfDoc?.getCachedAutoCrop(pageNum) ??
        FULL_PAGE_RECT
      );
    },
    [isCropping, effectiveCropMode, score.crop, pdfDoc],
  );

  const scrollPageLayouts = useMemo(() => {
    const fallbackW =
      renderedCurrent?.pageWidth ?? pageDimensionsMap[1]?.width ?? 595;
    const fallbackH =
      renderedCurrent?.pageHeight ?? pageDimensionsMap[1]?.height ?? 842;
    const zoomScale = isScrollMode ? transform.scale : 1;
    const list: Array<{
      pageNum: number;
      layout: ReturnType<typeof computeFittedLayout>;
    }> = [];
    for (let p = 1; p <= pageCount; p += 1) {
      const renderedForPage =
        renderedPagesMap[p] ?? (p === currentPage ? renderedCurrent : null);
      const pageW =
        pageDimensionsMap[p]?.width ?? renderedForPage?.pageWidth ?? fallbackW;
      const pageH =
        pageDimensionsMap[p]?.height ?? renderedForPage?.pageHeight ?? fallbackH;
      const cropRect = getCropRectForPage(p, renderedForPage);
      const layout = computeFittedLayout(
        viewportSize.width,
        viewportSize.height,
        pageW,
        pageH,
        cropRect,
        zoomScale,
      );
      list.push({ pageNum: p, layout });
    }
    return list;
  }, [
    pageCount,
    pageDimensionsMap,
    renderedPagesMap,
    renderedCurrent,
    currentPage,
    isScrollMode,
    transform.scale,
    viewportSize.width,
    viewportSize.height,
    getCropRectForPage,
  ]);
  scrollPageLayoutsRef.current = scrollPageLayouts;

  const { boxes: scrollBoxes } = useMemo(() => {
    const axis = readingMode === 'horizontal' ? 'horizontal' : 'vertical';
    return computeScrollPageBoxes(
      scrollPageLayouts.map((item) => ({
        pageNum: item.pageNum,
        frameW: item.layout.frameW,
        frameH: item.layout.frameH,
      })),
      axis,
      SCROLL_PAGE_GAP_PX,
    );
  }, [scrollPageLayouts, readingMode]);
  const scrollBoxesRef = useRef<ScrollPageBox[]>(scrollBoxes);
  scrollBoxesRef.current = scrollBoxes;

  const scrollExtent =
    readingMode === 'horizontal'
      ? scrollContainerRef.current?.clientWidth || viewportSize.width
      : scrollContainerRef.current?.clientHeight || viewportSize.height;

  const scrollWindow = useMemo(() => {
    if (!isScrollMode) {
      return {
        visiblePages: [currentPage],
        renderWindowPages: [currentPage],
        pinnedPages: [
          currentPage - 1,
          currentPage,
          currentPage + 1,
          currentPage + 2,
        ].filter((p) => p >= 1 && p <= pageCount),
      };
    }
    return computeVisibleAndPinnedWindow(scrollBoxes, scrollPos, scrollExtent, 6);
  }, [isScrollMode, currentPage, pageCount, scrollBoxes, scrollPos, scrollExtent]);

  const renderWindowKey = scrollWindow.renderWindowPages.join(',');
  const pinnedPagesKey = scrollWindow.pinnedPages.join(',');
  const renderWindowSet = useMemo(
    () => new Set(scrollWindow.renderWindowPages),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [renderWindowKey],
  );

  useEffect(() => {
    if (!pdfDoc || !onVisiblePagesChange) return;
    onVisiblePagesChange(scrollWindow.renderWindowPages);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDoc, renderWindowKey, onVisiblePagesChange]);

  // Render visible window / current page (+ next page if half-turn split is active) and manage pinned LRU cache
  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;

    const isCancelError = (err: unknown) => {
      const name = err instanceof Error ? err.name : '';
      return name === 'RenderingCancelledException' || name === 'AbortError';
    };

    pdfDoc.setPinnedPages?.(scrollWindow.pinnedPages);

    if (isScrollMode) {
      const windowPages = scrollWindow.renderWindowPages;
      for (const p of windowPages) {
        const cached = pdfDoc.getCachedPage(p, desiredRenderPixelWidth);
        if (cached && cached.canvas.width > 0 && cached.canvas.height > 0) {
          setRenderedPagesMap((prev) =>
            prev[p] === cached ? prev : { ...prev, [p]: cached },
          );
          if (p === currentPageRef.current) {
            setRenderedCurrent(cached);
          }
        }
        void pdfDoc
          .renderPage(p, desiredRenderPixelWidth)
          .then((rendered) => {
            if (cancelled) return;
            setLoadErrorCode((prev) => (prev === 'render' ? null : prev));
            setRenderedPagesMap((prev) => ({ ...prev, [p]: rendered }));
            if (p === currentPageRef.current) {
              setRenderedCurrent(rendered);
            }
            setPageDimensionsMap((prev) =>
              prev[p]
                ? prev
                : {
                    ...prev,
                    [p]: { width: rendered.pageWidth, height: rendered.pageHeight },
                  },
            );
          })
          .catch((err) => {
            if (!cancelled && !isCancelError(err)) {
              setLoadErrorCode('render');
            }
          });
      }
      return () => {
        cancelled = true;
      };
    }

    const cachedCurr = pdfDoc.getCachedPage(currentPage, desiredRenderPixelWidth);
    if (cachedCurr && cachedCurr.canvas.width > 0 && cachedCurr.canvas.height > 0) {
      setRenderedCurrent(cachedCurr);
    }

    if (effectiveHalfPageMode && halfTurnPending && currentPage < pageCount) {
      const cachedNext = pdfDoc.getCachedPage(currentPage + 1, desiredRenderPixelWidth);
      if (cachedNext && cachedNext.canvas.width > 0 && cachedNext.canvas.height > 0) {
        setRenderedNext(cachedNext);
      }
    } else {
      setRenderedNext(null);
    }

    void pdfDoc
      .renderPage(currentPage, desiredRenderPixelWidth)
      .then((rendered) => {
        if (!cancelled) {
          setLoadErrorCode((prev) => (prev === 'render' ? null : prev));
          setRenderedCurrent(rendered);
        }
      })
      .catch((err) => {
        if (!cancelled && !isCancelError(err)) {
          setLoadErrorCode('render');
        }
      });

    if (effectiveHalfPageMode && halfTurnPending && currentPage < pageCount) {
      void pdfDoc
        .renderPage(currentPage + 1, desiredRenderPixelWidth)
        .then((rendered) => {
          if (!cancelled) {
            setRenderedNext(rendered);
          }
        })
        .catch((err) => {
          if (!cancelled && !isCancelError(err)) {
            setLoadErrorCode('render');
          }
        });
    }

    pdfDoc.prefetchAround(currentPage, desiredRenderPixelWidth);

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pdfDoc,
    isScrollMode,
    currentPage,
    pageCount,
    effectiveHalfPageMode,
    halfTurnPending,
    desiredRenderPixelWidth,
    renderEpoch,
    renderWindowKey,
    pinnedPagesKey,
  ]);

  // Apply anchored scroll offset after layout-scaled zoom updates
  useLayoutEffect(() => {
    committedScrollScaleRef.current = transform.scale;
    if (!isScrollMode) {
      pendingScrollAnchorRef.current = null;
      return;
    }
    const pending = pendingScrollAnchorRef.current;
    const sc = scrollContainerRef.current;
    if (!pending || !sc) return;

    pendingScrollAnchorRef.current = null;
    pendingScrollSyncRef.current = false;
    pendingSyncTargetPageRef.current = null;
    userScrolledSinceSyncRef.current = true;

    const clientW = sc.clientWidth || viewportSizeRef.current.width;
    const clientH = sc.clientHeight || viewportSizeRef.current.height;
    let targetLeft = pending.fallbackLeft;
    let targetTop = pending.fallbackTop;

    if (pending.usesDomOrBoxes) {
      const domFrames = readLiveDomScrollFrames(sc);
      const targetFrame =
        domFrames?.find((f) => f.pageNum === pending.anchor.pageNum) ??
        buildScrollFrameMetricsFromBoxes(
          scrollBoxesRef.current,
          scrollPageLayoutsRef.current,
          readingMode === 'horizontal' ? 'horizontal' : 'vertical',
          clientW,
          clientH,
        ).find((f) => f.pageNum === pending.anchor.pageNum);

      if (targetFrame) {
        const resolved = resolveScrollTargetFromFocalAnchor(
          pending.anchor,
          targetFrame,
          sc.scrollWidth,
          sc.scrollHeight,
          clientW,
          clientH,
        );
        targetLeft = resolved.left;
        targetTop = resolved.top;
      }
    }

    isApplyingZoomAnchorRef.current = true;
    try {
      sc.scrollLeft = targetLeft;
      sc.scrollTop = targetTop;
    } finally {
      isApplyingZoomAnchorRef.current = false;
    }

    const axisPos = readingMode === 'horizontal' ? sc.scrollLeft : sc.scrollTop;
    setScrollPos(axisPos);
    const axisExtent = readingMode === 'horizontal' ? clientW : clientH;
    const detected = findActiveScrollPage(scrollBoxesRef.current, axisPos, axisExtent);
    if (detected !== currentPageRef.current) {
      setCurrentPage(detected);
      onPageChangeRef.current?.(detected);
    }
  }, [isScrollMode, readingMode, transform.scale]);

  // Sync scroll offset when opening a score at page > 1 or switching reading modes
  useLayoutEffect(() => {
    const prev = prevSyncDepsRef.current;
    const syncInputsChanged =
      !prev ||
      prev.pdfDoc !== pdfDoc ||
      prev.readingMode !== readingMode ||
      prev.initialPage !== initialPage ||
      prev.setlistIndex !== setlistIndex ||
      prev.isScrollMode !== isScrollMode;

    const setlistTargetChanged =
      Boolean(prev) &&
      prev!.pdfDoc === pdfDoc &&
      (prev!.initialPage !== initialPage || prev!.setlistIndex !== setlistIndex);

    prevSyncDepsRef.current = {
      pdfDoc,
      readingMode,
      initialPage,
      setlistIndex,
      isScrollMode,
    };

    if (!pdfDoc || !isScrollMode) {
      pendingScrollSyncRef.current = false;
      pendingSyncTargetPageRef.current = null;
      return;
    }

    if (syncInputsChanged) {
      userScrolledSinceSyncRef.current = false;
      pendingScrollSyncRef.current = true;
      const requestedTarget =
        setlistTargetChanged && initialPage !== undefined
          ? initialPage === -1
            ? pageCount
            : Math.max(1, Math.min(pageCount, initialPage))
          : currentPageRef.current;
      pendingSyncTargetPageRef.current = requestedTarget;
    }

    const sc = scrollContainerRef.current;
    if (!sc) return;

    if (syncInputsChanged) {
      if (readingMode === 'horizontal') {
        if (sc.scrollTop !== 0) {
          sc.scrollTop = 0;
        }
      } else {
        if (sc.scrollLeft !== 0) {
          sc.scrollLeft = 0;
        }
      }
    }

    if (!pendingScrollSyncRef.current || userScrolledSinceSyncRef.current) {
      return;
    }

    const targetPage = pendingSyncTargetPageRef.current ?? currentPageRef.current;
    if (targetPage > 1 && dimensionsLoadedUpTo < targetPage) {
      return;
    }

    const box = scrollBoxesRef.current.find((b) => b.pageNum === targetPage);
    const targetPos = box ? box.start : 0;
    if (readingMode === 'horizontal') {
      if (typeof sc.scrollTo === 'function') {
        sc.scrollTo({ left: targetPos, top: 0, behavior: 'auto' });
      } else {
        sc.scrollLeft = targetPos;
      }
      if (sc.scrollTop !== 0) {
        sc.scrollTop = 0;
      }
    } else {
      if (typeof sc.scrollTo === 'function') {
        sc.scrollTo({ top: targetPos, left: 0, behavior: 'auto' });
      } else {
        sc.scrollTop = targetPos;
      }
      if (sc.scrollLeft !== 0) {
        sc.scrollLeft = 0;
      }
    }
    setScrollPos(targetPos);
    pendingScrollSyncRef.current = false;
    pendingSyncTargetPageRef.current = null;
  }, [
    pdfDoc,
    readingMode,
    initialPage,
    setlistIndex,
    isScrollMode,
    dimensionsLoadedUpTo,
    pageCount,
  ]);

  const syncActivePageFromScroll = useCallback(() => {
    if (isApplyingZoomAnchorRef.current || pendingScrollAnchorRef.current !== null) {
      return;
    }
    const sc = scrollContainerRef.current;
    if (!sc || !isScrollMode) return;
    userScrolledSinceSyncRef.current = true;
    pendingScrollSyncRef.current = false;
    pendingSyncTargetPageRef.current = null;
    const axisPos = readingMode === 'horizontal' ? sc.scrollLeft : sc.scrollTop;
    const axisExtent =
      readingMode === 'horizontal'
        ? sc.clientWidth || viewportSize.width
        : sc.clientHeight || viewportSize.height;
    setScrollPos(axisPos);
    const detected = findActiveScrollPage(scrollBoxesRef.current, axisPos, axisExtent);
    if (detected !== currentPageRef.current) {
      setCurrentPage(detected);
      onPageChangeRef.current?.(detected);
      if (lastPageDebounceRef.current !== null) {
        clearTimeout(lastPageDebounceRef.current);
      }
      pendingLastPageRef.current = { scoreId: score.id, page: detected };
      lastPageDebounceRef.current = setTimeout(() => {
        lastPageDebounceRef.current = null;
        const pending = pendingLastPageRef.current;
        if (pending && pending.scoreId === score.id) {
          pendingLastPageRef.current = null;
          void onUpdateScoreRef.current(score.id, { lastPage: pending.page });
        }
      }, 400);
    }
  }, [isScrollMode, readingMode, viewportSize.width, viewportSize.height, score.id]);

  // Persist lastPage when page changes via jump controls
  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (lastPageDebounceRef.current !== null) {
        clearTimeout(lastPageDebounceRef.current);
        lastPageDebounceRef.current = null;
      }
      pendingLastPageRef.current = null;
      const clamped = Math.max(1, Math.min(pageCount, Math.round(targetPage)));
      setHalfTurnPending(false);
      setCurrentPage(clamped);
      onPageChange?.(clamped);
      void onUpdateScore(score.id, { lastPage: clamped });

      if (isScrollMode && scrollContainerRef.current) {
        pendingScrollSyncRef.current = false;
        pendingSyncTargetPageRef.current = null;
        userScrolledSinceSyncRef.current = true;
        const sc = scrollContainerRef.current;
        const box = scrollBoxesRef.current.find((b) => b.pageNum === clamped);
        const targetPos = box ? box.start : 0;
        if (readingMode === 'horizontal') {
          if (typeof sc.scrollTo === 'function') {
            sc.scrollTo({ left: targetPos, behavior: 'auto' });
          } else {
            sc.scrollLeft = targetPos;
          }
        } else {
          if (typeof sc.scrollTo === 'function') {
            sc.scrollTo({ top: targetPos, behavior: 'auto' });
          } else {
            sc.scrollTop = targetPos;
          }
        }
        setScrollPos(targetPos);
      }
    },
    [pageCount, onPageChange, onUpdateScore, score.id, isScrollMode, readingMode],
  );

  // Sync page when navigating across repeated scores in a setlist
  useEffect(() => {
    if (!pdfDoc || initialPage === undefined) return;
    const target = initialPage === -1 ? pageCount : initialPage;
    const clamped = Math.max(1, Math.min(pageCount, target));
    setHalfTurnPending(false);
    setCurrentPage(clamped);
    onPageChange?.(clamped);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPage, setlistIndex]);

  const goNext = useCallback(() => {
    if (effectiveHalfPageMode) {
      if (halfTurnPending) {
        if (currentPage < pageCount) {
          jumpToPage(currentPage + 1);
          return;
        }
        setHalfTurnPending(false);
      } else if (currentPage < pageCount) {
        setHalfTurnPending(true);
        return;
      }
    } else if (currentPage < pageCount) {
      jumpToPage(currentPage + 1);
      return;
    }

    // At last page: advance to next piece in setlist if available
    if (
      setlist &&
      onSelectSetlistScore &&
      setlistIndex < setlistScores.length - 1
    ) {
      onSelectSetlistScore(setlistIndex + 1, 1);
    }
  }, [
    effectiveHalfPageMode,
    halfTurnPending,
    currentPage,
    pageCount,
    jumpToPage,
    setlist,
    onSelectSetlistScore,
    setlistIndex,
    setlistScores.length,
  ]);

  const goPrev = useCallback(() => {
    if (halfTurnPending) {
      setHalfTurnPending(false);
      return;
    }
    if (currentPage > 1) {
      jumpToPage(currentPage - 1);
      return;
    }
    // At page 1: move to last page of previous piece in setlist if available
    if (setlist && onSelectSetlistScore && setlistIndex > 0) {
      onSelectSetlistScore(setlistIndex - 1, -1);
    }
  }, [
    halfTurnPending,
    currentPage,
    jumpToPage,
    setlist,
    onSelectSetlistScore,
    setlistIndex,
  ]);

  // Keyboard & Bluetooth pedal support
  useEffect(() => {
    function isInputLike(el: HTMLElement | null): boolean {
      if (!el) return false;
      return (
        el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable
      );
    }

    function isInteractiveElement(el: HTMLElement | null): boolean {
      if (!el) return false;
      if (
        isInputLike(el) ||
        el.tagName === 'BUTTON' ||
        el.tagName === 'A'
      ) {
        return true;
      }
      return Boolean(el.closest('button, a, [role="button"]'));
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (modalOpen) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const target = e.target as HTMLElement | null;
      if (isInputLike(target)) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (isCropping) {
          setIsCropping(false);
        } else if (bookmarksOpen) {
          setBookmarksOpen(false);
        } else if (isAnnotating) {
          setAnnotating(false);
        } else {
          setHudVisible((prev) => !prev);
        }
        return;
      }

      if (isCropping || isAnnotating || bookmarksOpen) {
        return;
      }

      if (e.key === ' ') {
        const activeEl =
          typeof document !== 'undefined'
            ? (document.activeElement as HTMLElement | null)
            : null;
        if (isInteractiveElement(activeEl) || isInteractiveElement(target)) {
          return;
        }
        e.preventDefault();
        goNext();
        return;
      }

      if (
        e.key === 'ArrowRight' ||
        e.key === 'ArrowDown' ||
        e.key === 'PageDown'
      ) {
        e.preventDefault();
        goNext();
      } else if (
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowUp' ||
        e.key === 'PageUp'
      ) {
        e.preventDefault();
        goPrev();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    modalOpen,
    isCropping,
    bookmarksOpen,
    isAnnotating,
    setAnnotating,
    goNext,
    goPrev,
  ]);

  // Pinch-zoom & pan math shared between reading viewport and AnnotationCanvas
  const clampPan = useCallback(
    (panX: number, panY: number, scale: number): { panX: number; panY: number } => {
      if (scale <= 1.01) {
        return { panX: 0, panY: 0 };
      }
      const maxX = viewportSize.width * (scale - 1) * 0.65 + 80;
      const maxY = viewportSize.height * (scale - 1) * 0.65 + 80;
      return {
        panX: Math.max(-maxX, Math.min(maxX, panX)),
        panY: Math.max(-maxY, Math.min(maxY, panY)),
      };
    },
    [viewportSize.width, viewportSize.height],
  );

  const pinchStateRef = useRef<{
    initialDist: number;
    initialMid: PinchPoint;
    lastMid: PinchPoint;
    initialScale: number;
    initialPanX: number;
    initialPanY: number;
  } | null>(null);
  const pinchSourceRef = useRef<'stage' | 'canvas' | null>(null);

  const onPinchPanStart = useCallback((pointers: PinchPanPointerInput[]) => {
    if (pointers.length < 2) return;
    if (pinchSourceRef.current === null) {
      pinchSourceRef.current = 'canvas';
    }
    const [p1, p2] = pointers;
    const dx = p2.clientX - p1.clientX;
    const dy = p2.clientY - p1.clientY;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const mid = {
      x: (p1.clientX + p2.clientX) / 2,
      y: (p1.clientY + p2.clientY) / 2,
    };
    const current = transformRef.current;
    pinchStateRef.current = {
      initialDist: dist,
      initialMid: mid,
      lastMid: mid,
      initialScale: current.scale,
      initialPanX: current.panX,
      initialPanY: current.panY,
    };
  }, []);

  const onPinchPanMove = useCallback(
    (pointers: PinchPanPointerInput[]) => {
      if (pointers.length < 2) return;
      const [p1, p2] = pointers;
      const ps = pinchStateRef.current;
      const stage = stageRef.current;
      if (!ps || !stage) return;

      const dist = Math.max(
        1,
        Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY),
      );
      const midX = (p1.clientX + p2.clientX) / 2;
      const midY = (p1.clientY + p2.clientY) / 2;
      const panDx = midX - ps.lastMid.x;
      const panDy = midY - ps.lastMid.y;
      ps.lastMid = { x: midX, y: midY };

      const nextScale = Math.max(
        1,
        Math.min(4, ps.initialScale * (dist / ps.initialDist)),
      );

      if (isScrollMode) {
        const prevScale = transformRef.current.scale;
        const targetScale = nextScale <= 1.01 ? 1 : nextScale;
        const scaleChanged = Math.abs(targetScale - prevScale) > 1e-6;
        const sc = scrollContainerRef.current;

        if (!scaleChanged) {
          if (sc && (panDx !== 0 || panDy !== 0)) {
            const pending = pendingScrollAnchorRef.current;
            if (pending) {
              const clientW = sc.clientWidth || viewportSizeRef.current.width;
              const clientH = sc.clientHeight || viewportSizeRef.current.height;
              pending.anchor = {
                ...pending.anchor,
                viewportOffsetX: clampNumber(
                  pending.anchor.viewportOffsetX + panDx,
                  0,
                  clientW,
                ),
                viewportOffsetY: clampNumber(
                  pending.anchor.viewportOffsetY + panDy,
                  0,
                  clientH,
                ),
              };
              pending.fallbackLeft = Math.max(0, pending.fallbackLeft - panDx);
              pending.fallbackTop = Math.max(0, pending.fallbackTop - panDy);
            } else {
              const clientW = sc.clientWidth || viewportSizeRef.current.width;
              const clientH = sc.clientHeight || viewportSizeRef.current.height;
              const maxLeft =
                sc.scrollWidth > 0
                  ? Math.max(0, sc.scrollWidth - clientW)
                  : Number.POSITIVE_INFINITY;
              const maxTop =
                sc.scrollHeight > 0
                  ? Math.max(0, sc.scrollHeight - clientH)
                  : Number.POSITIVE_INFINITY;
              sc.scrollLeft = clampNumber(sc.scrollLeft - panDx, 0, maxLeft);
              sc.scrollTop = clampNumber(sc.scrollTop - panDy, 0, maxTop);
              syncActivePageFromScroll();
            }
          }
          return;
        }

        captureScrollAnchor(midX, midY, prevScale, targetScale, panDx, panDy);
        updateTransform(
          targetScale === 1
            ? IDENTITY_TRANSFORM
            : { scale: targetScale, panX: 0, panY: 0 },
        );
        onZoomScaleChangeRef.current?.(targetScale);
        return;
      }

      const prevPageScale = transformRef.current.scale;
      if (nextScale <= 1.01) {
        if (Math.abs(prevPageScale - 1) > 1e-6 || transformRef.current.panX !== 0 || transformRef.current.panY !== 0) {
          updateTransform(IDENTITY_TRANSFORM);
        }
        if (Math.abs(prevPageScale - 1) > 1e-6) {
          onZoomScaleChangeRef.current?.(1);
        }
        return;
      }

      const rect = stage.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      const contentX = (ps.initialMid.x - centerX - ps.initialPanX) / ps.initialScale;
      const contentY = (ps.initialMid.y - centerY - ps.initialPanY) / ps.initialScale;
      const rawPanX = midX - centerX - contentX * nextScale;
      const rawPanY = midY - centerY - contentY * nextScale;
      const clamped = clampPan(rawPanX, rawPanY, nextScale);

      updateTransform({
        scale: nextScale,
        panX: clamped.panX,
        panY: clamped.panY,
      });
      if (Math.abs(nextScale - prevPageScale) > 1e-6) {
        onZoomScaleChangeRef.current?.(nextScale);
      }
    },
    [captureScrollAnchor, clampPan, isScrollMode, syncActivePageFromScroll, updateTransform],
  );

  const onPinchPanEnd = useCallback(() => {
    pinchStateRef.current = null;
    pinchSourceRef.current = null;
    if (transformRef.current.scale <= 1.03) {
      resetZoom();
    } else if (
      Math.abs(transformRef.current.scale - committedScrollScaleRef.current) <= 1e-6
    ) {
      pendingScrollAnchorRef.current = null;
    }
  }, [resetZoom]);

  const pinchHandlers = useMemo<PinchPanHandlers>(
    () => ({ onPinchPanStart, onPinchPanMove, onPinchPanEnd }),
    [onPinchPanStart, onPinchPanMove, onPinchPanEnd],
  );

  // Stage-level 2-finger gesture recognition & multi-touch abort coordination
  const onTwoFingerGestureRef = useRef(onTwoFingerGesture);
  onTwoFingerGestureRef.current = onTwoFingerGesture;
  const stageTouchPointerCoordsRef = useRef<Map<number, PinchPoint>>(new Map());
  const stageMultiTouchActiveRef = useRef(false);
  const stageMultiTouchAbortListenersRef = useRef<Set<() => void>>(new Set());
  const registerMultiTouchAbort = useCallback((listener: () => void) => {
    stageMultiTouchAbortListenersRef.current.add(listener);
    return () => {
      stageMultiTouchAbortListenersRef.current.delete(listener);
    };
  }, []);

  const updateScrollTouchAction = useCallback((multiTouch: boolean) => {
    const sc = scrollContainerRef.current;
    if (!sc) return;
    sc.style.touchAction = multiTouch ? 'none' : '';
  }, []);

  const gestureRecognizerRef = useRef<TwoFingerGestureRecognizer | null>(null);
  if (!gestureRecognizerRef.current) {
    gestureRecognizerRef.current = createTwoFingerGestureRecognizer({
      enabled: false,
      onGesture: (gesture) => {
        onTwoFingerGestureRef.current?.(gesture);
      },
    });
  }

  useEffect(() => {
    return () => {
      gestureRecognizerRef.current?.destroy();
    };
  }, []);

  const gesturesActive =
    settings.twoFingerGesturesEnabled &&
    Boolean(onTwoFingerGesture) &&
    !isCropping &&
    !modalOpen &&
    !bookmarksOpen &&
    !loadingPdf &&
    loadErrorCode === null;

  useEffect(() => {
    gestureRecognizerRef.current?.setEnabled(gesturesActive);
  }, [gesturesActive]);

  useEffect(() => {
    gestureRecognizerRef.current?.reset();
    stageTouchPointerCoordsRef.current.clear();
    stageMultiTouchActiveRef.current = false;
    updateScrollTouchAction(false);
  }, [score.id, updateScrollTouchAction]);

  // Reading mode pointer gesture state (tap zones, swipe, 1-finger pan, 2-finger pinch)
  const activePointersRef = useRef<Map<number, PinchPoint>>(new Map());
  const singleGestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    initialPanX: number;
    initialPanY: number;
    hadMultiTouch: boolean;
    moved: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; time: number } | null>(null);

  function toPinchInputs(): PinchPanPointerInput[] {
    return Array.from(activePointersRef.current.entries()).map(
      ([pointerId, pt]) => ({
        pointerId,
        clientX: pt.x,
        clientY: pt.y,
      }),
    );
  }

  function toStageTouchPinchInputs(): PinchPanPointerInput[] {
    return Array.from(stageTouchPointerCoordsRef.current.entries()).map(
      ([pointerId, pt]) => ({
        pointerId,
        clientX: pt.x,
        clientY: pt.y,
      }),
    );
  }

  const clearStagePointers = useCallback(() => {
    if (pinchStateRef.current) {
      onPinchPanEnd();
    }
    activePointersRef.current.clear();
    singleGestureRef.current = null;
    stageTouchPointerCoordsRef.current.clear();
    stageMultiTouchActiveRef.current = false;
    updateScrollTouchAction(false);
  }, [onPinchPanEnd, updateScrollTouchAction]);

  useEffect(() => {
    if (isAnnotating || isCropping) {
      if (pinchStateRef.current) {
        onPinchPanEnd();
      }
      activePointersRef.current.clear();
      singleGestureRef.current = null;
      updateScrollTouchAction(false);
    }
  }, [isAnnotating, isCropping, onPinchPanEnd, updateScrollTouchAction]);

  useEffect(() => {
    const handleBlur = () => {
      clearStagePointers();
      gestureRecognizerRef.current?.reset();
    };
    window.addEventListener('blur', handleBlur);
    return () => window.removeEventListener('blur', handleBlur);
  }, [clearStagePointers]);

  function isIgnoredStageTarget(target: EventTarget | null): boolean {
    return (
      target instanceof Element &&
      Boolean(target.closest('.notl-sare-text-popover, .notl-sare-selection-handle'))
    );
  }

  function handleStagePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (isIgnoredStageTarget(e.target)) return;
    if (e.pointerType !== 'mouse' && e.button === 2) return;

    if (e.pointerType !== 'mouse') {
      stageTouchPointerCoordsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (stageTouchPointerCoordsRef.current.size >= 2) {
        stageMultiTouchActiveRef.current = true;
        updateScrollTouchAction(true);
        for (const listener of stageMultiTouchAbortListenersRef.current) {
          listener();
        }
        if (isAnnotating && !isCropping && pinchSourceRef.current === null) {
          pinchSourceRef.current = 'stage';
          onPinchPanStart(toStageTouchPinchInputs());
        }
      }
      gestureRecognizerRef.current?.onPointerDown({
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    }

    if (isAnnotating || isCropping) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const pt = { x: e.clientX, y: e.clientY };
    activePointersRef.current.set(e.pointerId, pt);

    if (!isScrollMode || activePointersRef.current.size >= 2) {
      const captureIds =
        activePointersRef.current.size >= 2
          ? Array.from(activePointersRef.current.keys())
          : [e.pointerId];
      for (const pid of captureIds) {
        try {
          e.currentTarget.setPointerCapture(pid);
        } catch {
          // Ignore synthetic events in tests that lack pointer capture.
        }
      }
    }

    if (activePointersRef.current.size === 1) {
      singleGestureRef.current = {
        pointerId: e.pointerId,
        startX: pt.x,
        startY: pt.y,
        startTime: performance.now(),
        initialPanX: transformRef.current.panX,
        initialPanY: transformRef.current.panY,
        hadMultiTouch: false,
        moved: false,
      };
    } else if (activePointersRef.current.size === 2) {
      if (singleGestureRef.current) {
        singleGestureRef.current.hadMultiTouch = true;
      }
      pinchSourceRef.current = 'stage';
      onPinchPanStart(toPinchInputs());
    } else if (singleGestureRef.current) {
      singleGestureRef.current.hadMultiTouch = true;
    }
  }

  function handleStagePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (isIgnoredStageTarget(e.target)) return;

    if (e.pointerType !== 'mouse') {
      if (stageTouchPointerCoordsRef.current.has(e.pointerId)) {
        stageTouchPointerCoordsRef.current.set(e.pointerId, {
          x: e.clientX,
          y: e.clientY,
        });
      }
      gestureRecognizerRef.current?.onPointerMove({
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    }

    if (isAnnotating) {
      if (
        !isCropping &&
        pinchSourceRef.current === 'stage' &&
        stageTouchPointerCoordsRef.current.size >= 2
      ) {
        onPinchPanMove(toStageTouchPinchInputs());
      }
      return;
    }
    if (isCropping) return;
    if (!activePointersRef.current.has(e.pointerId)) return;

    const pt = { x: e.clientX, y: e.clientY };
    activePointersRef.current.set(e.pointerId, pt);

    if (activePointersRef.current.size >= 2) {
      onPinchPanMove(toPinchInputs());
      return;
    }

    const g = singleGestureRef.current;
    if (!g || g.pointerId !== e.pointerId || g.hadMultiTouch) return;

    const dx = pt.x - g.startX;
    const dy = pt.y - g.startY;
    if (Math.hypot(dx, dy) > 10) {
      g.moved = true;
    }

    if (!isScrollMode && transformRef.current.scale > 1.05) {
      const clamped = clampPan(
        g.initialPanX + dx,
        g.initialPanY + dy,
        transformRef.current.scale,
      );
      updateTransform({
        scale: transformRef.current.scale,
        panX: clamped.panX,
        panY: clamped.panY,
      });
    }
  }

  function releaseStagePointerCapture(e: ReactPointerEvent<HTMLDivElement>) {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore capture release errors in synthetic environments.
    }
  }

  function handleStagePointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.pointerType !== 'mouse' && e.button === 2) return;
    releaseStagePointerCapture(e);

    if (e.pointerType !== 'mouse') {
      const hadStageTouchPinch =
        pinchSourceRef.current === 'stage' &&
        stageTouchPointerCoordsRef.current.size >= 2;
      stageTouchPointerCoordsRef.current.delete(e.pointerId);
      if (stageTouchPointerCoordsRef.current.size < 2) {
        updateScrollTouchAction(false);
      }
      if (stageTouchPointerCoordsRef.current.size === 0) {
        stageMultiTouchActiveRef.current = false;
      }
      if (
        isAnnotating &&
        hadStageTouchPinch &&
        stageTouchPointerCoordsRef.current.size < 2
      ) {
        onPinchPanEnd();
      }
      if (!isIgnoredStageTarget(e.target)) {
        gestureRecognizerRef.current?.onPointerUp({
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          clientX: e.clientX,
          clientY: e.clientY,
        });
      }
    }

    if (isAnnotating || isCropping) {
      activePointersRef.current.delete(e.pointerId);
      return;
    }

    const wasPinching = activePointersRef.current.size >= 2;
    activePointersRef.current.delete(e.pointerId);

    if (wasPinching && activePointersRef.current.size < 2) {
      onPinchPanEnd();
    }

    const g = singleGestureRef.current;
    if (activePointersRef.current.size === 0) {
      singleGestureRef.current = null;
    }

    if (!g || g.pointerId !== e.pointerId || g.hadMultiTouch) {
      return;
    }

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    const dist = Math.hypot(dx, dy);
    const elapsed = performance.now() - g.startTime;

    if (isScrollMode) {
      if (dist < 14 && elapsed < 380) {
        setHudVisible((prev) => !prev);
      }
      return;
    }

    // Swipe navigation when not zoomed
    if (
      settings.swipeEnabled &&
      transformRef.current.scale <= 1.05 &&
      Math.abs(dx) >= 48 &&
      Math.abs(dx) > Math.abs(dy) * 1.25 &&
      elapsed < 700
    ) {
      if (dx < 0) {
        goNext();
      } else {
        goPrev();
      }
      return;
    }

    // Tap / Double-tap
    if (dist < 14 && elapsed < 380) {
      const now = performance.now();
      const prevTap = lastTapRef.current;
      if (
        prevTap &&
        now - prevTap.time < 280 &&
        Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) < 32
      ) {
        lastTapRef.current = null;
        if (transformRef.current.scale > 1.05) {
          resetZoom();
          return;
        }
      } else {
        lastTapRef.current = { x: e.clientX, y: e.clientY, time: now };
      }

      if (!settings.tapZonesEnabled) {
        setHudVisible((prev) => !prev);
        return;
      }

      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      if (transformRef.current.scale > 1.05) {
        if (relX >= 0.25 && relX <= 0.75) {
          setHudVisible((prev) => !prev);
        }
        return;
      }
      if (relX < 0.25) {
        goPrev();
      } else if (relX > 0.75) {
        goNext();
      } else {
        setHudVisible((prev) => !prev);
      }
    }
  }

  function handleStagePointerCancel(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.pointerType !== 'mouse' && e.button === 2) return;
    releaseStagePointerCapture(e);
    if (e.pointerType !== 'mouse') {
      const hadStageTouchPinch =
        pinchSourceRef.current === 'stage' &&
        stageTouchPointerCoordsRef.current.size >= 2;
      stageTouchPointerCoordsRef.current.delete(e.pointerId);
      if (stageTouchPointerCoordsRef.current.size < 2) {
        updateScrollTouchAction(false);
      }
      if (stageTouchPointerCoordsRef.current.size === 0) {
        stageMultiTouchActiveRef.current = false;
      }
      if (
        isAnnotating &&
        hadStageTouchPinch &&
        stageTouchPointerCoordsRef.current.size < 2
      ) {
        onPinchPanEnd();
      }
      gestureRecognizerRef.current?.onPointerCancel({
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    }
    const wasPinching = activePointersRef.current.size >= 2;
    activePointersRef.current.delete(e.pointerId);
    if (wasPinching && activePointersRef.current.size < 2) {
      onPinchPanEnd();
    }
    if (activePointersRef.current.size === 0) {
      singleGestureRef.current = null;
    }
  }

  function handleStageLostPointerCapture(e: ReactPointerEvent<HTMLDivElement>) {
    if (stageTouchPointerCoordsRef.current.has(e.pointerId)) {
      const hadStageTouchPinch =
        pinchSourceRef.current === 'stage' &&
        stageTouchPointerCoordsRef.current.size >= 2;
      stageTouchPointerCoordsRef.current.delete(e.pointerId);
      if (stageTouchPointerCoordsRef.current.size < 2) {
        updateScrollTouchAction(false);
      }
      if (stageTouchPointerCoordsRef.current.size === 0) {
        stageMultiTouchActiveRef.current = false;
      }
      if (
        isAnnotating &&
        hadStageTouchPinch &&
        stageTouchPointerCoordsRef.current.size < 2
      ) {
        onPinchPanEnd();
      }
    }
    if (!activePointersRef.current.has(e.pointerId)) {
      return;
    }
    const wasPinching = activePointersRef.current.size >= 2;
    activePointersRef.current.delete(e.pointerId);
    if (wasPinching && activePointersRef.current.size < 2) {
      onPinchPanEnd();
    }
    if (activePointersRef.current.size === 0) {
      singleGestureRef.current = null;
    }
  }

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    function handleTouchStart(e: TouchEvent) {
      if (e.touches.length < 2) return;
      if (
        isCropping ||
        modalOpen ||
        bookmarksOpen ||
        loadingPdf ||
        loadErrorCode !== null
      ) {
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (
        e.target instanceof Element &&
        e.target.closest(
          'button, input, textarea, select, [role="dialog"], .reader-hud-layer, .reader-slot-toolbar, .reader-slot-top-floating, .reader-slot-bottom-floating',
        )
      ) {
        return;
      }
      e.preventDefault();
    }

    stage.addEventListener('touchstart', handleTouchStart, { passive: false });
    return () => stage.removeEventListener('touchstart', handleTouchStart);
  }, [isCropping, modalOpen, bookmarksOpen, loadingPdf, loadErrorCode]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    function handleWheel(e: WheelEvent) {
      if (isCropping) return;

      if (isScrollMode) {
        if (e.ctrlKey) {
          if (Math.abs(e.deltaY) === 0) return;
          e.preventDefault();
          const prevScale = transformRef.current.scale;
          const factor = e.deltaY < 0 ? 1.12 : 0.89;
          const rawNext = Math.max(1, Math.min(4, prevScale * factor));
          const nextScale = rawNext <= 1.02 ? 1 : rawNext;
          if (Math.abs(nextScale - prevScale) <= 1e-6) {
            return;
          }
          captureScrollAnchor(
            e.clientX > 0 ? e.clientX : null,
            e.clientY > 0 ? e.clientY : null,
            prevScale,
            nextScale,
          );
          updateTransform(
            nextScale === 1
              ? IDENTITY_TRANSFORM
              : { scale: nextScale, panX: 0, panY: 0 },
          );
          onZoomScaleChangeRef.current?.(nextScale);
          return;
        }

        if (readingMode === 'horizontal' && Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          const sc = scrollContainerRef.current;
          if (sc) {
            sc.scrollLeft = Math.max(0, sc.scrollLeft + e.deltaY + e.deltaX);
            syncActivePageFromScroll();
          }
        }
        return;
      }

      if (!e.ctrlKey && Math.abs(e.deltaY) === 0) return;
      if (!e.ctrlKey && transformRef.current.scale <= 1.01) return;
      e.preventDefault();
      const prevScale = transformRef.current.scale;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const rawNext = Math.max(1, Math.min(4, prevScale * factor));
      const nextScale = rawNext <= 1.02 ? 1 : rawNext;
      if (Math.abs(nextScale - prevScale) <= 1e-6) {
        return;
      }
      if (nextScale === 1) {
        resetZoom();
        return;
      }
      if (e.ctrlKey && (e.clientX > 0 || e.clientY > 0)) {
        const rect = stageEl!.getBoundingClientRect();
        const hasStageRect = rect.width > 0 && rect.height > 0;
        const centerX = hasStageRect
          ? rect.left + rect.width / 2
          : viewportSize.width / 2;
        const centerY = hasStageRect
          ? rect.top + rect.height / 2
          : viewportSize.height / 2;
        const cx = e.clientX - centerX;
        const cy = e.clientY - centerY;
        const ratio = nextScale / prevScale;
        const rawPanX = cx - (cx - transformRef.current.panX) * ratio;
        const rawPanY = cy - (cy - transformRef.current.panY) * ratio;
        const clamped = clampPan(rawPanX, rawPanY, nextScale);
        updateTransform({ scale: nextScale, panX: clamped.panX, panY: clamped.panY });
        onZoomScaleChangeRef.current?.(nextScale);
        return;
      }
      const clamped = clampPan(
        transformRef.current.panX,
        transformRef.current.panY,
        nextScale,
      );
      updateTransform({ scale: nextScale, panX: clamped.panX, panY: clamped.panY });
      onZoomScaleChangeRef.current?.(nextScale);
    }

    stageEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', handleWheel);
  }, [
    isCropping,
    isScrollMode,
    readingMode,
    captureScrollAnchor,
    clampPan,
    resetZoom,
    updateTransform,
    syncActivePageFromScroll,
    viewportSize.width,
    viewportSize.height,
  ]);

  const enterManualCrop = useCallback(() => {
    resetZoom();
    setCropDraftRect(
      clampNormalizedRect(
        score.crop?.manualBox ??
          renderedCurrent?.autoCrop ?? {
            x: 0.04,
            y: 0.04,
            width: 0.92,
            height: 0.92,
          },
        0.15,
      ),
    );
    setIsCropping(true);
    setHudVisible(false);
  }, [resetZoom, score.crop?.manualBox, renderedCurrent?.autoCrop]);

  function handleSelectCropMode(mode: CropMode) {
    if (mode === 'manual' && !score.crop?.manualBox) {
      enterManualCrop();
      return;
    }
    const nextCrop: CropSettings = {
      mode,
      manualBox: score.crop?.manualBox,
      autoCache: score.crop?.autoCache,
    };
    void onUpdateScore(score.id, { crop: nextCrop });
  }

  function handleApplyManualCrop(rect: NormalizedRect) {
    const nextCrop: CropSettings = {
      mode: 'manual',
      manualBox: rect,
      autoCache: score.crop?.autoCache,
    };
    void onUpdateScore(score.id, { crop: nextCrop });
    setIsCropping(false);
  }

  async function handleAddBookmark(e: FormEvent) {
    e.preventDefault();
    const label =
      bookmarkDraft.trim() ||
      formatMessage(t.common.pageOf, { page: currentPage, total: pageCount });
    try {
      const created = await upsertBookmark({
        scoreId: score.id,
        pageNum: currentPage,
        label,
      });
      setBookmarks((prev) =>
        [...prev.filter((b) => b.id !== created.id), created].sort(
          (a, b) => a.pageNum - b.pageNum,
        ),
      );
      setBookmarkDraft('');
    } catch {
      onError?.(t.errors.bookmarkActionFailed);
    }
  }

  async function handleDeleteBookmark(id: string) {
    try {
      await deleteBookmark(id);
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
    } catch {
      onError?.(t.errors.bookmarkActionFailed);
    }
  }

  const loadErrorMessage =
    loadErrorCode === 'empty'
      ? t.errors.emptyPdf
      : loadErrorCode === 'render'
        ? t.errors.renderFailed
        : loadErrorCode === 'load'
          ? t.reader.loadError
          : null;

  const currCrop = getCropRectForPage(currentPage, renderedCurrent);
  const currLayout = computeFittedLayout(
    viewportSize.width,
    viewportSize.height,
    renderedCurrent?.pageWidth ?? 595,
    renderedCurrent?.pageHeight ?? 842,
    currCrop,
  );

  const nextPageNum = Math.min(pageCount, currentPage + 1);
  const nextCrop = getCropRectForPage(nextPageNum, renderedNext);
  const nextLayout = computeFittedLayout(
    viewportSize.width,
    viewportSize.height,
    renderedNext?.pageWidth ?? renderedCurrent?.pageWidth ?? 595,
    renderedNext?.pageHeight ?? renderedCurrent?.pageHeight ?? 842,
    nextCrop,
  );

  const showHalfSplit =
    !isScrollMode &&
    effectiveHalfPageMode &&
    halfTurnPending &&
    currentPage < pageCount &&
    !isCropping;
  const splitFrameW = Math.max(currLayout.frameW, nextLayout.frameW);
  const splitFrameH = Math.max(currLayout.frameH, nextLayout.frameH);

  return (
    <div
      className="reader-root"
      onContextMenu={(e) => {
        if (!isEditableTarget(e.target)) {
          e.preventDefault();
        }
      }}
    >
      <div
        ref={stageRef}
        className={`reader-stage ${isScrollMode ? 'is-scroll-mode' : ''}`}
        onContextMenu={(e) => {
          if (!isEditableTarget(e.target)) {
            e.preventDefault();
          }
        }}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerCancel}
        onLostPointerCapture={handleStageLostPointerCapture}
      >
        {loadingPdf && !renderedCurrent ? (
          <div className="reader-loading-state">
            <span>{t.reader.loadingScore}</span>
          </div>
        ) : loadErrorMessage ? (
          <div className="reader-loading-state">
            <span>{loadErrorMessage}</span>
            <button type="button" className="hud-btn" onClick={onBackToLibrary}>
              {t.common.back}
            </button>
          </div>
        ) : isScrollMode ? (
          <div
            ref={scrollContainerRef}
            className={`reader-scroll-container is-${readingMode}`}
            data-zoom-scale={transform.scale}
            onScroll={syncActivePageFromScroll}
          >
            <div
              className={`reader-scroll-flow is-${readingMode}`}
              style={{
                flexDirection: readingMode === 'horizontal' ? 'row' : 'column',
                gap: `${SCROLL_PAGE_GAP_PX}px`,
              }}
            >
              {scrollPageLayouts.map(({ pageNum, layout }) => {
                const inWindow = renderWindowSet.has(pageNum);
                const cachedFallback = inWindow
                  ? pdfDoc?.getCachedPage(pageNum, desiredRenderPixelWidth) ?? null
                  : null;
                const rendered =
                  renderedPagesMap[pageNum] ??
                  (pageNum === currentPage ? renderedCurrent : null) ??
                  cachedFallback;
                const croppingThisPage = isCropping && pageNum === currentPage;
                return (
                  <div
                    key={pageNum}
                    data-page-num={pageNum}
                    className={`reader-crop-frame ${croppingThisPage ? 'is-cropping' : ''}`}
                    style={{
                      width: layout.frameW,
                      height: layout.frameH,
                      flexShrink: 0,
                    }}
                  >
                    <div
                      className="reader-page-surface paper-tinted"
                      style={{
                        width: layout.fullW,
                        height: layout.fullH,
                        left: layout.offsetX,
                        top: layout.offsetY,
                      }}
                    >
                      {inWindow && rendered && (
                        <RenderedCanvasMirror
                          rendered={rendered}
                          width={layout.fullW}
                          height={layout.fullH}
                          onEvicted={handleCanvasEvicted}
                        />
                      )}
                      {inWindow && renderPageOverlay && !isCropping && (
                        <div
                          className="reader-overlay-layer"
                          style={{ pointerEvents: isAnnotating ? 'auto' : 'none' }}
                        >
                          {renderPageOverlay({
                            score,
                            pageNum,
                            pageWidth: layout.fullW,
                            pageHeight: layout.fullH,
                            isAnnotating,
                            showAnnotations,
                            zoomScale: transform.scale,
                            pinchHandlers,
                            multiTouchActiveRef: stageMultiTouchActiveRef,
                            registerMultiTouchAbort,
                          })}
                        </div>
                      )}
                    </div>
                    {croppingThisPage && (
                      <CropOverlay
                        initialRect={cropDraftRect}
                        rect={cropDraftRect}
                        onRectChange={setCropDraftRect}
                        showControls={false}
                        onApply={handleApplyManualCrop}
                        onCancel={() => setIsCropping(false)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div
            className="reader-transform-layer"
            style={{
              transform: `translate3d(${transform.panX}px, ${transform.panY}px, 0) scale(${transform.scale})`,
            }}
          >
            {showHalfSplit ? (
              <div
                className="reader-crop-frame"
                style={{
                  width: splitFrameW,
                  height: splitFrameH,
                }}
              >
                <div className="reader-half-split">
                  <div className="reader-half-pane">
                    <div
                      className="reader-half-pane-clip"
                      style={{ width: nextLayout.frameW }}
                    >
                      <div
                        className="reader-page-surface paper-tinted"
                        style={{
                          width: nextLayout.fullW,
                          height: nextLayout.fullH,
                          left: nextLayout.offsetX,
                          top: nextLayout.offsetY,
                        }}
                      >
                        <RenderedCanvasMirror
                          rendered={renderedNext}
                          width={nextLayout.fullW}
                          height={nextLayout.fullH}
                          onEvicted={handleCanvasEvicted}
                        />
                        {showAnnotations && renderPageOverlay && (
                          <div
                            className="reader-overlay-layer"
                            style={{ pointerEvents: 'none' }}
                          >
                            {renderPageOverlay({
                              score,
                              pageNum: nextPageNum,
                              pageWidth: nextLayout.fullW,
                              pageHeight: nextLayout.fullH,
                              isAnnotating: false,
                              showAnnotations,
                              zoomScale: transform.scale,
                              pinchHandlers,
                              multiTouchActiveRef: stageMultiTouchActiveRef,
                              registerMultiTouchAbort,
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <span className="reader-half-label reader-half-label-top">
                      {formatMessage(t.reader.halfPageTopNext, {
                        page: nextPageNum,
                      })}
                    </span>
                  </div>

                  <div className="reader-half-divider" />

                  <div className="reader-half-pane">
                    <div
                      className="reader-half-pane-clip"
                      style={{ width: currLayout.frameW }}
                    >
                      <div
                        className="reader-page-surface paper-tinted"
                        style={{
                          width: currLayout.fullW,
                          height: currLayout.fullH,
                          left: currLayout.offsetX,
                          top: currLayout.offsetY - currLayout.frameH / 2,
                        }}
                      >
                        <RenderedCanvasMirror
                          rendered={renderedCurrent}
                          width={currLayout.fullW}
                          height={currLayout.fullH}
                          onEvicted={handleCanvasEvicted}
                        />
                        {showAnnotations && renderPageOverlay && (
                          <div
                            className="reader-overlay-layer"
                            style={{ pointerEvents: 'none' }}
                          >
                            {renderPageOverlay({
                              score,
                              pageNum: currentPage,
                              pageWidth: currLayout.fullW,
                              pageHeight: currLayout.fullH,
                              isAnnotating: false,
                              showAnnotations,
                              zoomScale: transform.scale,
                              pinchHandlers,
                              multiTouchActiveRef: stageMultiTouchActiveRef,
                              registerMultiTouchAbort,
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <span className="reader-half-label reader-half-label-bottom">
                      {formatMessage(t.reader.halfPageBottomCurrent, {
                        page: currentPage,
                      })}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div
                className={`reader-crop-frame ${isCropping ? 'is-cropping' : ''}`}
                style={{
                  width: currLayout.frameW,
                  height: currLayout.frameH,
                }}
              >
                <div
                  className="reader-page-surface paper-tinted"
                  style={{
                    width: currLayout.fullW,
                    height: currLayout.fullH,
                    left: currLayout.offsetX,
                    top: currLayout.offsetY,
                  }}
                >
                  <RenderedCanvasMirror
                    rendered={renderedCurrent}
                    width={currLayout.fullW}
                    height={currLayout.fullH}
                    onEvicted={handleCanvasEvicted}
                  />
                  {renderPageOverlay && !isCropping && (
                    <div
                      className="reader-overlay-layer"
                      style={{ pointerEvents: isAnnotating ? 'auto' : 'none' }}
                    >
                      {renderPageOverlay({
                        score,
                        pageNum: currentPage,
                        pageWidth: currLayout.fullW,
                        pageHeight: currLayout.fullH,
                        isAnnotating,
                        showAnnotations,
                        zoomScale: transform.scale,
                        pinchHandlers,
                        multiTouchActiveRef: stageMultiTouchActiveRef,
                        registerMultiTouchAbort,
                      })}
                    </div>
                  )}
                </div>

                {isCropping && (
                  <CropOverlay
                    initialRect={cropDraftRect}
                    rect={cropDraftRect}
                    onRectChange={setCropDraftRect}
                    showControls={false}
                    onApply={handleApplyManualCrop}
                    onCancel={() => setIsCropping(false)}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {isCropping && !loadingPdf && !loadErrorMessage && (
        <CropControlsBar
          onReset={() => setCropDraftRect({ ...FULL_PAGE_RECT })}
          onCancel={() => setIsCropping(false)}
          onApply={() => handleApplyManualCrop(cropDraftRect)}
        />
      )}

      <ReaderHud
        visible={hudVisible && !isCropping && !isAnnotating}
        score={score}
        settings={settings}
        currentPage={currentPage}
        pageCount={pageCount}
        cropMode={effectiveCropMode}
        halfPageMode={effectiveHalfPageMode}
        zoomScale={transform.scale}
        bookmarkCount={bookmarks.length}
        isAnnotating={isAnnotating}
        showAnnotations={showAnnotations}
        metronomeOpen={metronomeOpen}
        pianoOpen={pianoOpen}
        setlist={setlist}
        setlistIndex={setlistIndex}
        setlistTotal={setlistScores.length}
        onBackToLibrary={onBackToLibrary}
        onPrevPage={goPrev}
        onNextPage={goNext}
        onJumpToPage={jumpToPage}
        onPrevSetlistPiece={() => {
          if (setlist && onSelectSetlistScore && setlistIndex > 0) {
            onSelectSetlistScore(setlistIndex - 1, 1);
          }
        }}
        onNextSetlistPiece={() => {
          if (
            setlist &&
            onSelectSetlistScore &&
            setlistIndex < setlistScores.length - 1
          ) {
            onSelectSetlistScore(setlistIndex + 1, 1);
          }
        }}
        onPlaySavedPitch={onPlaySavedPitch}
        onOpenBookmarks={() => setBookmarksOpen(true)}
        onSelectCropMode={handleSelectCropMode}
        onOpenManualCropEditor={enterManualCrop}
        onOpenSettings={onOpenSettings}
        onToggleAnnotating={() => setAnnotating(!isAnnotating)}
        onToggleShowAnnotations={() => setShowAnnotations(!showAnnotations)}
        onToggleMetronome={() => setMetronomeOpen(!metronomeOpen)}
        onTogglePiano={() => setPianoOpen(!pianoOpen)}
        onToggleHalfPageMode={() => {
          if (isScrollMode) return;
          const next = !halfPageMode;
          if (!next) setHalfTurnPending(false);
          setHalfPageMode(next);
          onHalfPageModeChangeRef.current?.(next);
        }}
        onResetZoom={resetZoom}
        onHudHeightsChange={handleHudHeightsChange}
      />

      {isAnnotating && annotationToolbarSlot && (
        <div
          className="reader-slot-toolbar"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {annotationToolbarSlot}
        </div>
      )}

      {metronomeOpen && metronomeSlot && (
        <div
          className={`reader-slot-top-floating ${hudVisible && !isCropping && !isAnnotating ? 'has-hud' : ''}`}
          style={
            hudVisible && !isCropping && !isAnnotating && hudHeights.top > 0
              ? { top: Math.round(hudHeights.top + 8) }
              : undefined
          }
          onPointerDown={(e) => e.stopPropagation()}
        >
          {metronomeSlot}
        </div>
      )}

      {pianoOpen && pianoSlot && (
        <div
          className={`reader-slot-bottom-floating ${hudVisible && !isCropping && !isAnnotating ? 'has-hud' : ''}`}
          style={
            hudVisible && !isCropping && !isAnnotating && hudHeights.bottom > 0
              ? { bottom: Math.round(hudHeights.bottom + 8) }
              : undefined
          }
          onPointerDown={(e) => e.stopPropagation()}
        >
          {pianoSlot}
        </div>
      )}

      {bookmarksOpen && (
        <div
          className="bookmarks-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t.reader.bookmarks}
          onClick={(e) => {
            if (e.target === e.currentTarget) setBookmarksOpen(false);
          }}
        >
          <div className="bookmarks-drawer">
            <div className="bookmarks-drawer-head">
              <h2>{t.reader.bookmarks}</h2>
              <Tooltip content={t.common.close}>
                <button
                  type="button"
                  className="hud-btn hud-btn-icon"
                  onClick={() => setBookmarksOpen(false)}
                  aria-label={t.common.close}
                >
                  <X size={20} />
                </button>
              </Tooltip>
            </div>

            <form className="bookmark-add-form" onSubmit={handleAddBookmark}>
              <input
                type="text"
                value={bookmarkDraft}
                onChange={(e) => setBookmarkDraft(e.target.value)}
                placeholder={t.reader.bookmarkPlaceholder}
                aria-label={t.reader.addBookmark}
              />
              <button type="submit" className="hud-btn is-active">
                <BookmarkPlus size={18} />
                <span>{t.common.add}</span>
              </button>
            </form>

            <div
              className="scroll-area"
              style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}
            >
              {bookmarks.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
                  {t.reader.noBookmarks}
                </p>
              ) : (
                bookmarks.map((bm) => (
                  <div key={bm.id} className="bookmark-item">
                    <button
                      type="button"
                      className="bookmark-jump-btn"
                      onClick={() => {
                        jumpToPage(bm.pageNum);
                        setBookmarksOpen(false);
                      }}
                    >
                      <Bookmark size={16} color="var(--accent)" />
                      <span style={{ flex: 1, fontWeight: 600 }}>{bm.label}</span>
                      <span style={{ color: 'var(--text-secondary)', fontSize: '0.84rem' }}>
                        {formatMessage(t.common.pageShort, {
                          page: bm.pageNum,
                          total: pageCount,
                        })}
                      </span>
                    </button>
                    <Tooltip content={t.common.delete}>
                      <button
                        type="button"
                        className="hud-btn hud-btn-icon"
                        aria-label={t.common.delete}
                        onClick={() => void handleDeleteBookmark(bm.id)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </Tooltip>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
