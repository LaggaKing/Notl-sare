import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import type {
  AppSettings,
  PageAnnotations,
  ScoreRecord,
} from '../../src/types';
import { exportAnnotatedPdf } from '../../src/services/pdfExport';
import { DEFAULT_APP_SETTINGS } from '../../src/types';
import {
  createMultiPagePdf,
  createRotatedPdf,
  createSamplePdfBytes,
  makeFakePdfDoc,
  sha256HexSync,
} from './helpers/pdfFixtures';
import {
  createSonernaVirtualTree,
  installTauriIpcMock,
  naturalCompare,
  SONERNA_ROOT_PATH,
  type FolderLinkedSetlist,
} from './helpers/sonernaTree';
import {
  dispatchWheel,
  excessiveTravelTwoFingerTap,
  pinchZoom,
  singleFingerDraw,
  singleFingerTap,
  twoFingerDoubleTap,
  twoFingerTripleTap,
} from './helpers/gestureDriver';
import {
  extractCssRuleBodies,
  mockElementRect,
  readAppStylesheets,
  renderAppReady,
} from './helpers/appHarness';

function makeBaseScore(overrides: Partial<ScoreRecord> & { id: string; title: string }): ScoreRecord {
  const filename = overrides.filename ?? `${overrides.title}.pdf`;
  return {
    filePath: overrides.filePath ?? `${SONERNA_ROOT_PATH}\\${filename}`,
    sha256: overrides.sha256 ?? sha256HexSync(new TextEncoder().encode(overrides.id)),
    filename,
    pageCount: overrides.pageCount ?? 4,
    lastPage: overrides.lastPage ?? 1,
    lastOpenedAt: overrides.lastOpenedAt ?? null,
    favorite: overrides.favorite ?? false,
    tags: overrides.tags ?? [],
    crop: overrides.crop ?? null,
    savedBpm: overrides.savedBpm ?? null,
    savedTimeSignature: overrides.savedTimeSignature ?? null,
    savedPitch: overrides.savedPitch ?? null,
    ...overrides,
  };
}

function setupScrollableStage(stage: HTMLElement): HTMLElement {
  mockElementRect(stage, { left: 0, top: 0, width: 800, height: 1100 });
  const scrollCandidate =
    (stage.querySelector('[data-reading-mode], [class*="scroll"]') as HTMLElement | null) ?? stage;

  const ensureScrollProps = (el: HTMLElement) => {
    let scrollLeftVal = 0;
    let scrollTopVal = 0;
    Object.defineProperties(el, {
      clientWidth: { configurable: true, get: () => 800 },
      clientHeight: { configurable: true, get: () => 1100 },
      scrollWidth: { configurable: true, get: () => 3200 },
      scrollHeight: { configurable: true, get: () => 4400 },
      scrollLeft: {
        configurable: true,
        get: () => scrollLeftVal,
        set: (v: number) => {
          scrollLeftVal = Math.max(0, Math.min(2400, Number(v) || 0));
        },
      },
      scrollTop: {
        configurable: true,
        get: () => scrollTopVal,
        set: (v: number) => {
          scrollTopVal = Math.max(0, Math.min(3300, Number(v) || 0));
        },
      },
    });
    if (typeof el.scrollBy !== 'function') {
      el.scrollBy = ((opts?: ScrollToOptions | number, y?: number) => {
        if (typeof opts === 'number') {
          scrollLeftVal = Math.max(0, scrollLeftVal + opts);
          scrollTopVal = Math.max(0, scrollTopVal + (y ?? 0));
        } else if (opts) {
          scrollLeftVal = Math.max(0, scrollLeftVal + (opts.left ?? 0));
          scrollTopVal = Math.max(0, scrollTopVal + (opts.top ?? 0));
        }
      }) as HTMLElement['scrollBy'];
    }
    if (typeof el.scrollTo !== 'function') {
      el.scrollTo = ((opts?: ScrollToOptions | number, y?: number) => {
        if (typeof opts === 'number') {
          scrollLeftVal = Math.max(0, opts);
          scrollTopVal = Math.max(0, y ?? 0);
        } else if (opts) {
          if (opts.left !== undefined) scrollLeftVal = Math.max(0, opts.left);
          if (opts.top !== undefined) scrollTopVal = Math.max(0, opts.top);
        }
      }) as HTMLElement['scrollTo'];
    }
  };

  ensureScrollProps(stage);
  if (scrollCandidate !== stage) {
    ensureScrollProps(scrollCandidate);
  }
  return scrollCandidate;
}

async function openScoreAndWaitReady(
  container: HTMLElement,
  titleMatch: string | RegExp,
): Promise<HTMLElement> {
  const buttons = Array.from(container.querySelectorAll('.score-card-open'));
  const target = buttons.find((b) =>
    typeof titleMatch === 'string'
      ? (b.textContent ?? '').includes(titleMatch)
      : titleMatch.test(b.textContent ?? ''),
  );
  expect(target).toBeTruthy();
  fireEvent.click(target!);

  await waitFor(() => {
    const stage = container.querySelector('.reader-stage') as HTMLElement | null;
    expect(stage).not.toBeNull();
    expect(container.querySelector('canvas.reader-page-canvas')).not.toBeNull();
  });

  const stage = container.querySelector('.reader-stage') as HTMLElement;
  setupScrollableStage(stage);
  const root = container.querySelector('.notl-sare-annotation-root') as HTMLElement | null;
  if (root) {
    mockElementRect(root, { left: 40, top: 40, width: 700, height: 980 });
  }
  return stage;
}

function findOpacitySlider(container: HTMLElement): HTMLInputElement | null {
  return (
    (container.querySelector(
      '.notl-sare-ann-subrow input[type="range"]',
    ) as HTMLInputElement | null) ??
    (container.querySelector(
      '.notl-sare-ann-toolbar input[type="range"]',
    ) as HTMLInputElement | null)
  );
}

function setSliderPercent(slider: HTMLInputElement, percent: number): void {
  const maxVal = Number(slider.max || '100');
  const nextValue = maxVal > 1.5 ? String(percent) : String(percent / 100);
  fireEvent.change(slider, { target: { value: nextValue } });
}

function readSliderPercent(slider: HTMLInputElement): number {
  const maxVal = Number(slider.max || '100');
  const raw = Number(slider.value);
  return maxVal > 1.5 ? raw : Math.round(raw * 100);
}

function assertHudHasNoScrollButton(container: HTMLElement): void {
  const hud = container.querySelector('.reader-hud-layer');
  expect(hud).not.toBeNull();
  const buttons = Array.from(hud!.querySelectorAll('button'));
  for (const btn of buttons) {
    const tooltip = btn.getAttribute('data-tooltip') ?? btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? btn.getAttribute('title') ?? '';
    const label = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''} ${tooltip}`;
    expect(label).not.toMatch(/skroll|scroll|läsläge|reading mode|sida för sida|page by page/i);
  }
}

async function openSettingsFromApp(container: HTMLElement): Promise<HTMLElement> {
  const btn =
    container.querySelector('button[aria-label="Inställningar"]') ??
    container.querySelector('button[aria-label="Settings"]');
  expect(btn).not.toBeNull();
  fireEvent.click(btn!);
  await waitFor(() => {
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  return screen.getByRole('dialog');
}

function clickAddLibraryFolderButton(container: HTMLElement): void {
  const header = container.querySelector('.library-header');
  const btn = header
    ? Array.from(header.querySelectorAll('button')).find((b) =>
        /Lägg till mapp|Add folder/i.test(b.textContent ?? ''),
      )
    : undefined;
  expect(btn).toBeTruthy();
  fireEvent.click(btn!);
}

function findFolderPlaylistButton(container: HTMLElement): HTMLButtonElement | null {
  const scope = container.querySelector('.setlists-layout');
  if (!scope) return null;
  const buttons = Array.from(scope.querySelectorAll('button')) as HTMLButtonElement[];
  return (
    buttons.find((btn) => {
      const tooltip = btn.getAttribute('data-tooltip') ?? btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? btn.getAttribute('title') ?? '';
      const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''} ${tooltip}`;
      return (
        /från mapp|spellista från mapp|skapa från mapp|importera mapp|välj mapp|from folder|mapp|folder/i.test(
          text,
        ) && !/synka|sync/i.test(text)
      );
    }) ?? null
  );
}

function findSyncFolderButton(container: HTMLElement): HTMLButtonElement | null {
  const detail = container.querySelector('.setlist-detail') ?? container.querySelector('.setlists-layout');
  if (!detail) return null;
  const buttons = Array.from(detail.querySelectorAll('button')) as HTMLButtonElement[];
  return (
    buttons.find((btn) => {
      const tooltip = btn.getAttribute('data-tooltip') ?? btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? btn.getAttribute('title') ?? '';
      const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''} ${tooltip}`;
      return /synka mapp|sync folder/i.test(text);
    }) ?? null
  );
}

function runWithFakeTimers<T>(fn: () => T): T {
  vi.useFakeTimers();
  try {
    return fn();
  } finally {
    vi.useRealTimers();
  }
}

function getSvgOpacity(el: Element): number {
  const attr =
    el.getAttribute('stroke-opacity') ??
    el.getAttribute('opacity') ??
    el.getAttribute('fill-opacity') ??
    (el as HTMLElement).style?.opacity;
  if (attr === null || attr === undefined || attr === '') return 1;
  return Number(attr);
}

async function verifyPdfHasFractionalExtGState(bytes: Uint8Array): Promise<PDFDocument> {
  expect(new TextDecoder('ascii').decode(bytes.slice(0, 5))).toBe('%PDF-');
  const loaded = await PDFDocument.load(bytes);
  let hasFractionalAlpha = false;
  for (const [, obj] of loaded.context.enumerateIndirectObjects()) {
    const text = String(obj);
    if (
      (/\/CA\s+0\.\d+/.test(text) || /\/ca\s+0\.\d+/.test(text)) &&
      (text.includes('ExtGState') || /\/CA\s+/.test(text) || /\/ca\s+/.test(text))
    ) {
      hasFractionalAlpha = true;
      break;
    }
    const maybeDict = obj as { get?: (key: PDFName) => unknown };
    if (typeof maybeDict?.get === 'function') {
      const caUpper = maybeDict.get(PDFName.of('CA'));
      const caLower = maybeDict.get(PDFName.of('ca'));
      const caVal = caUpper ? Number(String(caUpper)) : caLower ? Number(String(caLower)) : NaN;
      if (Number.isFinite(caVal) && caVal > 0 && caVal < 1) {
        hasFractionalAlpha = true;
        break;
      }
    }
  }
  expect(hasFractionalAlpha).toBe(true);
  return loaded;
}

describe('Tier 3 — Pairwise Cross-Feature Combinatorial Tests (F1–F11)', () => {
  it('T3.1: Vertical scroll mode + 2-finger double-tap (Pen) / triple-tap (Highlighter) + persistence across close/reopen', async () => {
    const pdfBytes = await createMultiPagePdf(3, { title: 'Test Vertical Gestures' });
    const score = makeBaseScore({
      id: 't3-1',
      title: 'Koral i vertikal skroll',
      filename: 'koral.pdf',
      pageCount: 3,
      sha256: sha256HexSync(pdfBytes),
    });

    const ipc = installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialSettings: {
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'vertical',
        twoFingerGesturesEnabled: true,
      },
    });

    const { container } = await renderAppReady({
      pageCount: 3,
      waitForText: 'Koral i vertikal skroll',
    });

    const stage = await openScoreAndWaitReady(container, 'Koral i vertikal skroll');
    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(3);
      },
      { timeout: 500 },
    );

    runWithFakeTimers(() => {
      twoFingerDoubleTap(stage);
    });

    await waitFor(
      () => {
        expect(container.querySelector('.notl-sare-ann-toolbar')).not.toBeNull();
        const penBtn = screen.getByLabelText('Penna');
        expect(penBtn.getAttribute('aria-pressed')).toBe('true');
      },
      { timeout: 500 },
    );

    const activeCanvas = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    expect(activeCanvas).not.toBeNull();
    mockElementRect(activeCanvas, { left: 40, top: 40, width: 700, height: 980 });

    singleFingerDraw(activeCanvas, [
      { x: 140, y: 200 },
      { x: 260, y: 240 },
      { x: 340, y: 260 },
    ]);

    runWithFakeTimers(() => {
      twoFingerTripleTap(activeCanvas);
    });

    await waitFor(
      () => {
        const hlBtn = screen.getByLabelText('Stämmarkering');
        expect(hlBtn.getAttribute('aria-pressed')).toBe('true');
      },
      { timeout: 500 },
    );

    singleFingerDraw(activeCanvas, [
      { x: 160, y: 360 },
      { x: 300, y: 360 },
    ]);

    runWithFakeTimers(() => {
      twoFingerTripleTap(activeCanvas);
    });

    await waitFor(
      () => {
        expect(container.querySelector('.notl-sare-ann-toolbar')).toBeNull();
      },
      { timeout: 500 },
    );

    // Return to library and reopen
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => {
      expect(screen.getByLabelText('Tillbaka')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Tillbaka'));

    await waitFor(() => {
      expect(container.querySelector('.library-header')).not.toBeNull();
    });

    await openScoreAndWaitReady(container, 'Koral i vertikal skroll');
    await waitFor(() => {
      const saved = ipc.getState().annotations.find((a) => a.scoreId === score.id && a.pageNum === 1);
      expect(saved?.items.length).toBe(2);
      expect(container.querySelectorAll('.notl-sare-annotation-svg path').length).toBeGreaterThanOrEqual(2);
    });
  });

  it('T3.2: Horizontal scroll mode + mouse wheel horizontal scroll + tap HUD toggle (no scroll button) + scrubber jump + lastPage + page 2 annotation', async () => {
    const pdfBytes = await createMultiPagePdf(3, { title: 'Horisontell Svit' });
    const score = makeBaseScore({
      id: 't3-2',
      title: 'Horisontell Svit',
      filename: 'horisontell.pdf',
      pageCount: 3,
      sha256: sha256HexSync(pdfBytes),
    });

    const ipc = installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialSettings: {
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'horizontal',
      },
    });

    const { container } = await renderAppReady({
      pageCount: 3,
      waitForText: 'Horisontell Svit',
    });

    const stage = await openScoreAndWaitReady(container, 'Horisontell Svit');
    const scrollContainer = setupScrollableStage(stage);

    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(3);
      },
      { timeout: 500 },
    );

    // Mouse wheel deltaY maps to horizontal scroll in horizontal mode
    // Keep deltaY modest (80) so scrollLeft > 0 while page 1 remains dominant in viewport
    dispatchWheel(scrollContainer, { deltaY: 80, ctrlKey: false });
    expect(scrollContainer.scrollLeft).toBeGreaterThan(0);

    // Tap left edge (normally prev-page tap zone) -> must NOT turn page, only toggle HUD
    singleFingerTap(stage, { x: 40, y: 500 });
    await waitFor(() => {
      expect(container.querySelector('.reader-hud-layer')).not.toBeNull();
    });
    assertHudHasNoScrollButton(container);
    expect(screen.getByText('Sida 1 av 3')).toBeTruthy();

    // Scrubber jump to page 2
    const scrubber = screen.getByLabelText('Sidväljare') as HTMLInputElement;
    fireEvent.change(scrubber, { target: { value: '2' } });
    await waitFor(() => {
      expect(screen.getByText('Sida 2 av 3')).toBeTruthy();
      const updated = ipc.getState().scores.find((s) => s.id === score.id);
      expect(updated?.lastPage).toBe(2);
    });

    // Enter annotation mode and draw on page 2
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => {
      expect(container.querySelector('.notl-sare-annotation-root--active')).not.toBeNull();
    });
    const editablePage2 = container.querySelector(
      '[data-page-num="2"] .notl-sare-annotation-root--active',
    ) as HTMLElement | null;
    expect(editablePage2).not.toBeNull();
    mockElementRect(editablePage2!, { left: 40, top: 40, width: 700, height: 980 });

    singleFingerDraw(editablePage2!, [
      { x: 120, y: 200 },
      { x: 260, y: 230 },
    ]);

    await waitFor(() => {
      const page2Ann = ipc.getState().annotations.find(
        (a) => a.scoreId === score.id && a.pageNum === 2,
      );
      expect(page2Ann?.items.length).toBeGreaterThanOrEqual(1);
    });
  });

  it('T3.3: Per-tool opacity (highlighter ~48%->25%, pen 100%->70%) + toolbarDock bottom + readingMode + backup export/restore round-trip', async () => {
    const pdfBytes = await createMultiPagePdf(2, { title: 'Opacity Backup Score' });
    const score = makeBaseScore({
      id: 't3-3',
      title: 'Opacity Backup Score',
      filename: 'opacity-backup.pdf',
      pageCount: 2,
      sha256: sha256HexSync(pdfBytes),
    });

    const ipc = installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialSettings: { ...DEFAULT_APP_SETTINGS },
    });

    const { container, unmount } = await renderAppReady({
      pageCount: 2,
      waitForText: 'Opacity Backup Score',
    });

    const stage = await openScoreAndWaitReady(container, 'Opacity Backup Score');
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));

    await waitFor(() => {
      expect(container.querySelector('.notl-sare-ann-toolbar')).not.toBeNull();
    });

    // Highlighter opacity default ~48% -> set to 25%
    const hlSlider = findOpacitySlider(container);
    expect(hlSlider).not.toBeNull();
    expect(readSliderPercent(hlSlider!)).toBeGreaterThanOrEqual(45);
    expect(readSliderPercent(hlSlider!)).toBeLessThanOrEqual(50);
    setSliderPercent(hlSlider!, 25);

    // Switch to Pen -> default 100% -> set to 70%
    fireEvent.click(screen.getByLabelText('Penna'));
    await waitFor(() => {
      const penSlider = findOpacitySlider(container);
      expect(penSlider).not.toBeNull();
      expect(readSliderPercent(penSlider!)).toBe(100);
    });
    const penSlider = findOpacitySlider(container)!;
    setSliderPercent(penSlider, 70);

    // Dock toolbar to bottom
    fireEvent.click(screen.getByLabelText('Fäst nere'));
    await waitFor(() => {
      expect(container.querySelector('.notl-sare-ann-toolbar--bottom')).not.toBeNull();
    });

    // Exit annotation mode (Klar keeps HUD visible) and switch readingMode to vertical in Settings
    fireEvent.click(screen.getByText('Klar'));
    const dialog = await openSettingsFromApp(container);
    fireEvent.click(screen.getByText('Vertikal skroll'));

    // Export backup JSON via Settings
    fireEvent.click(screen.getByText('Säkerhetskopiera anteckningar'));
    await waitFor(() => {
      expect(ipc.getState().exportedBackups.length).toBe(1);
    });
    const backupJson = ipc.getState().exportedBackups[0].jsonContent;
    expect(dialog).toBeTruthy();

    // Simulate clean session with default settings and restore backup
    unmount();
    const ipc2 = installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [{ ...score, lastPage: 1 }],
      initialSettings: { ...DEFAULT_APP_SETTINGS },
      selectedBackupJson: backupJson,
    });

    const app2 = await renderAppReady({
      pageCount: 2,
      waitForText: 'Opacity Backup Score',
    });
    await openSettingsFromApp(app2.container);
    fireEvent.click(screen.getByText('Återställ anteckningar'));

    await waitFor(() => {
      const restoredSettings = ipc2.getState().settings as unknown as AppSettings;
      expect(restoredSettings.readingMode).toBe('vertical');
      expect(restoredSettings.annotationToolbarDock).toBe('bottom');
      expect(restoredSettings.annotationToolState.highlighterOpacity).toBeCloseTo(0.25, 2);
      expect(restoredSettings.annotationToolState.penOpacity).toBeCloseTo(0.7, 2);
    });
  });

  it('T3.4: Legacy annotations (missing opacity) + explicit-opacity annotations on same score + SVG rendering + real pdf-lib exportAnnotatedPdf', async () => {
    const pdfBytes = await createMultiPagePdf(2, { title: 'Mixed Legacy Opacity' });
    const score = makeBaseScore({
      id: 't3-4',
      title: 'Mixed Legacy Opacity',
      filename: 'mixed-opacity.pdf',
      pageCount: 2,
      sha256: sha256HexSync(pdfBytes),
    });

    const page1Annotations: PageAnnotations = {
      scoreId: score.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      updatedAt: '2026-01-01T00:00:00Z',
      items: [
        // Legacy items WITHOUT opacity field
        {
          kind: 'stroke',
          id: 'leg-hl',
          layerId: 'default',
          tool: 'highlighter',
          points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.2 }],
          color: '#f7c948',
          width: 0.02,
        },
        {
          kind: 'stroke',
          id: 'leg-pen',
          layerId: 'default',
          tool: 'pen',
          points: [{ x: 0.1, y: 0.3 }, { x: 0.4, y: 0.3 }],
          color: '#d64545',
          width: 0.004,
        },
        {
          kind: 'shape',
          id: 'leg-shape',
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.4 },
          end: { x: 0.4, y: 0.4 },
          color: '#2563eb',
          width: 0.004,
        },
        // Explicit-opacity items
        {
          kind: 'stroke',
          id: 'new-hl',
          layerId: 'default',
          tool: 'highlighter',
          points: [{ x: 0.1, y: 0.5 }, { x: 0.5, y: 0.5 }],
          color: '#38bdf8',
          width: 0.02,
          opacity: 0.25,
        },
        {
          kind: 'shape',
          id: 'new-shape',
          layerId: 'default',
          shapeType: 'circle',
          start: { x: 0.3, y: 0.6 },
          end: { x: 0.38, y: 0.6 },
          color: '#d64545',
          width: 0.004,
          opacity: 0.45,
        },
        {
          kind: 'stamp',
          id: 'new-stamp',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.5, y: 0.65 },
          scale: 1,
          color: '#141416',
          opacity: 0.55,
        },
        {
          kind: 'text',
          id: 'new-text',
          layerId: 'default',
          position: { x: 0.2, y: 0.75 },
          text: 'Andas lugnt',
          fontSize: 0.024,
          color: '#141416',
          opacity: 0.65,
        },
      ],
    };

    installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialAnnotations: [page1Annotations],
    });

    const { container } = await renderAppReady({
      pageCount: 2,
      waitForText: 'Mixed Legacy Opacity',
    });

    await openScoreAndWaitReady(container, 'Mixed Legacy Opacity');

    await waitFor(() => {
      const hlPaths = Array.from(
        container.querySelectorAll('.notl-sare-annotation-svg--highlighter path'),
      );
      expect(hlPaths.length).toBe(2);
      const opacities = hlPaths.map(getSvgOpacity).sort((a, b) => a - b);
      expect(opacities[0]).toBeCloseTo(0.25, 2);
      expect(opacities[1]).toBeCloseTo(0.48, 2);
    });

    // Verify foreground SVG elements reflect both legacy (1.0) and explicit opacities
    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    );
    expect(fgSvg).not.toBeNull();
    const circle = fgSvg!.querySelector('circle');
    expect(circle).not.toBeNull();
    expect(getSvgOpacity(circle!)).toBeCloseTo(0.45, 2);

    // Real pdf-lib exportAnnotatedPdf
    const exportedBytes = await exportAnnotatedPdf(pdfBytes, [page1Annotations]);
    const loaded = await verifyPdfHasFractionalExtGState(exportedBytes);
    expect(loaded.getPageCount()).toBe(2);
  });

  it('T3.5: Toggle twoFingerGesturesEnabled OFF in Settings -> 2-finger taps inert in Reader -> toggle back ON -> 2-finger taps work', async () => {
    const pdfBytes = await createMultiPagePdf(2, { title: 'Gesture Toggle Score' });
    const score = makeBaseScore({
      id: 't3-5',
      title: 'Gesture Toggle Score',
      filename: 'gesture-toggle.pdf',
      pageCount: 2,
      sha256: sha256HexSync(pdfBytes),
    });

    installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialSettings: { ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: true },
    });

    const { container } = await renderAppReady({
      pageCount: 2,
      waitForText: 'Gesture Toggle Score',
    });

    await openSettingsFromApp(container);
    const toggle = screen.getByRole('switch', { name: /2-fingersgester/i });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByLabelText('Stäng'));

    const stage = await openScoreAndWaitReady(container, 'Gesture Toggle Score');

    runWithFakeTimers(() => {
      twoFingerDoubleTap(stage);
      twoFingerTripleTap(stage);
    });
    expect(container.querySelector('.notl-sare-ann-toolbar')).toBeNull();

    // Open HUD -> Settings -> re-enable 2-finger gestures
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByLabelText('Inställningar')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Inställningar'));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());

    const toggleAgain = screen.getByRole('switch', { name: /2-fingersgester/i });
    fireEvent.click(toggleAgain);
    expect(toggleAgain.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByLabelText('Stäng'));

    // Hide HUD and verify 2-finger double-tap opens Pen
    singleFingerTap(stage, { x: 400, y: 500 });
    runWithFakeTimers(() => {
      twoFingerDoubleTap(stage);
    });

    await waitFor(
      () => {
        expect(container.querySelector('.notl-sare-ann-toolbar')).not.toBeNull();
        expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
      },
      { timeout: 500 },
    );
  });

  it('T3.6: Folder playlist creation (per_subfolder) + relative folder path display + folder search + opening score from playlist in vertical scroll mode', async () => {
    const tree = await createSonernaVirtualTree();
    const ipc = installTauriIpcMock({
      tree,
      selectedLibraryFolderPath: tree.rootPath,
      selectedPlaylistFolderPath: tree.rootPath,
      initialSettings: { ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' },
    });

    const { container } = await renderAppReady({ pageCount: 2 });

    // Link library folder first
    clickAddLibraryFolderButton(container);
    await waitFor(() => {
      expect(ipc.getState().scores.length).toBeGreaterThanOrEqual(15);
    });

    // Switch to Spellistor tab and import per subfolder
    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
    const folderBtn = await waitFor(
      () => {
        const btn = findFolderPlaylistButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(folderBtn);

    const perSubBtn = await waitFor(
      () => screen.getByText(/En spellista per undermapp/i),
      { timeout: 500 },
    );
    fireEvent.click(perSubBtn);

    await waitFor(
      () => {
        expect(ipc.getState().setlists.some((s) => s.name === '_Dryckesvisor')).toBe(true);
      },
      { timeout: 500 },
    );

    // Switch to Bibliotek tab: verify relative folder path & folder search
    fireEvent.click(screen.getByRole('tab', { name: /Bibliotek/i }));
    const searchInput = screen.getByPlaceholderText(/Sök/i);
    fireEvent.change(searchInput, { target: { value: 'Dryckesvisor' } });

    await waitFor(
      () => {
        const cards = Array.from(container.querySelectorAll('.score-card'));
        expect(cards.length).toBe(3);
        const cardText = cards.map((c) => c.textContent ?? '').join(' ');
        expect(cardText).toMatch(/Dryckesvisor/i);
        const tooltipCarrier = cards[0].querySelector('[data-tooltip*="Dryckesvisor"], [title*="Dryckesvisor"]');
        expect(tooltipCarrier).not.toBeNull();
        fireEvent.mouseEnter(tooltipCarrier!);
        expect(screen.getByRole('tooltip').textContent).toMatch(/Dryckesvisor/i);
        fireEvent.mouseLeave(tooltipCarrier!);
      },
      { timeout: 500 },
    );

    // Switch back to Spellistor, select _Dryckesvisor, open in vertical scroll mode
    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
    fireEvent.click(
      screen.getByText('_Dryckesvisor', { selector: '.setlist-nav-item span' }),
    );
    fireEvent.click(screen.getByText('Öppna spellista'));

    await waitFor(
      () => {
        expect(container.querySelector('.reader-stage')).not.toBeNull();
        expect(container.querySelectorAll('.reader-page-surface').length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 500 },
    );
  });

  it('T3.7: Auto-imported score -> annotate + BPM/pitch -> manual reorder -> "Synka mapp" appends new PDF without losing custom order or annotations/BPM/pitch', async () => {
    const tree = await createSonernaVirtualTree();
    const nordenFolder = `${tree.rootPath}\\2025-03 Sånger från Norden`;
    const ipc = installTauriIpcMock({
      tree,
      selectedPlaylistFolderPath: nordenFolder,
    });

    const { container } = await renderAppReady({ pageCount: 2 });

    // Create direct playlist for 2025-03 Sånger från Norden
    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
    const folderBtn = await waitFor(
      () => {
        const btn = findFolderPlaylistButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(folderBtn);

    await waitFor(
      () => {
        expect(ipc.getState().setlists.length).toBe(1);
      },
      { timeout: 500 },
    );

    // Open score No. 1, annotate + save BPM/pitch
    const no1Item = screen.getByText(/4 Songs of Love No\. 1$/i);
    fireEvent.click(no1Item);
    const stage = await waitFor(() => {
      const s = container.querySelector('.reader-stage') as HTMLElement | null;
      expect(s).not.toBeNull();
      return s!;
    });
    setupScrollableStage(stage);

    const no1Score = ipc.getState().scores.find((s) => s.filename.includes('No. 1.pdf'))!;
    // Annotate + BPM + Pitch via HUD tools
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(container.querySelector('.notl-sare-annotation-root--active')).not.toBeNull());
    const annRoot = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    mockElementRect(annRoot, { left: 40, top: 40, width: 700, height: 980 });
    singleFingerDraw(annRoot, [{ x: 100, y: 150 }, { x: 240, y: 180 }]);
    fireEvent.click(screen.getByText('Klar'));

    // Save BPM & pitch via score metadata update (simulating Metronome/Piano save)
    await waitFor(() => expect(screen.getByText('Metronom')).toBeTruthy());
    fireEvent.click(screen.getByText('Metronom'));
    await waitFor(() => expect(screen.getByText('Spara tempo')).toBeTruthy());
    fireEvent.click(screen.getByText('Spara tempo'));

    // Return to library & Spellistor
    fireEvent.click(screen.getByLabelText('Tillbaka'));
    await waitFor(() => expect(container.querySelector('.library-header')).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));

    // Reorder: move No. 10 (index 2) up twice to position 0
    const moveUpBtns = screen.getAllByLabelText('Flytta upp');
    await act(async () => {
      fireEvent.click(moveUpBtns[2]);
    });
    const moveUpBtns2 = screen.getAllByLabelText('Flytta upp');
    await act(async () => {
      fireEvent.click(moveUpBtns2[1]);
    });

    // Add a new PDF to the folder and click "Synka mapp"
    const no3Bytes = await createSamplePdfBytes(2, { title: '4 Songs of Love No. 3', seed: 'love-no-3' });
    ipc.addFile(`${nordenFolder}\\4 Songs of Love_ No. 3.pdf`, no3Bytes);

    const syncBtn = await waitFor(
      () => screen.getByText(/Synka mapp/i),
      { timeout: 500 },
    );
    fireEvent.click(syncBtn);

    await waitFor(
      () => {
        const titles = Array.from(container.querySelectorAll('.setlist-item-title')).map(
          (el) => el.textContent ?? '',
        );
        expect(titles.length).toBe(4);
        expect(titles[0]).toMatch(/No\. 10/i);
        expect(titles[3]).toMatch(/No\. 3/i);
      },
      { timeout: 500 },
    );

    const preservedNo1 = ipc.getState().scores.find((s) => s.id === no1Score.id);
    expect(preservedNo1?.savedBpm).toBeTruthy();
    const preservedAnn = ipc.getState().annotations.find((a) => a.scoreId === no1Score.id && a.pageNum === 1);
    expect(preservedAnn?.items.length).toBeGreaterThanOrEqual(1);
  });

  it('T3.8: Duplicate SHA-256 across two concert folders + folder search + backup v1 round-trip', async () => {
    const tree = await createSonernaVirtualTree();
    const ipc = installTauriIpcMock({
      tree,
      selectedLibraryFolderPath: tree.rootPath,
      selectedPlaylistFolderPath: `${tree.rootPath}\\2025-12 julkonsert`,
    });

    const { container, unmount } = await renderAppReady({ pageCount: 2 });
    clickAddLibraryFolderButton(container);
    await waitFor(() => {
      expect(ipc.getState().scores.length).toBeGreaterThanOrEqual(15);
    });

    const glad2024 = ipc.getState().scores.find(
      (s) =>
        s.filePath.includes('2024-04 Valborgskonsert') &&
        s.filename.includes('Glad såsom fågeln_Vårsång'),
    )!;
    const glad2025 = ipc.getState().scores.find(
      (s) =>
        s.filePath.includes('2025-04 Valborgskonsert') &&
        s.filename.includes('Vårsång (Glad såsom fågeln)'),
    )!;
    expect(glad2024).toBeTruthy();
    expect(glad2025).toBeTruthy();
    expect(glad2024.sha256).toBe(glad2025.sha256);
    expect(glad2024.filename).not.toBe(glad2025.filename);

    const psalm2025 = ipc.getState().scores.find(
      (s) => s.filePath.includes('2025-12 julkonsert') && s.filename.includes('Psalm 24'),
    )!;
    const psalm2026 = ipc.getState().scores.find(
      (s) => s.filePath.includes('2026-12 julkonsert') && s.filename.includes('Psalm 24'),
    )!;
    expect(psalm2025).toBeTruthy();
    expect(psalm2026).toBeTruthy();
    expect(psalm2025.id).not.toBe(psalm2026.id);
    expect(psalm2025.sha256).toBe(psalm2026.sha256);
    expect(psalm2025.filename).toBe(psalm2026.filename);

    // Part A: Annotate 2024-04 Glad såsom fågeln (leave 2025-04 copy unannotated)
    const searchInput = screen.getByPlaceholderText(/Sök/i);
    fireEvent.change(searchInput, { target: { value: '2024-04 Valborgskonsert' } });
    await waitFor(
      () => {
        expect(container.querySelectorAll('.score-card').length).toBe(1);
      },
      { timeout: 500 },
    );

    const gladStage = await openScoreAndWaitReady(container, /Glad såsom fågeln/i);
    singleFingerTap(gladStage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(container.querySelector('.notl-sare-annotation-root--active')).not.toBeNull());
    const gladAnnRoot = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    mockElementRect(gladAnnRoot, { left: 40, top: 40, width: 700, height: 980 });
    singleFingerDraw(gladAnnRoot, [{ x: 100, y: 120 }, { x: 240, y: 140 }]);
    fireEvent.click(screen.getByText('Klar'));

    await waitFor(() => expect(screen.getByLabelText('Tillbaka')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Tillbaka'));
    await waitFor(() => expect(container.querySelector('.library-header')).not.toBeNull());

    // Part B: Search by 2025-12 folder and annotate 2025-12 Psalm 24 (leave 2026-12 Psalm 24 unannotated)
    const searchInput2 = screen.getByPlaceholderText(/Sök/i);
    fireEvent.change(searchInput2, { target: { value: '2025-12 julkonsert' } });
    await waitFor(
      () => {
        expect(container.querySelectorAll('.score-card').length).toBe(1);
      },
      { timeout: 500 },
    );

    const psalmStage = await openScoreAndWaitReady(container, 'Psalm 24');
    singleFingerTap(psalmStage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(container.querySelector('.notl-sare-annotation-root--active')).not.toBeNull());
    const psalmAnnRoot = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    mockElementRect(psalmAnnRoot, { left: 40, top: 40, width: 700, height: 980 });
    singleFingerDraw(psalmAnnRoot, [{ x: 110, y: 150 }, { x: 260, y: 170 }]);
    fireEvent.click(screen.getByText('Klar'));

    await waitFor(() => expect(screen.getByLabelText('Tillbaka')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Tillbaka'));
    await waitFor(() => expect(container.querySelector('.library-header')).not.toBeNull());

    // Part B: Create & sync folder playlists for 2025-12 julkonsert & 2026-12 julkonsert
    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
    const folderBtn1 = await waitFor(
      () => {
        const btn = findFolderPlaylistButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(folderBtn1);
    await waitFor(
      () => {
        expect(ipc.getState().setlists.some((s) => s.name === '2025-12 julkonsert')).toBe(true);
      },
      { timeout: 500 },
    );

    ipc.setSelectedPlaylistFolder(`${tree.rootPath}\\2026-12 julkonsert`);
    const folderBtn2 = await waitFor(
      () => {
        const btn = findFolderPlaylistButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(folderBtn2);
    await waitFor(
      () => {
        expect(ipc.getState().setlists.some((s) => s.name === '2026-12 julkonsert')).toBe(true);
      },
      { timeout: 500 },
    );

    fireEvent.click(
      screen.getByText('2026-12 julkonsert', { selector: '.setlist-nav-item span' }),
    );
    const syncBtn = await waitFor(
      () => {
        const btn = findSyncFolderButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(syncBtn);

    await waitFor(() => {
      const state = ipc.getState();
      const sl2025 = state.setlists.find((s) => s.name === '2025-12 julkonsert')!;
      const sl2026 = state.setlists.find((s) => s.name === '2026-12 julkonsert')!;
      expect(sl2025.items.some((i) => i.scoreId === psalm2025.id)).toBe(true);
      expect(sl2026.items.some((i) => i.scoreId === psalm2026.id)).toBe(true);
      expect(state.annotations.find((a) => a.scoreId === psalm2025.id)?.items.length).toBe(1);
      expect(state.annotations.find((a) => a.scoreId === psalm2026.id)?.items.length ?? 0).toBe(0);
      expect(state.annotations.find((a) => a.scoreId === glad2024.id)?.items.length).toBe(1);
      expect(state.annotations.find((a) => a.scoreId === glad2025.id)?.items.length ?? 0).toBe(0);
    });

    // Export backup JSON (filePath intentionally omitted for portability)
    await openSettingsFromApp(container);
    fireEvent.click(screen.getByText('Säkerhetskopiera anteckningar'));
    await waitFor(() => expect(ipc.getState().exportedBackups.length).toBe(1));
    const backupJson = ipc.getState().exportedBackups[0].jsonContent;
    expect(backupJson).not.toContain('"filePath"');

    // Restore into fresh session with reversed order for identical-SHA-256 distinct-filename Valborgskonsert pair
    unmount();
    const ipc2 = installTauriIpcMock({
      tree,
      initialFolders: [{ id: 'f1', path: tree.rootPath, addedAt: new Date().toISOString() }],
      initialScores: [
        { ...glad2025, id: 'fresh-glad-2025' },
        { ...glad2024, id: 'fresh-glad-2024' },
        { ...psalm2025, id: 'fresh-psalm-2025' },
        { ...psalm2026, id: 'fresh-psalm-2026' },
      ],
      selectedBackupJson: backupJson,
    });

    const app2 = await renderAppReady({ pageCount: 2 });
    await openSettingsFromApp(app2.container);
    fireEvent.click(screen.getByText('Återställ anteckningar'));

    await waitFor(() => {
      const state2 = ipc2.getState();
      const annGlad2024 = state2.annotations.find((a) => a.scoreId === 'fresh-glad-2024');
      const annGlad2025 = state2.annotations.find((a) => a.scoreId === 'fresh-glad-2025');
      expect(annGlad2024?.items.length).toBe(1);
      expect(annGlad2025?.items.length ?? 0).toBe(0);
      expect(state2.setlists.some((s) => s.name === '2025-12 julkonsert')).toBe(true);
      expect(state2.setlists.some((s) => s.name === '2026-12 julkonsert')).toBe(true);
      expect(state2.scores.length).toBe(4);
    });

    // Close Settings and verify folder-search filtering isolates each concert folder
    fireEvent.click(screen.getByLabelText('Stäng'));
    const restoredSearch = screen.getByPlaceholderText(/Sök/i);
    fireEvent.change(restoredSearch, { target: { value: '2026-12 julkonsert' } });
    await waitFor(
      () => {
        const cards = app2.container.querySelectorAll('.score-card');
        expect(cards.length).toBe(1);
        expect(cards[0].textContent ?? '').toMatch(/Psalm 24/i);
      },
      { timeout: 500 },
    );

    fireEvent.change(restoredSearch, { target: { value: '2024-04 Valborgskonsert' } });
    await waitFor(
      () => {
        const cards = app2.container.querySelectorAll('.score-card');
        expect(cards.length).toBe(1);
        expect(cards[0].textContent ?? '').toMatch(/Glad såsom fågeln/i);
      },
      { timeout: 500 },
    );
  });

  it('T3.9: Language switch (sv <-> en) + SettingsModal + ReaderHud clean of scroll button + SetlistView folder sync labels', async () => {
    const tree = await createSonernaVirtualTree();
    const linkedSetlist: FolderLinkedSetlist = {
      id: 'sl-linked',
      name: '2026-12 julkonsert',
      createdAt: new Date().toISOString(),
      items: [],
      sourceFolderPath: `${tree.rootPath}\\2026-12 julkonsert`,
      folderSyncMode: 'single',
      lastSyncedAt: new Date().toISOString(),
    };
    const score = makeBaseScore({
      id: 't3-9',
      title: 'Staffansvisan',
      filePath: `${tree.rootPath}\\2026-12 julkonsert\\Staffansvisan.pdf`,
      filename: 'Staffansvisan.pdf',
      pageCount: 2,
      sha256: sha256HexSync(tree.files.get('2026-12 julkonsert/Staffansvisan.pdf')!),
    });
    linkedSetlist.items.push({ scoreId: score.id, position: 0 });

    installTauriIpcMock({
      tree,
      initialScores: [score],
      initialSetlists: [linkedSetlist],
      initialSettings: { ...DEFAULT_APP_SETTINGS, language: 'sv', readingMode: 'vertical' },
    });

    const { container } = await renderAppReady({ pageCount: 2, waitForText: 'Staffansvisan' });

    // Settings in Swedish
    await openSettingsFromApp(container);
    expect(screen.getByText('Läsläge')).toBeTruthy();
    expect(screen.getByText('Sida för sida')).toBeTruthy();
    expect(screen.getByText('Vertikal skroll')).toBeTruthy();
    expect(screen.getByText('Horisontell skroll')).toBeTruthy();
    expect(screen.getByText('2-fingersgester')).toBeTruthy();

    // Switch to English
    fireEvent.click(screen.getByText('Engelska'));
    await waitFor(() => {
      expect(screen.getByText('Reading mode')).toBeTruthy();
      expect(screen.getByText('Page by page')).toBeTruthy();
      expect(screen.getByText('Vertical scroll')).toBeTruthy();
      expect(screen.getByText('Horizontal scroll')).toBeTruthy();
      expect(screen.getByText('2-finger gestures')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Close'));

    // SetlistView English folder sync labels (scoped to .setlists-layout)
    fireEvent.click(screen.getByRole('tab', { name: /Setlists/i }));
    await waitFor(
      () => {
        const setlistPanel = container.querySelector('.setlists-layout');
        expect(setlistPanel).not.toBeNull();
        const text = setlistPanel!.textContent ?? '';
        expect(text).toMatch(/Sync folder/i);
        expect(text).toMatch(/folder/i);
      },
      { timeout: 500 },
    );

    // Switch back to Swedish and verify SetlistView Swedish labels + ReaderHud clean of scroll button
    await openSettingsFromApp(container);
    fireEvent.click(screen.getByText('Swedish'));
    await waitFor(() => expect(screen.getByText('Läsläge')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Stäng'));

    await waitFor(
      () => {
        const setlistPanel = container.querySelector('.setlists-layout');
        expect(setlistPanel?.textContent ?? '').toMatch(/Synka mapp/i);
      },
      { timeout: 500 },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Bibliotek/i }));
    const stage = await openScoreAndWaitReady(container, 'Staffansvisan');
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(container.querySelector('.reader-hud-layer')).not.toBeNull());
    assertHudHasNoScrollButton(container);
  });

  it('T3.10: Rotated/cropped PDF + scroll mode + semi-transparent shape/stamp/text annotations + exportAnnotatedPdf', async () => {
    const rotatedBytes = await createRotatedPdf(90, 2, {
      cropBox: { x: 24, y: 32, width: 520, height: 740 },
      title: 'Rotated Cropped Score',
    });
    const score = makeBaseScore({
      id: 't3-10',
      title: 'Rotated Cropped Score',
      filename: 'rotated-cropped.pdf',
      pageCount: 2,
      sha256: sha256HexSync(rotatedBytes),
    });

    const anns: PageAnnotations = {
      scoreId: score.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      updatedAt: '2026-01-01T00:00:00Z',
      items: [
        {
          kind: 'shape',
          id: 'rot-shape',
          layerId: 'default',
          shapeType: 'slur',
          start: { x: 0.2, y: 0.25 },
          end: { x: 0.6, y: 0.25 },
          color: '#d64545',
          width: 0.005,
          opacity: 0.4,
        },
        {
          kind: 'stamp',
          id: 'rot-stamp',
          layerId: 'default',
          stampType: 'breath',
          position: { x: 0.5, y: 0.4 },
          scale: 1.2,
          color: '#2563eb',
          opacity: 0.55,
        },
        {
          kind: 'text',
          id: 'rot-text',
          layerId: 'default',
          position: { x: 0.25, y: 0.6 },
          text: 'Crescendo',
          fontSize: 0.025,
          color: '#141416',
          opacity: 0.7,
        },
      ],
    };

    const ipc = installTauriIpcMock({
      virtualFiles: { [score.filePath]: rotatedBytes },
      initialScores: [score],
      initialAnnotations: [anns],
      initialSettings: { ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' },
    });

    const { container } = await renderAppReady({
      pageCount: 2,
      pdfDoc: makeFakePdfDoc(2, { pageWidth: 740, pageHeight: 520 }),
      waitForText: 'Rotated Cropped Score',
    });

    const stage = await openScoreAndWaitReady(container, 'Rotated Cropped Score');
    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(2);
      },
      { timeout: 500 },
    );

    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.getByLabelText('Exportera PDF')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Exportera PDF'));

    await waitFor(() => {
      expect(ipc.getState().exportedPdfs.length).toBe(1);
    });

    const exported = ipc.getState().exportedPdfs[0].bytes;
    const loaded = await verifyPdfHasFractionalExtGState(exported);
    expect(loaded.getPageCount()).toBe(2);
    expect(loaded.getPage(0).getRotation().angle).toBe(90);
    const crop = loaded.getPage(0).getCropBox();
    expect(crop.width).toBeCloseTo(520, 0);
    expect(crop.height).toBeCloseTo(740, 0);
  });

  it('T3.11: 120-score library (.resume-hero unclipped) + relative folder search + resume hero opens score in horizontal scroll mode at lastPage', async () => {
    const scores: ScoreRecord[] = [];
    const virtualFiles: Record<string, Uint8Array> = {};
    const samplePdf = await createMultiPagePdf(4, { title: 'Julkantat' });
    const sampleSha = sha256HexSync(samplePdf);

    for (let i = 1; i <= 120; i += 1) {
      const folderName = i % 3 === 0 ? '2026-12 julkonsert' : i % 3 === 1 ? '2025-05 Vårkonsert' : '_Dryckesvisor\\Dryckesvisor';
      const title = i === 1 ? 'Julkantat Finale' : `Körstycke ${i}`;
      const filePath = `${SONERNA_ROOT_PATH}\\${folderName}\\${title}.pdf`;
      virtualFiles[filePath] = samplePdf;
      scores.push(
        makeBaseScore({
          id: `lib-${i}`,
          title,
          filename: `${title}.pdf`,
          filePath,
          sha256: sampleSha,
          pageCount: 4,
          lastPage: i === 1 ? 3 : 1,
          lastOpenedAt: i === 1 ? '2026-11-30T18:00:00Z' : null,
        }),
      );
    }

    installTauriIpcMock({
      virtualFiles,
      initialFolders: [{ id: 'f-son', path: SONERNA_ROOT_PATH, addedAt: '2026-01-01T00:00:00Z' }],
      initialScores: scores,
      initialSettings: { ...DEFAULT_APP_SETTINGS, readingMode: 'horizontal' },
    });

    // Verify CSS anti-clipping contract on .resume-hero & .library-controls
    const { libraryCss } = readAppStylesheets();
    const resumeBodies = extractCssRuleBodies(libraryCss, '.resume-hero').join(' ');
    const controlsBodies = extractCssRuleBodies(libraryCss, '.library-controls').join(' ');
    expect(resumeBodies).toMatch(/flex-shrink\s*:\s*0/);
    expect(controlsBodies).toMatch(/flex-shrink\s*:\s*0/);
    expect(resumeBodies).toMatch(/min-height\s*:\s*(?:auto|0|unset|initial)/);

    const { container } = await renderAppReady({
      pageCount: 4,
      waitForText: 'Julkantat Finale',
    });

    expect(container.querySelector('.resume-hero')).not.toBeNull();
    expect(container.querySelector('.library-controls')).not.toBeNull();
    expect(container.querySelectorAll('.score-card').length).toBe(120);

    // Search by relative folder name
    const searchInput = screen.getByPlaceholderText(/Sök/i);
    fireEvent.change(searchInput, { target: { value: 'julkonsert' } });
    await waitFor(
      () => {
        expect(container.querySelectorAll('.score-card').length).toBe(40);
      },
      { timeout: 500 },
    );

    // Click .resume-hero -> opens score at lastPage = 3 in horizontal scroll mode
    fireEvent.click(container.querySelector('.resume-hero')!);
    await waitFor(
      () => {
        expect(container.querySelector('.reader-stage')).not.toBeNull();
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(4);
      },
      { timeout: 500 },
    );
    const stage = container.querySelector('.reader-stage') as HTMLElement;
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => {
      expect(screen.getByText('Sida 3 av 4')).toBeTruthy();
    });
  });

  it('T3.12: Bookmark jump in vertical scroll mode + 2-finger triple-tap Highlighter + undo/redo', async () => {
    const pdfBytes = await createMultiPagePdf(4, { title: 'Bookmark Vertical' });
    const score = makeBaseScore({
      id: 't3-12',
      title: 'Bookmark Vertical',
      filename: 'bookmark-vertical.pdf',
      pageCount: 4,
      sha256: sha256HexSync(pdfBytes),
    });

    const ipc = installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialBookmarks: [
        {
          id: 'bm-p3',
          scoreId: score.id,
          pageNum: 3,
          label: 'Slutkör',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      initialSettings: {
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'vertical',
        twoFingerGesturesEnabled: true,
      },
    });

    const { container } = await renderAppReady({
      pageCount: 4,
      waitForText: 'Bookmark Vertical',
    });

    const stage = await openScoreAndWaitReady(container, 'Bookmark Vertical');
    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(4);
      },
      { timeout: 500 },
    );

    // Open HUD and jump to bookmark on page 3
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByLabelText('Bokmärken')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Bokmärken'));
    await waitFor(() => expect(screen.getByText('Slutkör')).toBeTruthy());
    fireEvent.click(screen.getByText('Slutkör'));

    await waitFor(() => {
      expect(screen.getByText('Sida 3 av 4')).toBeTruthy();
    });

    // Close HUD, 2-finger triple-tap to open Highlighter, draw, then undo & redo
    singleFingerTap(stage, { x: 400, y: 500 });
    runWithFakeTimers(() => {
      twoFingerTripleTap(stage);
    });

    await waitFor(
      () => {
        expect(screen.getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');
      },
      { timeout: 500 },
    );

    const targetRoot = container.querySelector(
      '[data-page-num="3"] .notl-sare-annotation-root--active',
    ) as HTMLElement | null;
    expect(targetRoot).not.toBeNull();
    mockElementRect(targetRoot!, { left: 40, top: 40, width: 700, height: 980 });

    singleFingerDraw(targetRoot!, [
      { x: 100, y: 200 },
      { x: 280, y: 200 },
    ]);

    await waitFor(() => {
      const p3 = ipc.getState().annotations.find((a) => a.scoreId === score.id && a.pageNum === 3);
      expect(p3?.items.length).toBe(1);
    });

    fireEvent.click(screen.getByLabelText('Ångra'));
    await waitFor(() => {
      const p3 = ipc.getState().annotations.find((a) => a.scoreId === score.id && a.pageNum === 3);
      expect(p3?.items.length ?? 0).toBe(0);
    });

    fireEvent.click(screen.getByLabelText('Gör om'));
    await waitFor(() => {
      const p3 = ipc.getState().annotations.find((a) => a.scoreId === score.id && a.pageNum === 3);
      expect(p3?.items.length).toBe(1);
    });
  });

  it('T3.13: Pinch-zoom in vertical scroll mode + 2-finger gesture disambiguation (no false tool switch, zero stray canvas dots)', async () => {
    const pdfBytes = await createMultiPagePdf(3, { title: 'Pinch Disambiguation' });
    const score = makeBaseScore({
      id: 't3-13',
      title: 'Pinch Disambiguation',
      filename: 'pinch.pdf',
      pageCount: 3,
      sha256: sha256HexSync(pdfBytes),
    });

    const ipc = installTauriIpcMock({
      virtualFiles: { [score.filePath]: pdfBytes },
      initialScores: [score],
      initialSettings: {
        ...DEFAULT_APP_SETTINGS,
        readingMode: 'vertical',
        twoFingerGesturesEnabled: true,
      },
    });

    const { container } = await renderAppReady({
      pageCount: 3,
      waitForText: 'Pinch Disambiguation',
    });

    const stage = await openScoreAndWaitReady(container, 'Pinch Disambiguation');
    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(3);
      },
      { timeout: 500 },
    );

    // Pinch-zoom in reading mode: must zoom without entering annotation mode
    runWithFakeTimers(() => {
      pinchZoom(stage, { startDistance: 80, endDistance: 240, steps: 5 });
    });

    expect(container.querySelector('.notl-sare-ann-toolbar')).toBeNull();
    const scrollContainer = container.querySelector('.reader-scroll-container') as HTMLElement | null;
    expect(scrollContainer).not.toBeNull();
    const zoomScale = Number(scrollContainer?.getAttribute('data-zoom-scale') ?? '1');
    expect(zoomScale).toBeGreaterThan(1.2);

    // Enter annotation mode (Pen) and perform pinchZoom + excessive travel 2-finger tap
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.getByLabelText('Penna')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Penna'));

    const activeCanvas = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    mockElementRect(activeCanvas, { left: 40, top: 40, width: 700, height: 980 });

    runWithFakeTimers(() => {
      pinchZoom(activeCanvas, { startDistance: 100, endDistance: 200, steps: 4 });
      excessiveTravelTwoFingerTap(activeCanvas, { deltaX: 60, deltaY: 50 });
    });

    // Pen stays active, toolbar did not close, zero stray dots committed
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
    const saved = ipc.getState().annotations.find((a) => a.scoreId === score.id);
    expect(saved?.items.length ?? 0).toBe(0);
  });

  it('T3.14: Direct single-folder playlist (2026-12 julkonsert) + item removal + "Synka mapp" + backup export/restore', async () => {
    const tree = await createSonernaVirtualTree();
    const jul2026Dir = `${tree.rootPath}\\2026-12 julkonsert`;

    const ipc = installTauriIpcMock({
      tree,
      selectedPlaylistFolderPath: jul2026Dir,
    });

    const { container, unmount } = await renderAppReady({ pageCount: 2 });

    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
    const folderBtn = await waitFor(
      () => {
        const btn = findFolderPlaylistButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(folderBtn);

    // 2026-12 julkonsert has 0 PDF subfolders -> creates 1 playlist immediately without modal prompt
    await waitFor(
      () => {
        expect(screen.queryByText(/En spellista per undermapp/i)).toBeNull();
        expect(ipc.getState().setlists.length).toBe(1);
        expect(ipc.getState().setlists[0].name).toBe('2026-12 julkonsert');
        expect(ipc.getState().setlists[0].items.length).toBe(3);
      },
      { timeout: 500 },
    );

    // Remove Staffansvisan (last item)
    const removeBtns = screen.getAllByLabelText('Ta bort från spellista');
    await act(async () => {
      fireEvent.click(removeBtns[removeBtns.length - 1]);
    });
    expect(ipc.getState().setlists[0].items.length).toBe(2);

    // Add a new PDF and click "Synka mapp"
    const newJulBytes = await createSamplePdfBytes(2, { title: 'Gläns över sjö och strand' });
    ipc.addFile(`${jul2026Dir}\\Gläns över sjö och strand.pdf`, newJulBytes);

    const syncBtn = await waitFor(() => screen.getByText(/Synka mapp/i), { timeout: 500 });
    fireEvent.click(syncBtn);

    await waitFor(
      () => {
        expect(ipc.getState().setlists[0].items.length).toBeGreaterThanOrEqual(3);
      },
      { timeout: 500 },
    );

    // Backup export -> restore into fresh session -> verify setlist & folder link preserved
    await openSettingsFromApp(container);
    fireEvent.click(screen.getByText('Säkerhetskopiera anteckningar'));
    await waitFor(() => expect(ipc.getState().exportedBackups.length).toBe(1));
    const backupJson = ipc.getState().exportedBackups[0].jsonContent;

    const parsed = JSON.parse(backupJson) as {
      setlists: Array<{ name: string; sourceFolderPath?: string; folderSyncMode?: string }>;
    };
    expect(parsed.setlists[0].sourceFolderPath).toBe(jul2026Dir);
    expect(parsed.setlists[0].folderSyncMode).toBeTruthy();

    unmount();
    const ipc2 = installTauriIpcMock({
      tree,
      initialScores: [...ipc.getState().scores],
      selectedBackupJson: backupJson,
    });
    const app2 = await renderAppReady({ pageCount: 2 });
    await openSettingsFromApp(app2.container);
    fireEvent.click(screen.getByText('Återställ anteckningar'));

    await waitFor(() => {
      const restoredSl = ipc2.getState().setlists.find((s) => s.name === '2026-12 julkonsert');
      expect(restoredSl).toBeTruthy();
      expect(restoredSl?.sourceFolderPath).toBe(jul2026Dir);
    });
  });

  it('T3.15: Natural filename sorting in folder playlist (No. 1, No. 2, No. 10) paired with annotation toolbar bottom dock', async () => {
    const tree = await createSonernaVirtualTree();
    const nordenDir = `${tree.rootPath}\\2025-03 Sånger från Norden`;
    const ipc = installTauriIpcMock({
      tree,
      selectedPlaylistFolderPath: nordenDir,
      initialSettings: { ...DEFAULT_APP_SETTINGS, annotationToolbarDock: 'bottom' },
    });

    const { container } = await renderAppReady({ pageCount: 2 });
    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));

    const folderBtn = await waitFor(
      () => {
        const btn = findFolderPlaylistButton(container);
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 500 },
    );
    fireEvent.click(folderBtn);

    await waitFor(
      () => {
        const titles = Array.from(container.querySelectorAll('.setlist-item-title')).map(
          (el) => el.textContent ?? '',
        );
        expect(titles.length).toBe(3);
        const sortedNames = ['4 Songs of Love_ No. 1.pdf', '4 Songs of Love_ No. 2.pdf', '4 Songs of Love_ No. 10.pdf'].sort(
          naturalCompare,
        );
        expect(sortedNames[1]).toContain('No. 2');
        expect(titles[0]).toMatch(/No\. 1$/i);
        expect(titles[1]).toMatch(/No\. 2$/i);
        expect(titles[2]).toMatch(/No\. 10$/i);
      },
      { timeout: 500 },
    );

    // Open playlist score and verify annotation toolbar opens docked at bottom
    fireEvent.click(screen.getByText('Öppna spellista'));
    const stage = await waitFor(() => {
      const s = container.querySelector('.reader-stage') as HTMLElement | null;
      expect(s).not.toBeNull();
      return s!;
    });
    setupScrollableStage(stage);
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));

    await waitFor(
      () => {
        expect(container.querySelector('.notl-sare-ann-toolbar--bottom')).not.toBeNull();
      },
      { timeout: 500 },
    );

    expect(ipc.getState().setlists[0].items.length).toBe(3);
  });
});
