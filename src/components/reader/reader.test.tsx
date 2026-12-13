import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type ScoreRecord,
  type Setlist,
} from '../../types';
import { I18nProvider } from '../../i18n';
import * as pdfModule from '../../pdf';
import * as tauriApi from '../../services/tauriApi';
import {
  AnnotationCanvas,
  createDefaultAnnotationToolState,
  type AnnotationTool,
} from '../annotations';
import {
  CropOverlay,
  DOUBLE_TAP_DISAMBIGUATION_MS,
  ReaderHud,
  ReaderView,
  SCROLL_PAGE_GAP_PX,
  computeAnchoredScrollOffset,
} from './index';

const SAMPLE_SCORE: ScoreRecord = {
  id: 'score-1',
  filePath: 'idb://pdf/sample.pdf',
  sha256: 'hash1',
  title: 'Sång till Norden',
  filename: 'sang.pdf',
  pageCount: 3,
  lastPage: 1,
  lastOpenedAt: '2026-11-22T12:00:00Z',
  favorite: false,
  tags: ['Bas'],
  crop: null,
  savedBpm: 88,
  savedTimeSignature: '3/4',
  savedPitch: { midiNotes: [47, 50] },
};

function makeFakePdfDoc(pageCount = 3) {
  const makeRendered = (pageNum: number) => ({
    pageNum,
    targetPixelWidth: 960,
    canvas: document.createElement('canvas'),
    pixelWidth: 600,
    pixelHeight: 850,
    pageWidth: 595,
    pageHeight: 842,
    autoCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
  });

  return {
    pageCount,
    getCachedPage: vi.fn((p: number) => makeRendered(p)),
    getCachedAutoCrop: vi.fn(() => ({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 })),
    getPageDimensions: vi.fn(async () => ({
      width: 595,
      height: 842,
      aspectRatio: 595 / 842,
    })),
    renderPage: vi.fn(async (p: number) => makeRendered(p)),
    getAutoCrop: vi.fn(async () => ({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 })),
    prefetchAround: vi.fn(),
    setPinnedPages: vi.fn(),
    pinPage: vi.fn(),
    unpinPage: vi.fn(),
    pinKey: vi.fn(),
    unpinKey: vi.fn(),
    clearCache: vi.fn(),
    destroy: vi.fn(async () => {}),
  };
}

describe('ReaderHud, CropOverlay & ReaderView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('displays score title, Swedish H/B starting pitch pill, and triggers controls', () => {
    const onPlaySavedPitch = vi.fn();
    const onToggleHalfPageMode = vi.fn();
    const onSelectCropMode = vi.fn();

    render(
      <I18nProvider language="sv">
        <ReaderHud
          visible={true}
          score={SAMPLE_SCORE}
          settings={DEFAULT_APP_SETTINGS}
          currentPage={2}
          pageCount={5}
          cropMode="auto"
          halfPageMode={false}
          zoomScale={1}
          bookmarkCount={2}
          isAnnotating={false}
          showAnnotations={true}
          metronomeOpen={false}
          pianoOpen={false}
          onBackToLibrary={vi.fn()}
          onPrevPage={vi.fn()}
          onNextPage={vi.fn()}
          onJumpToPage={vi.fn()}
          onPlaySavedPitch={onPlaySavedPitch}
          onOpenBookmarks={vi.fn()}
          onSelectCropMode={onSelectCropMode}
          onOpenManualCropEditor={vi.fn()}
          onOpenSettings={vi.fn()}
          onToggleAnnotating={vi.fn()}
          onToggleShowAnnotations={vi.fn()}
          onToggleMetronome={vi.fn()}
          onTogglePiano={vi.fn()}
          onToggleHalfPageMode={onToggleHalfPageMode}
          onResetZoom={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText('Sång till Norden')).toBeTruthy();
    expect(screen.getByText('Sida 2 av 5')).toBeTruthy();
    expect(screen.getByText('H2 · D3')).toBeTruthy();

    fireEvent.click(screen.getByText('H2 · D3'));
    expect(onPlaySavedPitch).toHaveBeenCalledWith({ midiNotes: [47, 50] });

    fireEvent.click(screen.getByText('Halvsidesskift'));
    expect(onToggleHalfPageMode).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('Beskär marginaler'));
    fireEvent.click(screen.getByText('Hela sidan'));
    expect(onSelectCropMode).toHaveBeenCalledWith('none');
  });

  it('renders 8 CropOverlay handles and applies clamped box', () => {
    const onApply = vi.fn();
    render(
      <I18nProvider language="sv">
        <CropOverlay
          initialRect={{ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }}
          onApply={onApply}
          onCancel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Justera övre vänstra hörnet')).toBeTruthy();
    expect(screen.getByLabelText('Justera nedre högra hörnet')).toBeTruthy();

    fireEvent.click(screen.getByText('Använd'));
    expect(onApply).toHaveBeenCalledWith({
      x: 0.1,
      y: 0.1,
      width: 0.8,
      height: 0.8,
    });
  });

  it('manages half-page turns, keyboard pedals, and setlist continuity', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    const fakeDoc = makeFakePdfDoc(3);
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      fakeDoc as unknown as pdfModule.PdfScoreDocument,
    );

    const setlist: Setlist = {
      id: 'sl-1',
      name: 'Konsert',
      createdAt: '2026-11-22T12:00:00Z',
      items: [
        { scoreId: 'score-1', position: 0 },
        { scoreId: 'score-2', position: 1 },
      ],
    };
    const score2: ScoreRecord = {
      ...SAMPLE_SCORE,
      id: 'score-2',
      title: 'Stycke två',
    };

    const onSelectSetlistScore = vi.fn();
    const onPageChange = vi.fn();

    render(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{ ...DEFAULT_APP_SETTINGS, halfPageModeDefault: true }}
          setlist={setlist}
          setlistScores={[SAMPLE_SCORE, score2]}
          setlistIndex={0}
          onSelectSetlistScore={onSelectSetlistScore}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChange}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onPageChange).toHaveBeenCalledWith(1);
    });

    // 1st ArrowRight in half-page mode opens split view (page 2 top, page 1 bottom)
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(screen.getByText('Nästa sida (s. 2) ↑')).toBeTruthy();
    expect(screen.getByText('Aktuell sida (s. 1) ↓')).toBeTruthy();

    // 2nd ArrowRight completes turn to page 2
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(onPageChange).toHaveBeenLastCalledWith(2);

    // Advance to page 3 (2 steps: half + full)
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(onPageChange).toHaveBeenLastCalledWith(3);

    // On last page (3/3), ArrowRight transitions to next piece in setlist
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(onSelectSetlistScore).toHaveBeenCalledWith(1, 1);

    // Escape toggles HUD open
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.getByText('Sång till Norden')).toBeTruthy();
  });

  it('guards RenderedCanvasMirror against 0x0 evicted canvases and triggers re-render', async () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));

    const evictedCanvas = document.createElement('canvas');
    evictedCanvas.width = 0;
    evictedCanvas.height = 0;

    const freshCanvas = document.createElement('canvas');
    freshCanvas.width = 600;
    freshCanvas.height = 850;

    let callCount = 0;
    const fakeDoc = {
      pageCount: 2,
      getCachedPage: vi.fn(() => ({
        pageNum: 1,
        targetPixelWidth: 960,
        canvas: evictedCanvas,
        pixelWidth: 600,
        pixelHeight: 850,
        pageWidth: 595,
        pageHeight: 842,
        autoCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
      })),
      getCachedAutoCrop: vi.fn(() => ({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 })),
      getPageDimensions: vi.fn(async () => ({
        width: 595,
        height: 842,
        aspectRatio: 595 / 842,
      })),
      renderPage: vi.fn(async (p: number) => {
        callCount += 1;
        return {
          pageNum: p,
          targetPixelWidth: 960,
          canvas: callCount === 1 ? evictedCanvas : freshCanvas,
          pixelWidth: 600,
          pixelHeight: 850,
          pageWidth: 595,
          pageHeight: 842,
          autoCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
        };
      }),
      getAutoCrop: vi.fn(async () => ({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 })),
      prefetchAround: vi.fn(),
      clearCache: vi.fn(),
      destroy: vi.fn(async () => {}),
    };

    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      fakeDoc as unknown as pdfModule.PdfScoreDocument,
    );

    render(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={DEFAULT_APP_SETTINGS}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(fakeDoc.renderPage).toHaveBeenCalledTimes(2);
    });
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(freshCanvas, 0, 0);
  });

  it('shows localized emptyPdf error, suppresses shortcuts when modalOpen, and renders crop controls outside transform layer', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));

    const emptyDoc = makeFakePdfDoc(0);
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValueOnce(
      emptyDoc as unknown as pdfModule.PdfScoreDocument,
    );

    const { rerender } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={DEFAULT_APP_SETTINGS}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('PDF-filen innehåller inga sidor.')).toBeTruthy();
    });

    // Switching language updates error text dynamically
    rerender(
      <I18nProvider language="en">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{ ...DEFAULT_APP_SETTINGS, language: 'en' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('The PDF file contains no pages.')).toBeTruthy();

    // Non-empty score: modalOpen suppresses Escape/arrows & CropControlsBar sits outside transform layer
    cleanup();
    const validDoc = makeFakePdfDoc(3);
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      validDoc as unknown as pdfModule.PdfScoreDocument,
    );
    const onPageChange = vi.fn();

    render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, id: 'score-valid' }}
          settings={DEFAULT_APP_SETTINGS}
          modalOpen={true}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChange}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onPageChange).toHaveBeenCalledWith(1);
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(onPageChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Sång till Norden')).toBeNull();

    // Test crop controls placement on a fresh render with modalOpen=false
    cleanup();
    const { container: c2 } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, id: 'score-crop' }}
          settings={DEFAULT_APP_SETTINGS}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(c2.querySelector('.reader-transform-layer')).toBeTruthy();
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    fireEvent.click(screen.getByLabelText('Beskär marginaler'));
    fireEvent.click(screen.getByText('Justera beskärning'));

    const controlsBar = c2.querySelector('.crop-controls-bar');
    const transformLayer = c2.querySelector('.reader-transform-layer');
    expect(controlsBar).toBeTruthy();
    expect(transformLayer?.contains(controlsBar)).toBe(false);
    expect(c2.querySelector('.reader-crop-frame.is-cropping')).toBeTruthy();
  });
});

function dispatchStageTouch(
  target: Element | Node | Window | Document,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  pointerId: number,
  clientX: number,
  clientY: number,
) {
  const evt = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX,
    clientY,
    button: type === 'pointermove' ? -1 : 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
  });
  Object.defineProperties(evt, {
    pointerId: { value: pointerId },
    pointerType: { value: 'touch' },
    isPrimary: { value: pointerId === 1 },
    pressure: { value: type === 'pointerup' || type === 'pointercancel' ? 0 : 0.5 },
  });
  fireEvent(target, evt);
}

describe('ReaderView F6 2-finger gestures & AnnotationCanvas stray-dot protection', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  });

  it('emits double and triple 2-finger gestures on stage without toggling HUD or turning pages, and respects disabled/modal states', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    const onTwoFingerGesture = vi.fn();
    const onPageChange = vi.fn();
    const { container, rerender } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{ ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: true }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChange}
          onOpenSettings={vi.fn()}
          onTwoFingerGesture={onTwoFingerGesture}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onPageChange).toHaveBeenCalledWith(1);
    });

    vi.useFakeTimers();
    const stage = container.querySelector('.reader-stage') as HTMLElement;

    const tap2 = () => {
      dispatchStageTouch(stage, 'pointerdown', 1, 200, 300);
      vi.advanceTimersByTime(15);
      dispatchStageTouch(stage, 'pointerdown', 2, 260, 300);
      vi.advanceTimersByTime(25);
      dispatchStageTouch(stage, 'pointerup', 1, 200, 300);
      dispatchStageTouch(stage, 'pointerup', 2, 260, 300);
    };

    // Double tap
    tap2();
    vi.advanceTimersByTime(95);
    tap2();
    expect(onTwoFingerGesture).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 10);
    });
    expect(onTwoFingerGesture).toHaveBeenCalledTimes(1);
    expect(onTwoFingerGesture).toHaveBeenLastCalledWith('double');
    expect(container.querySelector('.reader-hud-layer')).toBeNull();
    expect(onPageChange).toHaveBeenCalledTimes(1);

    // Triple tap emits 'triple' immediately without emitting 'double'
    onTwoFingerGesture.mockClear();
    tap2();
    vi.advanceTimersByTime(95);
    tap2();
    vi.advanceTimersByTime(95);
    tap2();
    expect(onTwoFingerGesture).toHaveBeenCalledTimes(1);
    expect(onTwoFingerGesture).toHaveBeenCalledWith('triple');
    act(() => {
      vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    });
    expect(onTwoFingerGesture).toHaveBeenCalledTimes(1);

    // Disabled when twoFingerGesturesEnabled = false
    onTwoFingerGesture.mockClear();
    rerender(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{ ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: false }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChange}
          onOpenSettings={vi.fn()}
          onTwoFingerGesture={onTwoFingerGesture}
        />
      </I18nProvider>,
    );
    tap2();
    vi.advanceTimersByTime(95);
    tap2();
    act(() => {
      vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    });
    expect(onTwoFingerGesture).not.toHaveBeenCalled();

    // Disabled when modalOpen = true
    rerender(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{ ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: true }}
          modalOpen={true}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChange}
          onOpenSettings={vi.fn()}
          onTwoFingerGesture={onTwoFingerGesture}
        />
      </I18nProvider>,
    );
    tap2();
    vi.advanceTimersByTime(95);
    tap2();
    act(() => {
      vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    });
    expect(onTwoFingerGesture).not.toHaveBeenCalled();
  });

  it('prevents stray dots, erasures, selections, and text popovers across all tools during staggered 2-finger taps (including stage-margin 2nd finger)', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
    );

    const tools: AnnotationTool[] = [
      'highlighter',
      'pen',
      'shape',
      'stamp',
      'eraser',
      'select',
      'text',
    ];

    for (const tool of tools) {
      const onChange = vi.fn();
      const onTwoFingerGesture = vi.fn();
      const initialPageAnns = {
        scoreId: SAMPLE_SCORE.id,
        pageNum: 1,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: [
          {
            kind: 'stroke' as const,
            id: 'existing-1',
            layerId: 'default',
            tool: 'pen' as const,
            points: [
              { x: 0.4, y: 0.4 },
              { x: 0.5, y: 0.4 },
            ],
            color: '#d64545',
            width: 0.004,
            opacity: 1,
          },
          {
            kind: 'text' as const,
            id: 'existing-text',
            layerId: 'default',
            position: { x: 0.4, y: 0.4 },
            text: 'Forte',
            fontSize: 0.023,
            color: '#141416',
            opacity: 1,
          },
        ],
        updatedAt: '',
      };

      const { container } = render(
        <I18nProvider language="sv">
          <ReaderView
            score={SAMPLE_SCORE}
            settings={{ ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: true }}
            isAnnotating={true}
            onBackToLibrary={vi.fn()}
            onUpdateScore={vi.fn()}
            onOpenSettings={vi.fn()}
            onTwoFingerGesture={onTwoFingerGesture}
            renderPageOverlay={(ctx) => (
              <AnnotationCanvas
                pageAnnotations={initialPageAnns}
                onChange={onChange}
                toolState={{ ...createDefaultAnnotationToolState(), tool }}
                activeLayerId="default"
                active={ctx.isAnnotating}
                showAllAnnotations={ctx.showAnnotations}
                language="sv"
                pageWidth={ctx.pageWidth}
                pageHeight={ctx.pageHeight}
                multiTouchActiveRef={ctx.multiTouchActiveRef}
                registerMultiTouchAbort={ctx.registerMultiTouchAbort}
              />
            )}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(
          container.querySelector('.notl-sare-annotation-root[data-annotation-active="true"]'),
        ).toBeTruthy();
      });

      const stage = container.querySelector('.reader-stage') as HTMLElement;
      const annRoot = container.querySelector('.notl-sare-annotation-root') as HTMLElement;
      Object.defineProperty(annRoot, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          width: 500,
          height: 707,
          right: 500,
          bottom: 707,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });

      vi.useFakeTimers();
      // Pointer 1 lands on annotation canvas directly over existing items (0.4, 0.4) -> (200, 283)
      dispatchStageTouch(annRoot, 'pointerdown', 1, 200, 283);
      vi.advanceTimersByTime(22);
      // No pre-move draft dot/stamp/selection should appear during stagger
      expect(container.querySelector('.notl-sare-selection-box')).toBeNull();
      expect(container.querySelector('.notl-sare-text-popover')).toBeNull();

      // Pointer 2 lands on outer .reader-stage margin (bypassing annRoot!)
      dispatchStageTouch(stage, 'pointerdown', 2, 10, 10);
      vi.advanceTimersByTime(25);
      dispatchStageTouch(annRoot, 'pointerup', 1, 200, 283);
      dispatchStageTouch(stage, 'pointerup', 2, 10, 10);

      // Second 2-finger tap
      vi.advanceTimersByTime(95);
      dispatchStageTouch(annRoot, 'pointerdown', 1, 200, 283);
      vi.advanceTimersByTime(22);
      dispatchStageTouch(stage, 'pointerdown', 2, 10, 10);
      vi.advanceTimersByTime(25);
      dispatchStageTouch(annRoot, 'pointerup', 1, 200, 283);
      dispatchStageTouch(stage, 'pointerup', 2, 10, 10);

      act(() => {
        vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 20);
      });

      expect(onTwoFingerGesture).toHaveBeenCalledWith('double');
      expect(onChange).not.toHaveBeenCalled();
      expect(container.querySelector('.notl-sare-selection-box')).toBeNull();
      expect(container.querySelector('.notl-sare-text-popover')).toBeNull();

      vi.useRealTimers();
      cleanup();
    }
  });

  it('clears selection box on staggered 2-finger tap with 10px Pointer-1 jitter in select and text modes and when switching tool to pen', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
    );

    const initialPageAnns = {
      scoreId: SAMPLE_SCORE.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stroke' as const,
          id: 'existing-stroke',
          layerId: 'default',
          tool: 'pen' as const,
          points: [
            { x: 0.4, y: 0.4 },
            { x: 0.5, y: 0.4 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 1,
        },
        {
          kind: 'text' as const,
          id: 'existing-text',
          layerId: 'default',
          position: { x: 0.4, y: 0.4 },
          text: 'Piano',
          fontSize: 0.023,
          color: '#141416',
          opacity: 1,
        },
      ],
      updatedAt: '',
    };

    for (const startTool of ['select', 'text'] as const) {
      const onChange = vi.fn();
      const onTwoFingerGesture = vi.fn();
      let currentTool: AnnotationTool = startTool;

      const { container, rerender } = render(
        <I18nProvider language="sv">
          <ReaderView
            score={SAMPLE_SCORE}
            settings={{ ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: true }}
            isAnnotating={true}
            onBackToLibrary={vi.fn()}
            onUpdateScore={vi.fn()}
            onOpenSettings={vi.fn()}
            onTwoFingerGesture={(gesture) => {
              onTwoFingerGesture(gesture);
              if (gesture === 'double') {
                currentTool = 'pen';
              }
            }}
            renderPageOverlay={(ctx) => (
              <AnnotationCanvas
                pageAnnotations={initialPageAnns}
                onChange={onChange}
                toolState={{ ...createDefaultAnnotationToolState(), tool: currentTool }}
                activeLayerId="default"
                active={ctx.isAnnotating}
                showAllAnnotations={ctx.showAnnotations}
                language="sv"
                pageWidth={ctx.pageWidth}
                pageHeight={ctx.pageHeight}
                multiTouchActiveRef={ctx.multiTouchActiveRef}
                registerMultiTouchAbort={ctx.registerMultiTouchAbort}
              />
            )}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(
          container.querySelector('.notl-sare-annotation-root[data-annotation-active="true"]'),
        ).toBeTruthy();
      });

      const stage = container.querySelector('.reader-stage') as HTMLElement;
      const annRoot = container.querySelector('.notl-sare-annotation-root') as HTMLElement;
      Object.defineProperty(annRoot, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          width: 500,
          height: 707,
          right: 500,
          bottom: 707,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });

      vi.useFakeTimers();

      // Tap 1: Pointer 1 lands on existing item, jitters 10px at 20ms before Pointer 2 lands at 40ms
      dispatchStageTouch(annRoot, 'pointerdown', 1, 200, 283);
      vi.advanceTimersByTime(20);
      dispatchStageTouch(annRoot, 'pointermove', 1, 210, 283);
      vi.advanceTimersByTime(20);
      dispatchStageTouch(stage, 'pointerdown', 2, 260, 283);
      expect(container.querySelector('.notl-sare-selection-box')).toBeNull();
      vi.advanceTimersByTime(25);
      dispatchStageTouch(annRoot, 'pointerup', 1, 210, 283);
      dispatchStageTouch(stage, 'pointerup', 2, 260, 283);
      expect(container.querySelector('.notl-sare-selection-box')).toBeNull();

      // Tap 2: complete 2-finger double-tap to switch to 'pen'
      vi.advanceTimersByTime(95);
      dispatchStageTouch(annRoot, 'pointerdown', 1, 200, 283);
      vi.advanceTimersByTime(20);
      dispatchStageTouch(annRoot, 'pointermove', 1, 210, 283);
      vi.advanceTimersByTime(20);
      dispatchStageTouch(stage, 'pointerdown', 2, 260, 283);
      vi.advanceTimersByTime(25);
      dispatchStageTouch(annRoot, 'pointerup', 1, 210, 283);
      dispatchStageTouch(stage, 'pointerup', 2, 260, 283);

      act(() => {
        vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 20);
      });

      expect(onTwoFingerGesture).toHaveBeenCalledWith('double');
      rerender(
        <I18nProvider language="sv">
          <ReaderView
            score={SAMPLE_SCORE}
            settings={{ ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: true }}
            isAnnotating={true}
            onBackToLibrary={vi.fn()}
            onUpdateScore={vi.fn()}
            onOpenSettings={vi.fn()}
            onTwoFingerGesture={onTwoFingerGesture}
            renderPageOverlay={(ctx) => (
              <AnnotationCanvas
                pageAnnotations={initialPageAnns}
                onChange={onChange}
                toolState={{ ...createDefaultAnnotationToolState(), tool: currentTool }}
                activeLayerId="default"
                active={ctx.isAnnotating}
                showAllAnnotations={ctx.showAnnotations}
                language="sv"
                pageWidth={ctx.pageWidth}
                pageHeight={ctx.pageHeight}
                multiTouchActiveRef={ctx.multiTouchActiveRef}
                registerMultiTouchAbort={ctx.registerMultiTouchAbort}
              />
            )}
          />
        </I18nProvider>,
      );

      expect(onChange).not.toHaveBeenCalled();
      expect(container.querySelector('.notl-sare-selection-box')).toBeNull();
      expect(container.querySelector('.notl-sare-text-popover')).toBeNull();

      vi.useRealTimers();
      cleanup();
    }
  });
});

describe('ReaderView F7 continuous vertical & horizontal scroll modes', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  });

  it('renders all pages 1..N in scroll flow, caps setPinnedPages <= 6 on 12-page PDF, and does not render off-screen pages at scrollTop=0', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    const fakeDoc = makeFakePdfDoc(12);
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      fakeDoc as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 12 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(12);
    });

    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
    const flow = container.querySelector('.reader-scroll-flow') as HTMLElement;
    expect(scrollContainer).toBeTruthy();
    expect(flow.style.flexDirection).toBe('column');
    expect(flow.style.gap).toBe(`${SCROLL_PAGE_GAP_PX}px`);

    expect(fakeDoc.setPinnedPages).toHaveBeenCalled();
    const lastPinnedArg =
      fakeDoc.setPinnedPages.mock.calls[fakeDoc.setPinnedPages.mock.calls.length - 1][0];
    expect(lastPinnedArg.length).toBeLessThanOrEqual(6);

    const renderedPageNums = fakeDoc.renderPage.mock.calls.map((c) => c[0]);
    expect(renderedPageNums).toContain(1);
    expect(renderedPageNums).not.toContain(12);
  });

  it('maps vertical mouse wheel to scrollLeft in horizontal mode without zooming, and zooms on Ctrl+wheel', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(4) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'horizontal' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(4);
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
    const flow = container.querySelector('.reader-scroll-flow') as HTMLElement;
    expect(flow.style.flexDirection).toBe('row');

    let left = 0;
    Object.defineProperty(scrollContainer, 'scrollLeft', {
      configurable: true,
      get: () => left,
      set: (v: number) => {
        left = Math.max(0, v);
      },
    });

    // Standard wheel scrolls horizontally and does NOT zoom
    fireEvent.wheel(scrollContainer, { deltaY: 220, deltaX: 0, ctrlKey: false });
    expect(left).toBe(220);
    expect(Number(scrollContainer.getAttribute('data-zoom-scale'))).toBe(1);

    // Ctrl+wheel zooms in
    fireEvent.wheel(stage, { deltaY: -120, ctrlKey: true });
    expect(Number(scrollContainer.getAttribute('data-zoom-scale'))).toBeGreaterThan(1.05);
  });

  it('disables half-page/edge-tap turns, toggles HUD on single tap, keeps ReaderHud clean of scroll button, and debounces lastPage with flush on unmount', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([
      {
        id: 'bm-1',
        scoreId: SAMPLE_SCORE.id,
        pageNum: 4,
        label: 'Slut',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(4) as unknown as pdfModule.PdfScoreDocument,
    );

    const onUpdateScore = vi.fn();
    const { container, unmount } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{
            ...DEFAULT_APP_SETTINGS,
            readingMode: 'vertical',
            tapZonesEnabled: true,
            halfPageModeDefault: true,
          }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={onUpdateScore}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(4);
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;

    // Edge tap toggles HUD without entering half-split or turning page
    dispatchStageTouch(stage, 'pointerdown', 1, 20, 400);
    dispatchStageTouch(stage, 'pointerup', 1, 20, 400);
    expect(container.querySelector('.reader-half-split')).toBeNull();
    expect(screen.getByText('Sida 1 av 4')).toBeTruthy();

    // ReaderHud has NO scroll toggle button and disables Halvsidesskift
    const hudLayer = container.querySelector('.reader-hud-layer')!;
    const hudButtons = Array.from(hudLayer.querySelectorAll('button'));
    expect(
      hudButtons.filter((b) =>
        /skroll|scroll|vertikal|vertical|horisontell|horizontal|läsläge|reading mode/i.test(
          `${b.textContent || ''} ${b.getAttribute('aria-label') || ''}`,
        ),
      ),
    ).toHaveLength(0);
    const halfPageBtn = screen.getByText('Halvsidesskift').closest('button')!;
    expect(halfPageBtn.disabled).toBe(true);

    // Scrubber jump to page 3
    fireEvent.change(screen.getByLabelText('Sidväljare'), { target: { value: '3' } });
    expect(screen.getByText('Sida 3 av 4')).toBeTruthy();

    // Bookmark jump to page 4
    fireEvent.click(screen.getByLabelText('Bokmärken'));
    await waitFor(() => expect(screen.getByText('Slut')).toBeTruthy());
    fireEvent.click(screen.getByText('Slut'));
    expect(screen.getByText('Sida 4 av 4')).toBeTruthy();

    // Scroll to page 2 -> updates indicator immediately, debounces lastPage, flushes on unmount
    const frames = Array.from(container.querySelectorAll('[data-page-num]')) as HTMLElement[];
    const frameH = parseFloat(frames[0].style.height || '') || 1104;
    let top = 0;
    Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, get: () => 1160 });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, v);
      },
    });
    onUpdateScore.mockClear();

    vi.useFakeTimers();
    scrollContainer.scrollTop = frameH + SCROLL_PAGE_GAP_PX + 100;
    fireEvent.scroll(scrollContainer);
    expect(screen.getByText('Sida 2 av 4')).toBeTruthy();
    expect(onUpdateScore).not.toHaveBeenCalled();

    // Unmount before 400ms elapses -> flushes pending lastPage: 2
    unmount();
    expect(onUpdateScore).toHaveBeenCalledWith(SAMPLE_SCORE.id, { lastPage: 2 });
  });

  it('resets perpendicular scroll axis when switching readingMode between vertical and horizontal', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(4) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container, rerender } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(4);
    });

    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
    let top = 1600;
    let left = 0;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, v);
      },
    });
    Object.defineProperty(scrollContainer, 'scrollLeft', {
      configurable: true,
      get: () => left,
      set: (v: number) => {
        left = Math.max(0, v);
      },
    });

    // Switch vertical (scrollTop = 1600) -> horizontal: scrollTop must reset to 0
    rerender(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'horizontal' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(scrollContainer.scrollTop).toBe(0);

    // Switch horizontal (scrollLeft = 1200) -> vertical: scrollLeft must reset to 0
    left = 1200;
    rerender(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(scrollContainer.scrollLeft).toBe(0);
  });

  it('clears non-text selection box immediately when switching from select to text tool', () => {
    const pageAnns = {
      scoreId: SAMPLE_SCORE.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stroke' as const,
          id: 'stroke-select-1',
          layerId: 'default',
          tool: 'pen' as const,
          points: [
            { x: 0.4, y: 0.4 },
            { x: 0.5, y: 0.4 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 1,
        },
      ],
      updatedAt: '',
    };

    const { container, rerender } = render(
      <AnnotationCanvas
        pageAnnotations={pageAnns}
        onChange={vi.fn()}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'select' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    const annRoot = container.querySelector('.notl-sare-annotation-root') as HTMLElement;
    Object.defineProperty(annRoot, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 500,
        height: 707,
        right: 500,
        bottom: 707,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    // Select the stroke in 'select' mode
    dispatchStageTouch(annRoot, 'pointerdown', 1, 225, 283);
    dispatchStageTouch(annRoot, 'pointerup', 1, 225, 283);
    expect(container.querySelectorAll('.notl-sare-selection-box')).toHaveLength(1);

    // Switch to 'text' mode -> non-text selection box must clear immediately
    rerender(
      <AnnotationCanvas
        pageAnnotations={pageAnns}
        onChange={vi.fn()}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'text' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );
    expect(container.querySelectorAll('.notl-sare-selection-box')).toHaveLength(0);

    // Switching back to 'select' must keep selection cleared
    rerender(
      <AnnotationCanvas
        pageAnnotations={pageAnns}
        onChange={vi.fn()}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'select' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );
    expect(container.querySelectorAll('.notl-sare-selection-box')).toHaveLength(0);
  });

  it('anchors rapid synchronous Ctrl+wheel burst without intermediate drift', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(4) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(4);
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
    Object.defineProperty(scrollContainer, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 780,
        height: 1160,
        right: 780,
        bottom: 1160,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(scrollContainer, 'clientWidth', { configurable: true, get: () => 780 });
    Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, get: () => 1160 });

    let left = 200;
    let top = 300;
    Object.defineProperty(scrollContainer, 'scrollLeft', {
      configurable: true,
      get: () => left,
      set: (v: number) => {
        left = Math.max(0, v);
      },
    });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, v);
      },
    });

    act(() => {
      for (let i = 0; i < 3; i += 1) {
        stage.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            deltaY: -100,
            clientX: 400,
            clientY: 500,
          }),
        );
      }
    });

    const finalScale = Math.pow(1.12, 3);
    const expectedLeft = computeAnchoredScrollOffset(200, 400, 1, finalScale);
    const expectedTop = computeAnchoredScrollOffset(300, 500, 1, finalScale);

    expect(Number(scrollContainer.getAttribute('data-zoom-scale'))).toBeCloseTo(finalScale, 5);
    expect(Math.abs(scrollContainer.scrollLeft - expectedLeft)).toBeLessThan(1);
    expect(Math.abs(scrollContainer.scrollTop - expectedTop)).toBeLessThan(1);
  });
});
