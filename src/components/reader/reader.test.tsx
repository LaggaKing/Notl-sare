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

  it('displays Tillbaka (sv) and Back (en) on top-left back button with matching aria-label, and zero native title attributes', () => {
    const props = {
      visible: true,
      score: SAMPLE_SCORE,
      settings: DEFAULT_APP_SETTINGS,
      currentPage: 1,
      pageCount: 3,
      cropMode: 'auto' as const,
      halfPageMode: false,
      zoomScale: 1,
      bookmarkCount: 0,
      isAnnotating: false,
      showAnnotations: true,
      metronomeOpen: false,
      pianoOpen: false,
      onBackToLibrary: vi.fn(),
      onPrevPage: vi.fn(),
      onNextPage: vi.fn(),
      onJumpToPage: vi.fn(),
      onPlaySavedPitch: vi.fn(),
      onOpenBookmarks: vi.fn(),
      onSelectCropMode: vi.fn(),
      onOpenManualCropEditor: vi.fn(),
      onOpenSettings: vi.fn(),
      onToggleAnnotating: vi.fn(),
      onToggleShowAnnotations: vi.fn(),
      onToggleMetronome: vi.fn(),
      onTogglePiano: vi.fn(),
      onToggleHalfPageMode: vi.fn(),
      onResetZoom: vi.fn(),
    };

    const { container, rerender } = render(
      <I18nProvider language="sv">
        <ReaderHud {...props} />
      </I18nProvider>,
    );

    const svBackBtn = screen.getByRole('button', { name: 'Tillbaka' });
    expect(svBackBtn.textContent).toContain('Tillbaka');
    expect(screen.queryByRole('button', { name: 'Bibliotek' })).toBeNull();
    expect(container.querySelectorAll('[title]')).toHaveLength(0);

    rerender(
      <I18nProvider language="en">
        <ReaderHud {...props} />
      </I18nProvider>,
    );

    const enBackBtn = screen.getByRole('button', { name: 'Back' });
    expect(enBackBtn.textContent).toContain('Back');
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
    expect(container.querySelectorAll('[title]')).toHaveLength(0);
  });

  it('renders unified [role="tooltip"] for HUD buttons and disabled Halvsidesskift in vertical/horizontal modes with zero native title attributes', () => {
    const baseProps = {
      visible: true,
      score: SAMPLE_SCORE,
      currentPage: 1,
      pageCount: 3,
      cropMode: 'auto' as const,
      halfPageMode: false,
      zoomScale: 1,
      bookmarkCount: 1,
      isAnnotating: false,
      showAnnotations: true,
      metronomeOpen: false,
      pianoOpen: false,
      onBackToLibrary: vi.fn(),
      onPrevPage: vi.fn(),
      onNextPage: vi.fn(),
      onJumpToPage: vi.fn(),
      onPlaySavedPitch: vi.fn(),
      onOpenBookmarks: vi.fn(),
      onSelectCropMode: vi.fn(),
      onOpenManualCropEditor: vi.fn(),
      onOpenSettings: vi.fn(),
      onToggleAnnotating: vi.fn(),
      onToggleShowAnnotations: vi.fn(),
      onToggleMetronome: vi.fn(),
      onTogglePiano: vi.fn(),
      onToggleHalfPageMode: vi.fn(),
      onResetZoom: vi.fn(),
    };

    const { container, rerender } = render(
      <I18nProvider language="sv">
        <ReaderHud
          {...baseProps}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll('[title]')).toHaveLength(0);

    const hoverTargets = [
      { el: screen.getByRole('button', { name: 'Bokmärken' }), text: 'Bokmärken' },
      { el: screen.getByRole('button', { name: 'Föregående sida' }), text: 'Föregående sida' },
      { el: screen.getByRole('button', { name: 'Nästa sida' }), text: 'Nästa sida' },
      { el: screen.getByRole('button', { name: 'Inställningar' }), text: 'Inställningar' },
    ];

    for (const { el, text } of hoverTargets) {
      fireEvent.mouseEnter(el);
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip.textContent).toContain(text);
      fireEvent.mouseLeave(el);
      expect(screen.queryByRole('tooltip')).toBeNull();
    }

    // Disabled Halvsidesskift in vertical scroll mode shows tooltip with disabled reason
    const halfPageBtnV = screen.getByText('Halvsidesskift').closest('button')!;
    expect(halfPageBtnV.disabled).toBe(true);
    const anchorV = halfPageBtnV.closest('.nl-tooltip-anchor')!;
    fireEvent.mouseEnter(anchorV);
    const verticalTooltip = screen.getByRole('tooltip');
    expect(verticalTooltip.textContent).toContain('Halvsidesskift');
    expect(verticalTooltip.textContent).toContain('Vertikal skroll');
    fireEvent.mouseLeave(anchorV);

    // Disabled Halvsidesskift in horizontal scroll mode shows horizontal reason
    rerender(
      <I18nProvider language="sv">
        <ReaderHud
          {...baseProps}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'horizontal' }}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll('[title]')).toHaveLength(0);
    const halfPageBtnH = screen.getByText('Halvsidesskift').closest('button')!;
    expect(halfPageBtnH.disabled).toBe(true);
    const anchorH = halfPageBtnH.closest('.nl-tooltip-anchor')!;
    fireEvent.mouseEnter(anchorH);
    const horizontalTooltip = screen.getByRole('tooltip');
    expect(horizontalTooltip.textContent).toContain('Halvsidesskift');
    expect(horizontalTooltip.textContent).toContain('Horisontell skroll');
    fireEvent.mouseLeave(anchorH);
  });

  it('keeps .hud-popover crop menu within viewport bounds on desktop and narrow/short tablet viewports and closes on Escape without hiding HUD', async () => {
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    const setViewport = (w: number, h: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
    };

    try {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage: vi.fn(),
      } as unknown as CanvasRenderingContext2D);
      vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
      vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
        makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
      );

      let mockTopBarHeight = 64;
      let mockBtnRect = {
        top: 10,
        left: 1120,
        right: 1220,
        bottom: 54,
        width: 100,
        height: 44,
        x: 1120,
        y: 10,
        toJSON: () => ({}),
      };
      let mockMenuSize = { width: 320, height: 220 };

      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        if (this.classList?.contains('reader-hud-bar') && !this.classList.contains('is-bottom')) {
          return {
            top: 0,
            left: 0,
            right: window.innerWidth,
            bottom: mockTopBarHeight,
            width: window.innerWidth,
            height: mockTopBarHeight,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.classList?.contains('hud-popover')) {
          return {
            top: 0,
            left: 0,
            right: mockMenuSize.width,
            bottom: mockMenuSize.height,
            width: mockMenuSize.width,
            height: mockMenuSize.height,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.getAttribute('aria-label') === 'Beskär marginaler') {
          return mockBtnRect as DOMRect;
        }
        return {
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      });

      setViewport(1280, 800);

      const { container } = render(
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
        expect(container.querySelector('.reader-crop-frame')).toBeTruthy();
      });

      // Open HUD
      act(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      expect(container.querySelector('.reader-hud-layer')).toBeTruthy();

      // Open crop menu on desktop (1280x800)
      fireEvent.click(screen.getByLabelText('Beskär marginaler'));
      const desktopMenu = container.querySelector('.hud-popover') as HTMLElement;
      expect(desktopMenu).toBeTruthy();

      const dLeft = parseFloat(desktopMenu.style.left);
      const dTop = parseFloat(desktopMenu.style.top);
      const dMaxW = parseFloat(desktopMenu.style.maxWidth);
      const dMaxH = parseFloat(desktopMenu.style.maxHeight);
      expect(dLeft).toBeGreaterThanOrEqual(12);
      expect(dLeft + Math.min(320, dMaxW)).toBeLessThanOrEqual(1280 - 12);
      expect(dTop).toBeGreaterThanOrEqual(mockTopBarHeight + 8);
      expect(dTop + Math.min(220, dMaxH)).toBeLessThanOrEqual(800 - 12);

      // Resize to narrow & short tablet viewport (360x280) with wrapped 120px top bar
      mockTopBarHeight = 120;
      mockBtnRect = {
        top: 68,
        left: 16,
        right: 140,
        bottom: 112,
        width: 124,
        height: 44,
        x: 16,
        y: 68,
        toJSON: () => ({}),
      };
      mockMenuSize = { width: 320, height: 220 };
      setViewport(360, 280);
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      const nLeft = parseFloat(desktopMenu.style.left);
      const nTop = parseFloat(desktopMenu.style.top);
      const nMaxW = parseFloat(desktopMenu.style.maxWidth);
      const nMaxH = parseFloat(desktopMenu.style.maxHeight);
      expect(nMaxW).toBeLessThanOrEqual(360 - 24);
      expect(nLeft).toBeGreaterThanOrEqual(12);
      expect(nLeft + Math.min(320, nMaxW)).toBeLessThanOrEqual(360 - 12);
      expect(nTop).toBeGreaterThanOrEqual(12);
      expect(nMaxH).toBeLessThanOrEqual(280 - 24);
      expect(nTop + Math.min(220, nMaxH)).toBeLessThanOrEqual(280 - 12);

      // Escape closes crop menu WITHOUT hiding the HUD
      act(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      expect(container.querySelector('.hud-popover')).toBeNull();
      expect(container.querySelector('.reader-hud-layer')).toBeTruthy();

      // Second Escape hides the HUD
      act(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      expect(container.querySelector('.reader-hud-layer')).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
    }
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

describe('ReaderView Windows touch 2-finger gesture & contextmenu handling', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  });

  it('prevents contextmenu on .reader-stage in page and vertical scroll modes while allowing it on bookmark input', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    for (const readingMode of ['page', 'vertical'] as const) {
      const { container } = render(
        <I18nProvider language="sv">
          <ReaderView
            score={SAMPLE_SCORE}
            settings={{ ...DEFAULT_APP_SETTINGS, readingMode }}
            onBackToLibrary={vi.fn()}
            onUpdateScore={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(container.querySelector('.reader-crop-frame')).toBeTruthy();
      });

      const stage = container.querySelector('.reader-stage') as HTMLElement;
      const stageCtxEvt = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      stage.dispatchEvent(stageCtxEvt);
      expect(stageCtxEvt.defaultPrevented).toBe(true);

      // Open HUD -> open Bookmarks drawer -> bookmark input allows contextmenu
      act(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Bokmärken' }));
      const bmInput = screen.getByLabelText('Lägg till bokmärke');
      const inputCtxEvt = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      bmInput.dispatchEvent(inputCtxEvt);
      expect(inputCtxEvt.defaultPrevented).toBe(false);

      // Zero native title attributes inside ReaderView (including bookmarks drawer)
      expect(container.querySelectorAll('[title]')).toHaveLength(0);

      cleanup();
    }
  });

  it('triggers Penna (double 2-finger gesture) in both page and vertical scroll modes even when contextmenu & synthetic button=2 events fire after first tap', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    for (const readingMode of ['page', 'vertical'] as const) {
      const onTwoFingerGesture = vi.fn();
      let penActive = false;

      const { container } = render(
        <I18nProvider language="sv">
          <ReaderView
            score={SAMPLE_SCORE}
            settings={{
              ...DEFAULT_APP_SETTINGS,
              readingMode,
              twoFingerGesturesEnabled: true,
            }}
            onBackToLibrary={vi.fn()}
            onUpdateScore={vi.fn()}
            onOpenSettings={vi.fn()}
            onTwoFingerGesture={(gesture) => {
              onTwoFingerGesture(gesture);
              if (gesture === 'double') {
                penActive = true;
              }
            }}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(container.querySelector('.reader-crop-frame')).toBeTruthy();
      });

      const stage = container.querySelector('.reader-stage') as HTMLElement;
      const capturedIds: number[] = [];
      stage.setPointerCapture = vi.fn((pid: number) => {
        capturedIds.push(pid);
      });
      stage.hasPointerCapture = vi.fn((pid: number) => capturedIds.includes(pid));
      stage.releasePointerCapture = vi.fn();

      vi.useFakeTimers();

      // First 2-finger tap
      dispatchStageTouch(stage, 'pointerdown', 1, 200, 300);
      if (readingMode === 'vertical') {
        // In scroll mode, pointer 1 is NOT captured alone so 1-finger scroll stays native
        expect(capturedIds).toEqual([]);
      }
      vi.advanceTimersByTime(15);
      dispatchStageTouch(stage, 'pointerdown', 2, 260, 300);
      // Once 2nd pointer lands, BOTH pointer 1 and pointer 2 must be captured
      expect(capturedIds).toContain(1);
      expect(capturedIds).toContain(2);

      vi.advanceTimersByTime(25);
      dispatchStageTouch(stage, 'pointerup', 1, 200, 300);
      dispatchStageTouch(stage, 'pointerup', 2, 260, 300);

      // Simulate Windows firing synthetic button=2 touch events + contextmenu after first 2-finger tap
      const synthDown = new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: 230,
        clientY: 300,
        button: 2,
        buttons: 2,
      });
      Object.defineProperties(synthDown, {
        pointerId: { value: 99 },
        pointerType: { value: 'touch' },
      });
      fireEvent(stage, synthDown);

      const synthUp = new MouseEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: 230,
        clientY: 300,
        button: 2,
        buttons: 0,
      });
      Object.defineProperties(synthUp, {
        pointerId: { value: 99 },
        pointerType: { value: 'touch' },
      });
      fireEvent(stage, synthUp);

      const ctxEvt = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      stage.dispatchEvent(ctxEvt);
      expect(ctxEvt.defaultPrevented).toBe(true);

      // Second 2-finger tap
      vi.advanceTimersByTime(80);
      dispatchStageTouch(stage, 'pointerdown', 3, 200, 300);
      vi.advanceTimersByTime(15);
      dispatchStageTouch(stage, 'pointerdown', 4, 260, 300);
      vi.advanceTimersByTime(25);
      dispatchStageTouch(stage, 'pointerup', 3, 200, 300);
      dispatchStageTouch(stage, 'pointerup', 4, 260, 300);

      act(() => {
        vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 15);
      });

      expect(onTwoFingerGesture).toHaveBeenCalledTimes(1);
      expect(onTwoFingerGesture).toHaveBeenCalledWith('double');
      expect(penActive).toBe(true);

      vi.useRealTimers();
      cleanup();
    }
  });

  it('calls preventDefault() on 2-touch touchstart on .reader-stage, while leaving 1-touch touchstart in scroll mode untouched', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{
            ...DEFAULT_APP_SETTINGS,
            readingMode: 'vertical',
            twoFingerGesturesEnabled: true,
          }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
          onTwoFingerGesture={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector('.reader-crop-frame')).toBeTruthy();
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;

    const singleTouchEvt = new Event('touchstart', {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(singleTouchEvt, 'touches', {
      value: [{ identifier: 1, clientX: 200, clientY: 300 }],
    });
    stage.dispatchEvent(singleTouchEvt);
    expect(singleTouchEvt.defaultPrevented).toBe(false);

    const twoTouchEvt = new Event('touchstart', {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(twoTouchEvt, 'touches', {
      value: [
        { identifier: 1, clientX: 200, clientY: 300 },
        { identifier: 2, clientX: 260, clientY: 300 },
      ],
    });
    stage.dispatchEvent(twoTouchEvt);
    expect(twoTouchEvt.defaultPrevented).toBe(true);
  });

  it('displays Tillbaka on ReaderView load-error fallback button', async () => {
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockRejectedValue(new Error('boom'));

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
      expect(screen.getByRole('button', { name: 'Tillbaka' })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Bibliotek' })).toBeNull();
  });
});

function installDynamicScrollDomMetrics(
  container: HTMLElement,
  direction: 'vertical' | 'horizontal',
  viewportW = 780,
  viewportH = 1160,
) {
  const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
  let top = 0;
  let left = 0;

  const readFrames = () =>
    Array.from(container.querySelectorAll('.reader-scroll-flow > .reader-crop-frame[data-page-num]')) as HTMLElement[];

  const computeTotals = () => {
    const frames = readFrames();
    const sizes = frames.map((f) => ({
      w: parseFloat(f.style.width || '') || 595,
      h: parseFloat(f.style.height || '') || 842,
    }));
    const gap = Math.max(0, frames.length - 1) * SCROLL_PAGE_GAP_PX;
    const totalW =
      direction === 'horizontal'
        ? Math.max(viewportW, sizes.reduce((s, x) => s + x.w, 0) + gap)
        : Math.max(viewportW, sizes.reduce((m, x) => Math.max(m, x.w), 0));
    const totalH =
      direction === 'vertical'
        ? Math.max(viewportH, sizes.reduce((s, x) => s + x.h, 0) + gap)
        : Math.max(viewportH, sizes.reduce((m, x) => Math.max(m, x.h), 0));
    return { frames, sizes, totalW, totalH };
  };

  const getFrameRect = (targetFrame: HTMLElement) => {
    const { frames, sizes, totalW, totalH } = computeTotals();
    let cursorX = 0;
    let cursorY = 0;
    for (let idx = 0; idx < frames.length; idx += 1) {
      const { w, h } = sizes[idx];
      const fLeft =
        direction === 'horizontal'
          ? cursorX - left
          : Math.max(0, (totalW - w) / 2) - left;
      const fTop =
        direction === 'vertical'
          ? cursorY - top
          : Math.max(0, (totalH - h) / 2) - top;
      if (frames[idx] === targetFrame) {
        return {
          left: fLeft,
          top: fTop,
          width: w,
          height: h,
          right: fLeft + w,
          bottom: fTop + h,
          x: fLeft,
          y: fTop,
          toJSON: () => ({}),
        };
      }
      cursorX += w + SCROLL_PAGE_GAP_PX;
      cursorY += h + SCROLL_PAGE_GAP_PX;
    }
    return {
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  };

  const syncRects = () => {
    const { frames } = computeTotals();
    Object.defineProperty(scrollContainer, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: viewportW,
        height: viewportH,
        right: viewportW,
        bottom: viewportH,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    for (const frame of frames) {
      Object.defineProperty(frame, 'getBoundingClientRect', {
        configurable: true,
        value: () => getFrameRect(frame),
      });
    }
  };

  Object.defineProperty(scrollContainer, 'clientWidth', { configurable: true, get: () => viewportW });
  Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, get: () => viewportH });
  Object.defineProperty(scrollContainer, 'scrollWidth', {
    configurable: true,
    get: () => computeTotals().totalW,
  });
  Object.defineProperty(scrollContainer, 'scrollHeight', {
    configurable: true,
    get: () => computeTotals().totalH,
  });
  Object.defineProperty(scrollContainer, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (val: number) => {
      const maxTop = Math.max(0, computeTotals().totalH - viewportH);
      top = Math.max(0, Math.min(maxTop, Number(val) || 0));
      syncRects();
    },
  });
  Object.defineProperty(scrollContainer, 'scrollLeft', {
    configurable: true,
    get: () => left,
    set: (val: number) => {
      const maxLeft = Math.max(0, computeTotals().totalW - viewportW);
      left = Math.max(0, Math.min(maxLeft, Number(val) || 0));
      syncRects();
    },
  });
  syncRects();

  return {
    scrollContainer,
    getScrollTop: () => top,
    getScrollLeft: () => left,
    syncRects,
  };
}

describe('ReaderView R2 pinch-to-zoom & wheel focal anchoring', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  });

  it('never jumps to top on pinch-out at page 5 after a clamped pinch-in / Ctrl+wheel-down at scale=1 near top', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(8) as unknown as pdfModule.PdfScoreDocument,
    );

    const onPageChange = vi.fn();
    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 8 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChange}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(8);
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    const metrics = installDynamicScrollDomMetrics(container, 'vertical');

    // 1. Near top (scrollTop = 0, scale = 1): clamped pinch-in and Ctrl+wheel zoom-out must NOT latch stale anchor
    dispatchStageTouch(stage, 'pointerdown', 1, 260, 400);
    dispatchStageTouch(stage, 'pointerdown', 2, 460, 400);
    dispatchStageTouch(stage, 'pointermove', 1, 310, 400);
    dispatchStageTouch(stage, 'pointermove', 2, 410, 400);
    dispatchStageTouch(stage, 'pointerup', 1, 310, 400);
    dispatchStageTouch(stage, 'pointerup', 2, 410, 400);

    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: 120,
          clientX: 390,
          clientY: 200,
        }),
      );
    });
    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBe(1);

    // 2. Scroll down to page 5
    const frames = Array.from(container.querySelectorAll('[data-page-num]')) as HTMLElement[];
    const page5Top1x = frames[4].getBoundingClientRect().top + metrics.getScrollTop();
    metrics.scrollContainer.scrollTop = page5Top1x + 100;
    fireEvent.scroll(metrics.scrollContainer);
    expect(onPageChange).toHaveBeenLastCalledWith(5);

    const beforePinchPage5Rect = frames[4].getBoundingClientRect();
    const focalClientY = 480;
    const expectedRelY = (focalClientY - beforePinchPage5Rect.top) / beforePinchPage5Rect.height;

    // 3. Pinch-out (1.0 -> 2.0) around focal point on page 5
    dispatchStageTouch(stage, 'pointerdown', 3, 300, focalClientY);
    dispatchStageTouch(stage, 'pointerdown', 4, 480, focalClientY);
    dispatchStageTouch(stage, 'pointermove', 3, 210, focalClientY);
    dispatchStageTouch(stage, 'pointermove', 4, 570, focalClientY);
    dispatchStageTouch(stage, 'pointerup', 3, 210, focalClientY);
    dispatchStageTouch(stage, 'pointerup', 4, 570, focalClientY);
    metrics.syncRects();

    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBeCloseTo(2, 2);
    expect(metrics.getScrollTop()).toBeGreaterThan(2000);

    // Page 5 focal point must still sit right around focalClientY
    const afterPinchPage5Rect = frames[4].getBoundingClientRect();
    const actualRelY = (focalClientY - afterPinchPage5Rect.top) / afterPinchPage5Rect.height;
    expect(Math.abs(actualRelY - expectedRelY)).toBeLessThan(0.02);

    // 4. Clamped pinch-out at scale=4 does not drift or latch stale anchor
    // Zoom to 4x via Ctrl+wheel bursts first
    act(() => {
      for (let i = 0; i < 8; i += 1) {
        stage.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            deltaY: -120,
            clientX: 390,
            clientY: focalClientY,
          }),
        );
      }
    });
    metrics.syncRects();
    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBe(4);
    const scrollAt4x = metrics.getScrollTop();

    // Attempt further pinch-out at scale=4 with zero pan delta
    dispatchStageTouch(stage, 'pointerdown', 5, 300, focalClientY);
    dispatchStageTouch(stage, 'pointerdown', 6, 480, focalClientY);
    dispatchStageTouch(stage, 'pointermove', 5, 220, focalClientY);
    dispatchStageTouch(stage, 'pointermove', 6, 560, focalClientY);
    dispatchStageTouch(stage, 'pointerup', 5, 220, focalClientY);
    dispatchStageTouch(stage, 'pointerup', 6, 560, focalClientY);
    expect(metrics.getScrollTop()).toBe(scrollAt4x);

    // 5. Reset zoom (Återställ zoom) keeps page 5 centered at viewport center
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    fireEvent.click(screen.getByText(/Återställ zoom/i));
    metrics.syncRects();
    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBe(1);
    expect(metrics.getScrollTop()).toBeGreaterThan(2000);
  });

  it('pans smoothly during two-finger pinch (including clamped at scale=1) and clears anchor when switching PDFs', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(6) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container, rerender } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, id: 'score-a', pageCount: 6 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(6);
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    const metrics = installDynamicScrollDomMetrics(container, 'vertical');

    // Start at scrollTop = 1000
    metrics.scrollContainer.scrollTop = 1000;
    fireEvent.scroll(metrics.scrollContainer);

    // Two-finger pan upwards (fingers move down +120px while pinching inward at clamped scale=1 -> scrollTop decreases by 120px)
    dispatchStageTouch(stage, 'pointerdown', 1, 280, 400);
    dispatchStageTouch(stage, 'pointerdown', 2, 480, 400);
    dispatchStageTouch(stage, 'pointermove', 1, 320, 520);
    dispatchStageTouch(stage, 'pointermove', 2, 440, 520);
    dispatchStageTouch(stage, 'pointerup', 1, 320, 520);
    dispatchStageTouch(stage, 'pointerup', 2, 440, 520);
    expect(metrics.getScrollTop()).toBe(880);

    // Zoom in on score-a, then switch to score-b: scale is preserved (not wiped by openPdf) while score-b opens cleanly at lastPage=3 without stale anchor leak
    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -120,
          clientX: 390,
          clientY: 500,
        }),
      );
    });
    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBeGreaterThan(1.05);

    const onPageChangeB = vi.fn();
    rerender(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, id: 'score-b', filePath: 'idb://pdf/b.pdf', pageCount: 6, lastPage: 3 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onPageChange={onPageChangeB}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onPageChangeB).toHaveBeenCalledWith(3);
      const sc = container.querySelector('.reader-scroll-container') as HTMLElement;
      expect(Number(sc.getAttribute('data-zoom-scale'))).toBeCloseTo(1.12, 3);
    });
  });

  it('anchors single-page Ctrl+wheel zoom around cursor (clientX, clientY) rather than (0, 0)', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={SAMPLE_SCORE}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'page' }}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector('.reader-transform-layer')).toBeTruthy();
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    Object.defineProperty(stage, 'getBoundingClientRect', {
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

    // Cursor in top-right quadrant (cx = 600 - 390 = +210, cy = 200 - 580 = -380)
    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -120,
          clientX: 600,
          clientY: 200,
        }),
      );
    });

    const layer = container.querySelector('.reader-transform-layer') as HTMLElement;
    const match = /translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)\s*scale\(([^)]+)\)/.exec(
      layer.style.transform,
    );
    expect(match).not.toBeNull();
    const panX = Number(match![1]);
    const panY = Number(match![2]);
    const scale = Number(match![3]);
    expect(scale).toBeCloseTo(1.12, 3);
    expect(panX).toBeCloseTo(210 * (1 - 1.12), 1);
    expect(panY).toBeCloseTo(-380 * (1 - 1.12), 1);
  });

  it('coordinates cross-page and cross-gap two-finger pinch while annotating in vertical scroll mode without stray dots', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(4) as unknown as pdfModule.PdfScoreDocument,
    );

    const onAnnChange = vi.fn();
    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          isAnnotating={true}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
          renderPageOverlay={(ctx) => (
            <AnnotationCanvas
              pageAnnotations={{
                scoreId: ctx.score.id,
                pageNum: ctx.pageNum,
                layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
                items: [],
                updatedAt: '',
              }}
              onChange={onAnnChange}
              toolState={{ ...createDefaultAnnotationToolState(), tool: 'pen' }}
              activeLayerId="default"
              active={ctx.isAnnotating}
              showAllAnnotations={ctx.showAnnotations}
              language="sv"
              pageWidth={ctx.pageWidth}
              pageHeight={ctx.pageHeight}
              onPinchPanStart={ctx.pinchHandlers.onPinchPanStart}
              onPinchPanMove={ctx.pinchHandlers.onPinchPanMove}
              onPinchPanEnd={ctx.pinchHandlers.onPinchPanEnd}
              multiTouchActiveRef={ctx.multiTouchActiveRef}
              registerMultiTouchAbort={ctx.registerMultiTouchAbort}
            />
          )}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('.notl-sare-annotation-root').length).toBeGreaterThanOrEqual(2);
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    const metrics = installDynamicScrollDomMetrics(container, 'vertical');
    const annRoots = Array.from(container.querySelectorAll('.notl-sare-annotation-root')) as HTMLElement[];
    annRoots.forEach((root, idx) => {
      Object.defineProperty(root, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          left: 0,
          top: idx * 782,
          width: 543,
          height: 768,
          right: 543,
          bottom: idx * 782 + 768,
          x: 0,
          y: idx * 782,
          toJSON: () => ({}),
        }),
      });
    });

    // Finger 1 on Page 1 AnnotationCanvas, Finger 2 on Page 2 AnnotationCanvas
    dispatchStageTouch(annRoots[0], 'pointerdown', 1, 270, 700);
    dispatchStageTouch(annRoots[1], 'pointerdown', 2, 270, 820);
    // Spread fingers apart across pages (120px -> 240px = 2x zoom)
    dispatchStageTouch(annRoots[0], 'pointermove', 1, 270, 640);
    dispatchStageTouch(annRoots[1], 'pointermove', 2, 270, 880);
    dispatchStageTouch(annRoots[0], 'pointerup', 1, 270, 640);
    dispatchStageTouch(annRoots[1], 'pointerup', 2, 270, 880);

    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBeCloseTo(2, 2);
    expect(onAnnChange).not.toHaveBeenCalled();

    // Cross-gap pinch interrupted by pointercancel leaves clean state
    dispatchStageTouch(annRoots[0], 'pointerdown', 3, 270, 650);
    dispatchStageTouch(stage, 'pointerdown', 4, 270, 775);
    dispatchStageTouch(annRoots[0], 'pointercancel', 3, 270, 650);
    dispatchStageTouch(stage, 'pointercancel', 4, 270, 775);
    expect(onAnnChange).not.toHaveBeenCalled();
  });
});

describe('ReaderView M4b readerPreferences hydration & persistence callbacks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('hydrates initialZoomScale and initialHalfPageMode on mount and restoreEpoch without firing change callbacks', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(4) as unknown as pdfModule.PdfScoreDocument,
    );

    const onZoomScaleChange = vi.fn();
    const onHalfPageModeChange = vi.fn();

    const { container, rerender } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{
            ...DEFAULT_APP_SETTINGS,
            readingMode: 'page',
            halfPageModeDefault: false,
          }}
          initialZoomScale={1.75}
          onZoomScaleChange={onZoomScaleChange}
          initialHalfPageMode={true}
          onHalfPageModeChange={onHalfPageModeChange}
          restoreEpoch={0}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector('.reader-transform-layer')).toBeTruthy();
    });

    // Hydrated zoomScale=1.75 without emitting onZoomScaleChange or onHalfPageModeChange
    const layer = container.querySelector('.reader-transform-layer') as HTMLElement;
    expect(layer.style.transform).toContain('scale(1.75)');
    expect(onZoomScaleChange).not.toHaveBeenCalled();
    expect(onHalfPageModeChange).not.toHaveBeenCalled();

    // Hydrated halfPageMode=true (overrides halfPageModeDefault=false): ArrowRight enters half-page split
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(screen.getByText('Nästa sida (s. 2) ↑')).toBeTruthy();

    // User toggles half-page mode OFF via HUD -> emits onHalfPageModeChange(false)
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    fireEvent.click(screen.getByText('Halvsidesskift'));
    expect(onHalfPageModeChange).toHaveBeenCalledTimes(1);
    expect(onHalfPageModeChange).toHaveBeenCalledWith(false);

    // User clicks Återställ zoom -> resets zoomScale to 1 and emits onZoomScaleChange(1)
    fireEvent.click(screen.getByText(/Återställ zoom/i));
    expect(layer.style.transform).toContain('scale(1)');
    expect(onZoomScaleChange).toHaveBeenCalledTimes(1);
    expect(onZoomScaleChange).toHaveBeenCalledWith(1);

    // Backup restore (restoreEpoch=1) re-hydrates restored values without firing callbacks
    onZoomScaleChange.mockClear();
    onHalfPageModeChange.mockClear();
    rerender(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 4 }}
          settings={{
            ...DEFAULT_APP_SETTINGS,
            readingMode: 'page',
            halfPageModeDefault: false,
          }}
          initialZoomScale={2.25}
          onZoomScaleChange={onZoomScaleChange}
          initialHalfPageMode={true}
          onHalfPageModeChange={onHalfPageModeChange}
          restoreEpoch={1}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(layer.style.transform).toContain('scale(2.25)');
    expect(onZoomScaleChange).not.toHaveBeenCalled();
    expect(onHalfPageModeChange).not.toHaveBeenCalled();
  });

  it('hydrates scroll-mode initialZoomScale=1.75 and preserves viewport-center anchoring on Återställ zoom', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(6) as unknown as pdfModule.PdfScoreDocument,
    );

    const onZoomScaleChange = vi.fn();
    const { container } = render(
      <I18nProvider language="sv">
        <ReaderView
          score={{ ...SAMPLE_SCORE, pageCount: 6 }}
          settings={{ ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' }}
          initialZoomScale={1.75}
          onZoomScaleChange={onZoomScaleChange}
          onBackToLibrary={vi.fn()}
          onUpdateScore={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(6);
    });

    const metrics = installDynamicScrollDomMetrics(container, 'vertical');
    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBe(1.75);
    expect(onZoomScaleChange).not.toHaveBeenCalled();

    // Scroll to page 4 at 1.75x, then click Återställ zoom
    const frames = Array.from(container.querySelectorAll('[data-page-num]')) as HTMLElement[];
    const page4Top = frames[3].getBoundingClientRect().top + metrics.getScrollTop();
    metrics.scrollContainer.scrollTop = page4Top + 100;
    fireEvent.scroll(metrics.scrollContainer);

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    fireEvent.click(screen.getByText(/Återställ zoom/i));
    metrics.syncRects();

    expect(Number(metrics.scrollContainer.getAttribute('data-zoom-scale'))).toBe(1);
    expect(metrics.getScrollTop()).toBeGreaterThan(1500);
    expect(onZoomScaleChange).toHaveBeenCalledWith(1);
  });
});
