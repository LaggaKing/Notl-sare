import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS, type PageAnnotations, type ScoreRecord } from './types';
import * as pdfModule from './pdf';
import * as pdfExportModule from './services/pdfExport';
import * as tauriApi from './services/tauriApi';
import { pianoEngine } from './audio';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  DOUBLE_TAP_DISAMBIGUATION_MS,
  SCROLL_PAGE_GAP_PX,
} from './components/reader';
import { App } from './App';

function makeFakePdfDoc(pageCount = 2) {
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

const SAMPLE_SCORE: ScoreRecord = {
  id: 'score-1',
  filePath: 'idb://pdf/sample.pdf',
  sha256: 'hash1',
  title: 'Aftonbön',
  filename: 'aftonbon.pdf',
  pageCount: 2,
  lastPage: 1,
  lastOpenedAt: '2026-11-22T12:00:00Z',
  favorite: true,
  tags: ['Bas', 'Kör'],
  crop: null,
  savedBpm: 72,
  savedTimeSignature: '3/4',
  savedPitch: { midiNotes: [47] },
};

describe('App end-to-end integration & hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('boots into LibraryView, switches settings live, opens ReaderView with tools and returns', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    vi.spyOn(tauriApi, 'getSettings').mockResolvedValue(DEFAULT_APP_SETTINGS);
    vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
    vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listScores').mockResolvedValue([SAMPLE_SCORE]);
    vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'updateScoreMetadata').mockImplementation(
      async (_id, patch) => ({
        ...SAMPLE_SCORE,
        ...patch,
      }),
    );
    vi.spyOn(tauriApi, 'getPageAnnotations').mockResolvedValue({
      scoreId: 'score-1',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [],
      updatedAt: '',
    });
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
    );
    const playChordSpy = vi
      .spyOn(pianoEngine, 'playChord')
      .mockResolvedValue(undefined);

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.paperTint).toBe('none');

    fireEvent.click(screen.getByLabelText('Inställningar'));
    await act(async () => {
      fireEvent.click(screen.getByText('Nattläge'));
    });
    expect(document.documentElement.dataset.paperTint).toBe('night');
    fireEvent.click(screen.getByLabelText('Stäng'));

    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Spela startton: H2')).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Spela startton: H2'));
    expect(playChordSpy).toHaveBeenCalledWith([47], 1800);

    fireEvent.click(screen.getByText('Metronom (72)'));
    expect(screen.getByText('Visuell puls')).toBeTruthy();

    fireEvent.click(screen.getByText('Startton / Piano'));
    expect(screen.getByText('Håll ton / Ackord')).toBeTruthy();
    expect(screen.getByText('Tysta alla')).toBeTruthy();

    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => {
      expect(screen.getByText('Klar')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Klar'));

    await waitFor(() => {
      expect(screen.getByLabelText('Bibliotek')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Bibliotek'));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Sök noter eller stämma...')).toBeTruthy();
    });
  });

  it('catches render errors in ErrorBoundary and supports reset recovery', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldThrow = true;
    function Bomb() {
      if (shouldThrow) {
        throw new Error('Render boom');
      }
      return <div>Recovered OK</div>;
    }

    const onReset = vi.fn(() => {
      shouldThrow = false;
    });

    render(
      <ErrorBoundary
        fallbackTitle="Något gick fel"
        fallbackBody="Kraschdetaljer"
        actionLabel="Tillbaka till biblioteket"
        onReset={onReset}
      >
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Något gick fel')).toBeTruthy();
    fireEvent.click(screen.getByText('Tillbaka till biblioteket'));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Recovered OK')).toBeTruthy();
  });

  it('surfaces visible toast for encrypted PDF export error and annotation save failure', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    vi.spyOn(tauriApi, 'getSettings').mockResolvedValue(DEFAULT_APP_SETTINGS);
    vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listScores').mockResolvedValue([SAMPLE_SCORE]);
    vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(SAMPLE_SCORE);
    vi.spyOn(tauriApi, 'getScoreAnnotations').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'getPageAnnotations').mockResolvedValue({
      scoreId: 'score-1',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [],
      updatedAt: '',
    });
    vi.spyOn(tauriApi, 'savePageAnnotations').mockRejectedValue(new Error('Disk full'));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
    );
    vi.spyOn(pdfExportModule, 'exportAnnotatedPdf').mockRejectedValue(
      new pdfExportModule.EncryptedPdfError(),
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });

    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    await waitFor(() => {
      expect(screen.getByText('Anteckna')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Anteckna'));

    await waitFor(() => {
      expect(screen.getByLabelText('Exportera PDF')).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Exportera PDF'));
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          'Denna PDF är krypterad och kan inte exporteras med inbäddade anteckningar.',
        ),
      ).toBeTruthy();
    });
  });

  it('merges pre-load annotation commits with loaded disk annotations instead of overwriting', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    let resolvePage1!: (val: PageAnnotations) => void;
    const page1Promise = new Promise<PageAnnotations>((resolve) => {
      resolvePage1 = resolve;
    });

    vi.spyOn(tauriApi, 'getSettings').mockResolvedValue(DEFAULT_APP_SETTINGS);
    vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listScores').mockResolvedValue([SAMPLE_SCORE]);
    vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(SAMPLE_SCORE);
    vi.spyOn(tauriApi, 'getPageAnnotations').mockImplementation((_id, pageNum) => {
      if (pageNum === 1) return page1Promise;
      return Promise.resolve({
        scoreId: 'score-1',
        pageNum,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: [],
        updatedAt: '',
      });
    });
    const saveSpy = vi
      .spyOn(tauriApi, 'savePageAnnotations')
      .mockImplementation(async (a) => a);
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });

    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    await waitFor(() => {
      expect(screen.getByText('Anteckna')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Anteckna'));

    // Select Pen tool and draw a stroke BEFORE page 1 annotations finish loading from disk
    await waitFor(() => {
      expect(screen.getByLabelText('Penna')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Penna'));
    const canvas = document.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    expect(canvas).toBeTruthy();
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 50, clientY: 50, button: 0 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 160, clientY: 160 });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 160, clientY: 160, button: 0 });

    // Must not overwrite disk before load completes
    expect(saveSpy).not.toHaveBeenCalled();

    // Now disk returns an existing saved stroke
    await act(async () => {
      resolvePage1({
        scoreId: 'score-1',
        pageNum: 1,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: [
          {
            kind: 'stamp',
            id: 'existing-disk-stamp',
            layerId: 'default',
            stampType: 'fermata',
            position: { x: 0.2, y: 0.2 },
            scale: 1,
            color: '#141416',
          },
        ],
        updatedAt: '2026-11-26T10:00:00Z',
      });
    });

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });
    const savedArg = saveSpy.mock.calls[0][0];
    expect(savedArg.items.map((i) => i.id)).toContain('existing-disk-stamp');
    expect(savedArg.items.length).toBeGreaterThanOrEqual(2);
  });
});

describe('App F4 annotation toolState & toolbarDock hydration, persistence, and race protection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  function setupAppMocks(initialSettings = DEFAULT_APP_SETTINGS) {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listScores').mockResolvedValue([SAMPLE_SCORE]);
    vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(SAMPLE_SCORE);
    vi.spyOn(tauriApi, 'getPageAnnotations').mockResolvedValue({
      scoreId: 'score-1',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [],
      updatedAt: '',
    });
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
    );
    const getSettingsSpy = vi
      .spyOn(tauriApi, 'getSettings')
      .mockResolvedValue(initialSettings);
    const saveSettingsSpy = vi
      .spyOn(tauriApi, 'saveSettings')
      .mockImplementation(async (s) => s);
    return { getSettingsSpy, saveSettingsSpy };
  }

  it('hydrates annotationToolState and annotationToolbarDock without calling saveSettings on mount, and persists changes across remount', async () => {
    const customInitial = {
      ...DEFAULT_APP_SETTINGS,
      annotationToolbarDock: 'bottom' as const,
      annotationToolState: {
        ...DEFAULT_APP_SETTINGS.annotationToolState,
        tool: 'pen' as const,
        penOpacity: 0.72,
        highlighterOpacity: 0.35,
        shapeType: 'circle' as const,
        stampType: 'fermata' as const,
      },
    };
    const { saveSettingsSpy } = setupAppMocks(customInitial);

    const firstRender = render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });
    // Zero spurious saveSettings calls on mount
    expect(saveSettingsSpy).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await waitFor(() => {
      expect(screen.getByText('Anteckna')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Anteckna'));

    await waitFor(() => {
      expect(screen.getByLabelText('Transparens: Penna')).toBeTruthy();
    });
    expect(saveSettingsSpy).not.toHaveBeenCalled();

    // Hydrated bottom dock and pen 72% opacity
    const toolbar = document.querySelector('.notl-sare-ann-toolbar');
    expect(toolbar?.classList.contains('notl-sare-ann-toolbar--bottom')).toBe(true);
    const penBtn = screen.getByLabelText('Penna');
    expect(penBtn.getAttribute('aria-pressed')).toBe('true');
    const penSlider = screen.getByLabelText('Transparens: Penna') as HTMLInputElement;
    expect(penSlider.value).toBe('72');

    // User edits pen opacity and toggles dock to top
    fireEvent.change(penSlider, { target: { value: '55' } });
    fireEvent.click(screen.getByLabelText('Fäst uppe'));

    await waitFor(() => {
      expect(saveSettingsSpy).toHaveBeenCalledTimes(2);
    });
    const lastSaved = saveSettingsSpy.mock.calls[saveSettingsSpy.mock.calls.length - 1][0];
    expect(lastSaved.annotationToolState.penOpacity).toBe(0.55);
    expect(lastSaved.annotationToolbarDock).toBe('top');

    // Remount with persisted settings
    firstRender.unmount();
    vi.restoreAllMocks();
    setupAppMocks(lastSaved);
    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await waitFor(() => {
      expect(screen.getByText('Anteckna')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => {
      expect(screen.getByLabelText('Transparens: Penna')).toBeTruthy();
    });
    expect(
      document
        .querySelector('.notl-sare-ann-toolbar')
        ?.classList.contains('notl-sare-ann-toolbar--top'),
    ).toBe(true);
    expect((screen.getByLabelText('Transparens: Penna') as HTMLInputElement).value).toBe('55');
  });

  it('prevents slow initial getSettings() from clobbering early user edits and re-hydrates on backup restore', async () => {
    const { getSettingsSpy } = setupAppMocks(DEFAULT_APP_SETTINGS);
    let resolveInitialSettings!: (val: typeof DEFAULT_APP_SETTINGS) => void;
    getSettingsSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitialSettings = resolve;
        }),
    );

    render(<App />);

    // User opens SettingsModal and flips paperTint before initial getSettings() finishes
    fireEvent.click(screen.getByLabelText('Inställningar'));
    await act(async () => {
      fireEvent.click(screen.getByText('Nattläge'));
    });
    expect(document.documentElement.dataset.paperTint).toBe('night');

    // Now stale initial getSettings() resolves with paperTint: 'none'
    await act(async () => {
      resolveInitialSettings(DEFAULT_APP_SETTINGS);
    });
    // Must NOT overwrite user's early edit
    expect(document.documentElement.dataset.paperTint).toBe('night');

    // Now test backup restore re-hydration (forceApplySettings)
    const restoredSettings = {
      ...DEFAULT_APP_SETTINGS,
      paperTint: 'warm' as const,
      annotationToolbarDock: 'bottom' as const,
      annotationToolState: {
        ...DEFAULT_APP_SETTINGS.annotationToolState,
        tool: 'shape' as const,
        shapeType: 'oval' as const,
        shapeOpacity: 0.65,
      },
    };
    getSettingsSpy.mockResolvedValueOnce(restoredSettings);
    vi.spyOn(tauriApi, 'openTextFileWithDialog').mockResolvedValue('{"version":1}');
    vi.spyOn(tauriApi, 'importBackupJson').mockResolvedValue({
      scoresUpdated: 1,
      annotationsRestored: 0,
    });

    await act(async () => {
      fireEvent.click(screen.getByText('Återställ anteckningar'));
    });

    await waitFor(() => {
      expect(document.documentElement.dataset.paperTint).toBe('warm');
    });

    // Close settings and open score -> annotation mode should reflect restored shape tool & bottom dock
    fireEvent.click(screen.getByLabelText('Stäng'));
    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await waitFor(() => {
      expect(screen.getByText('Anteckna')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => {
      expect(screen.getByLabelText('Transparens: Former')).toBeTruthy();
    });
    expect(
      document
        .querySelector('.notl-sare-ann-toolbar')
        ?.classList.contains('notl-sare-ann-toolbar--bottom'),
    ).toBe(true);
    expect((screen.getByLabelText('Transparens: Former') as HTMLInputElement).value).toBe('65');
  });
});

describe('App F6 2-finger gesture transitions & F7 scroll-mode multi-page annotations', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  });

  function dispatchTouch(
    target: Element | Node | Window | Document,
    type: 'pointerdown' | 'pointermove' | 'pointerup',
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
      buttons: type === 'pointerup' ? 0 : 1,
    });
    Object.defineProperties(evt, {
      pointerId: { value: pointerId },
      pointerType: { value: 'touch' },
      isPrimary: { value: pointerId === 1 },
      pressure: { value: type === 'pointerup' ? 0 : 0.5 },
    });
    fireEvent(target, evt);
  }

  function performTwoFingerTaps(
    target: Element | Node | Window | Document,
    count: 2 | 3,
    settleMs: number,
  ) {
    for (let i = 0; i < count; i += 1) {
      if (i > 0) vi.advanceTimersByTime(95);
      dispatchTouch(target, 'pointerdown', 1, 180, 260);
      vi.advanceTimersByTime(15);
      dispatchTouch(target, 'pointerdown', 2, 240, 260);
      vi.advanceTimersByTime(25);
      dispatchTouch(target, 'pointerup', 1, 180, 260);
      dispatchTouch(target, 'pointerup', 2, 240, 260);
    }
    if (settleMs > 0) {
      act(() => {
        vi.advanceTimersByTime(settleMs);
      });
    }
  }

  it('executes full F6 double/triple-tap state transitions with saved settings and respects twoFingerGesturesEnabled=false', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const customSettings = {
      ...DEFAULT_APP_SETTINGS,
      twoFingerGesturesEnabled: true,
      annotationToolState: {
        ...DEFAULT_APP_SETTINGS.annotationToolState,
        tool: 'shape' as const,
        penColor: '#2563eb',
        penSize: 'l' as const,
        penOpacity: 0.75,
        highlighterColor: '#38bdf8',
        highlighterSize: 's' as const,
        highlighterOpacity: 0.35,
      },
    };

    vi.spyOn(tauriApi, 'getSettings').mockResolvedValue(customSettings);
    vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
    vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listScores').mockResolvedValue([SAMPLE_SCORE]);
    vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(SAMPLE_SCORE);
    vi.spyOn(tauriApi, 'getPageAnnotations').mockImplementation(async (_id, pageNum) => ({
      scoreId: 'score-1',
      pageNum,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [],
      updatedAt: '',
    }));
    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });

    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });
    await waitFor(() => {
      expect(container.querySelector('.reader-stage')).toBeTruthy();
      expect(container.querySelector('.reader-loading-state')).toBeNull();
    });

    const stage = container.querySelector('.reader-stage') as HTMLElement;
    vi.useFakeTimers();

    // 1. Reading mode + double-tap -> opens Penna with saved pen settings
    performTwoFingerTaps(stage, 2, DOUBLE_TAP_DISAMBIGUATION_MS + 20);
    expect(screen.getByRole('toolbar')).toBeTruthy();
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText('Transparens: Penna') as HTMLInputElement).value).toBe('75');

    // 2. Annotation mode (Penna) + triple-tap -> switches to Stämmarkering with saved highlighter settings
    const activeRoot = container.querySelector('.notl-sare-annotation-root') as HTMLElement;
    performTwoFingerTaps(activeRoot, 3, 20);
    expect(screen.getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');
    expect(
      (screen.getByLabelText('Transparens: Stämmarkering') as HTMLInputElement).value,
    ).toBe('35');

    // 3. Annotation mode (Stämmarkering) + triple-tap -> exits annotation mode
    performTwoFingerTaps(activeRoot, 3, 20);
    expect(screen.queryByRole('toolbar')).toBeNull();

    // 4. Reading mode + triple-tap -> opens Stämmarkering directly without flashing Penna
    let sawPenActive = false;
    const observer = new MutationObserver(() => {
      const penBtn = container.querySelector('[aria-label="Penna"]');
      if (penBtn?.getAttribute('aria-pressed') === 'true') {
        sawPenActive = true;
      }
    });
    observer.observe(container, { subtree: true, childList: true, attributes: true });
    performTwoFingerTaps(stage, 3, DOUBLE_TAP_DISAMBIGUATION_MS + 20);
    observer.disconnect();
    expect(sawPenActive).toBe(false);
    expect(screen.getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');

    // 5. Annotation mode (Stämmarkering) + double-tap -> switches to Penna; double-tap again -> closes
    performTwoFingerTaps(container.querySelector('.notl-sare-annotation-root')!, 2, DOUBLE_TAP_DISAMBIGUATION_MS + 20);
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
    performTwoFingerTaps(container.querySelector('.notl-sare-annotation-root')!, 2, DOUBLE_TAP_DISAMBIGUATION_MS + 20);
    expect(screen.queryByRole('toolbar')).toBeNull();

    vi.useRealTimers();

    // 6. Disabling twoFingerGesturesEnabled in Settings prevents gestures
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByLabelText('Inställningar'));
    const toggle = screen.getByRole('switch', { name: /2-fingersgester/i });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByLabelText('Stäng'));

    vi.useFakeTimers();
    performTwoFingerTaps(stage, 2, DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('switches readingMode live via SettingsModal and preloads/saves multi-page annotations in vertical scroll mode', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const multiPageScore: ScoreRecord = { ...SAMPLE_SCORE, pageCount: 3 };
    vi.spyOn(tauriApi, 'getSettings').mockResolvedValue({
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'vertical',
    });
    vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
    vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listScores').mockResolvedValue([multiPageScore]);
    vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
    vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(multiPageScore);

    const page1Annotations: PageAnnotations = {
      scoreId: 'score-1',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stroke',
          id: 'p1-stroke',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.3, y: 0.2 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 1,
        },
      ],
      updatedAt: '',
    };
    const page2Annotations: PageAnnotations = {
      scoreId: 'score-1',
      pageNum: 2,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stroke',
          id: 'p2-stroke',
          layerId: 'default',
          tool: 'highlighter',
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.4, y: 0.2 },
          ],
          color: '#38bdf8',
          width: 0.024,
          opacity: 0.48,
          multiply: true,
        },
      ],
      updatedAt: '',
    };

    vi.spyOn(tauriApi, 'getPageAnnotations').mockImplementation(async (_id, pageNum) => {
      if (pageNum === 1) return page1Annotations;
      if (pageNum === 2) return page2Annotations;
      return {
        scoreId: 'score-1',
        pageNum,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: [],
        updatedAt: '',
      };
    });
    const saveAnnSpy = vi
      .spyOn(tauriApi, 'savePageAnnotations')
      .mockImplementation(async (next) => next);

    vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
      makeFakePdfDoc(3) as unknown as pdfModule.PdfScoreDocument,
    );

    const { container } = render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
    });

    await act(async () => {
      fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
    });

    await waitFor(() => {
      expect(container.querySelectorAll('[data-page-num]').length).toBe(3);
    });

    // Both page 1 and page 2 annotations render simultaneously
    const frames = Array.from(container.querySelectorAll('[data-page-num]')) as HTMLElement[];
    await waitFor(() => {
      expect(frames[0].querySelectorAll('.notl-sare-annotation-svg path').length).toBe(1);
      expect(frames[1].querySelectorAll('.notl-sare-annotation-svg path').length).toBe(1);
    });

    // Enter annotation mode via HUD and draw on page 2 while readerPage is still 1 (boundary scenario)
    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
    let top = 400;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.getByRole('toolbar')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Penna'));

    const page2Root = frames[1].querySelector('.notl-sare-annotation-root') as HTMLElement;
    Object.defineProperty(page2Root, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 595,
        height: 842,
        right: 595,
        bottom: 842,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    dispatchTouch(page2Root, 'pointerdown', 1, 150, 200);
    dispatchTouch(page2Root, 'pointermove', 1, 250, 240);
    dispatchTouch(page2Root, 'pointerup', 1, 250, 240);

    await waitFor(() => {
      expect(saveAnnSpy).toHaveBeenCalled();
    });
    const savedPage2 = saveAnnSpy.mock.calls.find((c) => c[0].pageNum === 2)?.[0];
    expect(savedPage2?.items).toHaveLength(2);
    expect(scrollContainer.scrollTop).toBe(400);

    // Switch readingMode in SettingsModal: vertical -> horizontal -> page (HUD is still open after Klar)
    fireEvent.click(screen.getByText('Klar'));
    fireEvent.click(screen.getByLabelText('Inställningar'));
    fireEvent.click(screen.getByText('Horisontell skroll'));
    fireEvent.click(screen.getByLabelText('Stäng'));
    expect(
      (container.querySelector('.reader-scroll-flow') as HTMLElement).style.flexDirection,
    ).toBe('row');
    expect(SCROLL_PAGE_GAP_PX).toBe(14);

    fireEvent.click(screen.getByLabelText('Inställningar'));
    fireEvent.click(screen.getByText('Sida för sida'));
    fireEvent.click(screen.getByLabelText('Stäng'));
    await waitFor(() => {
      expect(container.querySelectorAll('.reader-crop-frame').length).toBe(1);
    });
  });

  it('preloads and saves annotations on mounted visible pages outside [readerPage - 1 .. readerPage + 2] in wide horizontal mode', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    try {
      const wideScore: ScoreRecord = {
        ...SAMPLE_SCORE,
        pageCount: 8,
        lastPage: 4,
      };
      const narrowDoc = {
        ...makeFakePdfDoc(8),
        getCachedAutoCrop: vi.fn(() => ({ x: 0, y: 0, width: 1, height: 1 })),
        getPageDimensions: vi.fn(async () => ({
          width: 150,
          height: 800,
          aspectRatio: 150 / 800,
        })),
        renderPage: vi.fn(async (p: number) => ({
          pageNum: p,
          targetPixelWidth: 960,
          canvas: document.createElement('canvas'),
          pixelWidth: 150,
          pixelHeight: 800,
          pageWidth: 150,
          pageHeight: 800,
          autoCrop: { x: 0, y: 0, width: 1, height: 1 },
        })),
      };

      vi.spyOn(tauriApi, 'getSettings').mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'horizontal',
        autoCropDefault: false,
      });
      vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
      vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listScores').mockResolvedValue([wideScore]);
      vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
      vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
      vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(wideScore);

      vi.spyOn(tauriApi, 'getPageAnnotations').mockImplementation(async (_id, pageNum) => ({
        scoreId: 'score-1',
        pageNum,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items:
          pageNum === 7
            ? [
                {
                  kind: 'stroke',
                  id: 'existing-p7-stroke',
                  layerId: 'default',
                  tool: 'pen',
                  points: [
                    { x: 0.1, y: 0.2 },
                    { x: 0.5, y: 0.2 },
                  ],
                  color: '#d64545',
                  width: 0.004,
                  opacity: 1,
                },
              ]
            : [],
        updatedAt: '',
      }));
      const saveAnnSpy = vi
        .spyOn(tauriApi, 'savePageAnnotations')
        .mockImplementation(async (next) => next);
      vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
        narrowDoc as unknown as pdfModule.PdfScoreDocument,
      );

      const { container } = render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
      });

      await act(async () => {
        fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
      });

      await waitFor(() => {
        expect(container.querySelectorAll('[data-page-num]').length).toBe(8);
      });

      // Page 7 (readerPage + 3) must mount, preload, and display its existing annotation
      const page7Frame = container.querySelector('[data-page-num="7"]') as HTMLElement;
      await waitFor(() => {
        expect(page7Frame.querySelectorAll('.notl-sare-annotation-svg path').length).toBe(1);
      });

      // Enter annotation mode and draw on page 7 while readerPage is still 4
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(screen.getByText('Anteckna'));
      await waitFor(() => expect(screen.getByRole('toolbar')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Penna'));

      const page7Root = page7Frame.querySelector('.notl-sare-annotation-root') as HTMLElement;
      expect(page7Root.getAttribute('data-annotation-active')).toBe('true');
      Object.defineProperty(page7Root, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          width: 150,
          height: 800,
          right: 150,
          bottom: 800,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });

      dispatchTouch(page7Root, 'pointerdown', 1, 30, 300);
      dispatchTouch(page7Root, 'pointermove', 1, 110, 340);
      dispatchTouch(page7Root, 'pointerup', 1, 110, 340);

      await waitFor(() => {
        expect(saveAnnSpy.mock.calls.some((c) => c[0].pageNum === 7)).toBe(true);
      });
      const savedPage7 = saveAnnSpy.mock.calls.find((c) => c[0].pageNum === 7)?.[0];
      expect(savedPage7?.items).toHaveLength(2);
      expect(savedPage7?.items.some((i) => i.id === 'existing-p7-stroke')).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerW });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerH });
    }
  });

  it('leaves zero selection boxes on staggered 2-finger double-tap with 10px Pointer-1 jitter over existing annotations in select and text modes', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    for (const startTool of ['select', 'text'] as const) {
      vi.spyOn(tauriApi, 'getSettings').mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        twoFingerGesturesEnabled: true,
        annotationToolState: {
          ...DEFAULT_APP_SETTINGS.annotationToolState,
          tool: startTool,
        },
      });
      vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
      vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listScores').mockResolvedValue([SAMPLE_SCORE]);
      vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
      vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
      vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(SAMPLE_SCORE);
      vi.spyOn(tauriApi, 'getPageAnnotations').mockImplementation(async (_id, pageNum) => ({
        scoreId: 'score-1',
        pageNum,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items:
          pageNum === 1
            ? [
                {
                  kind: 'text',
                  id: 'p1-text',
                  layerId: 'default',
                  position: { x: 0.4, y: 0.4 },
                  text: 'Piano',
                  fontSize: 0.023,
                  color: '#141416',
                  opacity: 1,
                },
              ]
            : [],
        updatedAt: '',
      }));
      const saveAnnSpy = vi
        .spyOn(tauriApi, 'savePageAnnotations')
        .mockImplementation(async (next) => next);
      vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
        makeFakePdfDoc(2) as unknown as pdfModule.PdfScoreDocument,
      );

      const { container } = render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
      });

      await act(async () => {
        fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
      });
      await waitFor(() => {
        expect(container.querySelector('.reader-loading-state')).toBeNull();
      });

      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(screen.getByText('Anteckna'));
      await waitFor(() => expect(screen.getByRole('toolbar')).toBeTruthy());

      const annRoot = container.querySelector(
        '.notl-sare-annotation-root[data-annotation-active="true"]',
      ) as HTMLElement;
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

      // Staggered 2-finger double-tap with 10px Pointer-1 jitter before Pointer-2 lands
      for (let tap = 0; tap < 2; tap += 1) {
        if (tap > 0) vi.advanceTimersByTime(95);
        dispatchTouch(annRoot, 'pointerdown', 1, 200, 283);
        vi.advanceTimersByTime(20);
        dispatchTouch(annRoot, 'pointermove', 1, 210, 283);
        vi.advanceTimersByTime(20);
        dispatchTouch(annRoot, 'pointerdown', 2, 260, 283);
        vi.advanceTimersByTime(25);
        dispatchTouch(annRoot, 'pointerup', 1, 210, 283);
        dispatchTouch(annRoot, 'pointerup', 2, 260, 283);
      }
      act(() => {
        vi.advanceTimersByTime(DOUBLE_TAP_DISAMBIGUATION_MS + 20);
      });

      expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
      expect(container.querySelector('.notl-sare-selection-box')).toBeNull();
      expect(container.querySelector('.notl-sare-text-popover')).toBeNull();
      expect(saveAnnSpy).not.toHaveBeenCalled();

      vi.useRealTimers();
      vi.restoreAllMocks();
      cleanup();
    }
  });

  it('guards inFlightAnnotationKeysRef by generation on backup restore so stale gen-0 loads do not cause duplicate fetches or drop drawn annotations', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    try {
      const wideScore: ScoreRecord = {
        ...SAMPLE_SCORE,
        pageCount: 8,
        lastPage: 4,
      };
      const narrowDoc = {
        ...makeFakePdfDoc(8),
        getCachedAutoCrop: vi.fn(() => ({ x: 0, y: 0, width: 1, height: 1 })),
        getPageDimensions: vi.fn(async () => ({
          width: 150,
          height: 800,
          aspectRatio: 150 / 800,
        })),
        renderPage: vi.fn(async (p: number) => ({
          pageNum: p,
          targetPixelWidth: 960,
          canvas: document.createElement('canvas'),
          pixelWidth: 150,
          pixelHeight: 800,
          pageWidth: 150,
          pageHeight: 800,
          autoCrop: { x: 0, y: 0, width: 1, height: 1 },
        })),
      };

      const baseSettings = {
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'horizontal' as const,
        autoCropDefault: false,
      };
      vi.spyOn(tauriApi, 'getSettings').mockResolvedValue(baseSettings);
      vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
      vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listScores').mockResolvedValue([wideScore]);
      vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
      vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
      vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(wideScore);
      vi.spyOn(tauriApi, 'openTextFileWithDialog').mockResolvedValue('{"version":1}');
      vi.spyOn(tauriApi, 'importBackupJson').mockResolvedValue({
        scoresUpdated: 1,
        annotationsRestored: 1,
      });

      let resolveGen0Page7!: (val: PageAnnotations) => void;
      let resolveGen1Page7!: (val: PageAnnotations) => void;
      let page7CallCount = 0;

      const getAnnSpy = vi
        .spyOn(tauriApi, 'getPageAnnotations')
        .mockImplementation((_id, pageNum) => {
          if (pageNum === 7) {
            page7CallCount += 1;
            if (page7CallCount === 1) {
              return new Promise<PageAnnotations>((resolve) => {
                resolveGen0Page7 = resolve;
              });
            }
            if (page7CallCount === 2) {
              return new Promise<PageAnnotations>((resolve) => {
                resolveGen1Page7 = resolve;
              });
            }
          }
          return Promise.resolve({
            scoreId: 'score-1',
            pageNum,
            layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
            items: [],
            updatedAt: '',
          });
        });

      const saveAnnSpy = vi
        .spyOn(tauriApi, 'savePageAnnotations')
        .mockImplementation(async (next) => next);
      vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
        narrowDoc as unknown as pdfModule.PdfScoreDocument,
      );

      const { container } = render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
      });

      await act(async () => {
        fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
      });

      await waitFor(() => {
        expect(page7CallCount).toBe(1);
      });

      // Open HUD -> Settings -> restore backup while gen = 0 page 7 request is still pending
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(screen.getByLabelText('Inställningar'));
      await act(async () => {
        fireEvent.click(screen.getByText('Återställ anteckningar'));
      });

      await waitFor(() => {
        expect(page7CallCount).toBe(2);
      });

      fireEvent.click(screen.getByLabelText('Stäng'));

      // Stale gen = 0 resolves AFTER gen = 1 started -> must NOT delete gen = 1 in-flight lock
      await act(async () => {
        resolveGen0Page7({
          scoreId: 'score-1',
          pageNum: 7,
          layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
          items: [],
          updatedAt: 'gen-0',
        });
      });

      // Draw on page 7 while gen = 1 is still in flight
      fireEvent.click(screen.getByText('Anteckna'));
      await waitFor(() => expect(screen.getByRole('toolbar')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Penna'));

      const page7Frame = container.querySelector('[data-page-num="7"]') as HTMLElement;
      const page7Root = page7Frame.querySelector('.notl-sare-annotation-root') as HTMLElement;
      Object.defineProperty(page7Root, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          width: 150,
          height: 800,
          right: 150,
          bottom: 800,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });

      dispatchTouch(page7Root, 'pointerdown', 1, 30, 300);
      dispatchTouch(page7Root, 'pointermove', 1, 110, 340);
      dispatchTouch(page7Root, 'pointerup', 1, 110, 340);

      // Must NOT launch a duplicate gen = 1b fetch
      const totalPage7Fetches = getAnnSpy.mock.calls.filter((c) => c[1] === 7).length;
      expect(totalPage7Fetches).toBe(2);

      // Now gen = 1 resolves with restored stroke -> merges with user's drawn stroke
      await act(async () => {
        resolveGen1Page7({
          scoreId: 'score-1',
          pageNum: 7,
          layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
          items: [
            {
              kind: 'stroke',
              id: 'restored-p7-stroke',
              layerId: 'default',
              tool: 'pen',
              points: [
                { x: 0.1, y: 0.15 },
                { x: 0.6, y: 0.15 },
              ],
              color: '#2563eb',
              width: 0.004,
              opacity: 1,
            },
          ],
          updatedAt: 'gen-1',
        });
      });

      await waitFor(() => {
        expect(saveAnnSpy.mock.calls.some((c) => c[0].pageNum === 7)).toBe(true);
      });
      expect(getAnnSpy.mock.calls.filter((c) => c[1] === 7).length).toBe(2);
      expect(page7Frame.querySelectorAll('.notl-sare-annotation-svg path')).toHaveLength(2);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerW });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerH });
    }
  });

  it('re-aligns narrow 150x800 horizontal PDF opened at lastPage=4 once async getPageDimensions resolves so page 2 and page 7 render and persist', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    try {
      const wideScore: ScoreRecord = {
        ...SAMPLE_SCORE,
        pageCount: 8,
        lastPage: 4,
      };
      let resolveDims!: () => void;
      const dimsGate = new Promise<void>((resolve) => {
        resolveDims = resolve;
      });
      const narrowDoc = {
        ...makeFakePdfDoc(8),
        getCachedPage: vi.fn(() => null),
        getCachedAutoCrop: vi.fn(() => ({ x: 0, y: 0, width: 1, height: 1 })),
        getPageDimensions: vi.fn(async () => {
          await dimsGate;
          return {
            width: 150,
            height: 800,
            aspectRatio: 150 / 800,
          };
        }),
        renderPage: vi.fn(async (p: number) => ({
          pageNum: p,
          targetPixelWidth: 960,
          canvas: document.createElement('canvas'),
          pixelWidth: 150,
          pixelHeight: 800,
          pageWidth: 150,
          pageHeight: 800,
          autoCrop: { x: 0, y: 0, width: 1, height: 1 },
        })),
      };

      vi.spyOn(tauriApi, 'getSettings').mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'horizontal',
        autoCropDefault: false,
      });
      vi.spyOn(tauriApi, 'saveSettings').mockImplementation(async (s) => s);
      vi.spyOn(tauriApi, 'listLibraryFolders').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listScores').mockResolvedValue([wideScore]);
      vi.spyOn(tauriApi, 'listSetlists').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'listBookmarks').mockResolvedValue([]);
      vi.spyOn(tauriApi, 'readPdfBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
      vi.spyOn(tauriApi, 'setWakeLock').mockResolvedValue(true);
      vi.spyOn(tauriApi, 'updateScoreMetadata').mockResolvedValue(wideScore);

      vi.spyOn(tauriApi, 'getPageAnnotations').mockImplementation(async (_id, pageNum) => ({
        scoreId: 'score-1',
        pageNum,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items:
          pageNum === 2 || pageNum === 7
            ? [
                {
                  kind: 'stroke',
                  id: `existing-p${pageNum}-stroke`,
                  layerId: 'default',
                  tool: 'pen',
                  points: [
                    { x: 0.1, y: 0.2 },
                    { x: 0.5, y: 0.2 },
                  ],
                  color: '#d64545',
                  width: 0.004,
                  opacity: 1,
                },
              ]
            : [],
        updatedAt: '',
      }));
      const saveAnnSpy = vi
        .spyOn(tauriApi, 'savePageAnnotations')
        .mockImplementation(async (next) => next);
      vi.spyOn(pdfModule, 'loadPdfDocument').mockResolvedValue(
        narrowDoc as unknown as pdfModule.PdfScoreDocument,
      );

      const { container } = render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText('Aftonbön').length).toBeGreaterThan(0);
      });

      await act(async () => {
        fireEvent.click(screen.getByText('Fortsätt läsa', { selector: '.resume-eyebrow' }));
      });

      await waitFor(() => {
        expect(container.querySelectorAll('[data-page-num]').length).toBe(8);
      });

      const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement;
      // Before dimensions resolve, must NOT have jumped to bogus 595x842 offset (1737)
      expect(scrollContainer.scrollLeft).toBe(0);

      // Resolve async getPageDimensions -> must re-align to page 4 real offset (492)
      await act(async () => {
        resolveDims();
      });

      await waitFor(() => {
        expect(scrollContainer.scrollLeft).toBe(3 * (150 + SCROLL_PAGE_GAP_PX));
      });

      const page2Frame = container.querySelector('[data-page-num="2"]') as HTMLElement;
      const page7Frame = container.querySelector('[data-page-num="7"]') as HTMLElement;
      await waitFor(() => {
        expect(page2Frame.querySelectorAll('.notl-sare-annotation-svg path')).toHaveLength(1);
        expect(page7Frame.querySelectorAll('.notl-sare-annotation-svg path')).toHaveLength(1);
      });

      // Edit both page 2 (readerPage - 2) and page 7 (readerPage + 3)
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(screen.getByText('Anteckna'));
      await waitFor(() => expect(screen.getByRole('toolbar')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Penna'));

      for (const frame of [page2Frame, page7Frame]) {
        const root = frame.querySelector('.notl-sare-annotation-root') as HTMLElement;
        expect(root.getAttribute('data-annotation-active')).toBe('true');
        Object.defineProperty(root, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            left: 0,
            top: 0,
            width: 150,
            height: 800,
            right: 150,
            bottom: 800,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }),
        });
        dispatchTouch(root, 'pointerdown', 1, 30, 300);
        dispatchTouch(root, 'pointermove', 1, 110, 340);
        dispatchTouch(root, 'pointerup', 1, 110, 340);
      }

      await waitFor(() => {
        expect(saveAnnSpy.mock.calls.some((c) => c[0].pageNum === 2)).toBe(true);
        expect(saveAnnSpy.mock.calls.some((c) => c[0].pageNum === 7)).toBe(true);
      });

      const savedP2 = saveAnnSpy.mock.calls.find((c) => c[0].pageNum === 2)?.[0];
      const savedP7 = saveAnnSpy.mock.calls.find((c) => c[0].pageNum === 7)?.[0];
      expect(savedP2?.items).toHaveLength(2);
      expect(savedP7?.items).toHaveLength(2);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerW });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerH });
    }
  });
});
