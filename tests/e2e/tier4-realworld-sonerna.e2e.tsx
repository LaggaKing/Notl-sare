import { stat } from 'node:fs/promises';
import * as path from 'node:path';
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
  createSamplePdfBytes,
  sha256HexSync,
} from './helpers/pdfFixtures';
import {
  buildSonernaTempDir,
  createSonernaVirtualTree,
  installTauriIpcMock,
  SONERNA_ROOT_PATH,
  type FolderLinkedSetlist,
} from './helpers/sonernaTree';
import {
  dispatchWheel,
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

function setupScrollableStage(stage: HTMLElement): HTMLElement {
  mockElementRect(stage, { left: 0, top: 0, width: 800, height: 1100 });
  const scrollCandidate =
    (stage.querySelector('[data-reading-mode], [class*="scroll"]') as HTMLElement | null) ?? stage;

  const ensureProps = (el: HTMLElement) => {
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

  ensureProps(stage);
  if (scrollCandidate !== stage) ensureProps(scrollCandidate);
  return scrollCandidate;
}

async function openScoreByTitle(container: HTMLElement, titleMatch: string | RegExp): Promise<HTMLElement> {
  const buttons = Array.from(container.querySelectorAll('.score-card-open'));
  const target = buttons.find((b) =>
    typeof titleMatch === 'string'
      ? (b.textContent ?? '').includes(titleMatch)
      : titleMatch.test(b.textContent ?? ''),
  );
  expect(target).toBeTruthy();
  fireEvent.click(target!);

  await waitFor(() => {
    expect(container.querySelector('.reader-stage')).not.toBeNull();
    expect(container.querySelector('canvas.reader-page-canvas')).not.toBeNull();
  });

  const stage = container.querySelector('.reader-stage') as HTMLElement;
  setupScrollableStage(stage);
  return stage;
}

async function openSettingsModal(container: HTMLElement): Promise<HTMLElement> {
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

function runWithFakeTimers<T>(fn: () => T): T {
  vi.useFakeTimers();
  try {
    return fn();
  } finally {
    vi.useRealTimers();
  }
}

async function verifyExportedPdfValidWithOpacity(bytes: Uint8Array): Promise<PDFDocument> {
  expect(new TextDecoder('ascii').decode(bytes.slice(0, 5))).toBe('%PDF-');
  const loaded = await PDFDocument.load(bytes);
  let hasFractionalAlpha = false;
  for (const [, obj] of loaded.context.enumerateIndirectObjects()) {
    const text = String(obj);
    if (/\/CA\s+0\.\d+/.test(text) || /\/ca\s+0\.\d+/.test(text)) {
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

describe('Tier 4 — Real-World @Sönerna Musician & Choir Workflow Scenarios', () => {
  it('Scenario 1: Choir concert prep — full @Sönerna per-subfolder import skips non-PDFs, collects nested _Dryckesvisor & depth-4 Julprojekt, handles root PDF, sorts naturally', async () => {
    const tree = await createSonernaVirtualTree();
    const tempDir = await buildSonernaTempDir(tree);

    try {
      // Verify real temp directory materialization mirrors @Sönerna disk layout
      const furuskogenStat = await stat(
        path.join(
          tempDir.rootPath,
          '2024-12 Julprojekt',
          'Scores',
          'I furuskogen - Peterson-Berger',
          'I furuskogen - Peterson-Berger.pdf',
        ),
      );
      expect(furuskogenStat.isFile()).toBe(true);
      const mscbackupStat = await stat(
        path.join(tempDir.rootPath, '2024-12 Julprojekt', 'Scores', '.mscbackup', '.hanjnal inspired.mscz~'),
      );
      expect(mscbackupStat.isFile()).toBe(true);

      const ipc = installTauriIpcMock({
        tree,
        selectedLibraryFolderPath: tree.rootPath,
        selectedPlaylistFolderPath: tree.rootPath,
      });

      const { container } = await renderAppReady({ pageCount: 2 });

      // Import @Sönerna folder into playlists per subfolder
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
          expect(ipc.getState().setlists.length).toBeGreaterThanOrEqual(7);
        },
        { timeout: 500 },
      );

      const state = ipc.getState();

      // Non-PDF files (.mp3, .mscz, .mscz~) and non-PDF-only .mscbackup folder must be ignored
      expect(
        state.scores.some(
          (s) =>
            s.filename.endsWith('.mp3') ||
            s.filename.endsWith('.mscz') ||
            s.filename.endsWith('.mscz~'),
        ),
      ).toBe(false);
      expect(state.setlists.some((sl) => sl.name === '.mscbackup')).toBe(false);

      // Nested _Dryckesvisor/Dryckesvisor/*.pdf collected under _Dryckesvisor
      const dryckesvisor = state.setlists.find((sl) => sl.name === '_Dryckesvisor');
      expect(dryckesvisor).toBeTruthy();
      expect(dryckesvisor!.items.length).toBe(3);

      // Depth-2, 3, and 4 PDFs collected under 2024-12 Julprojekt (5 PDFs total)
      const julprojekt = state.setlists.find((sl) => sl.name === '2024-12 Julprojekt');
      expect(julprojekt).toBeTruthy();
      expect(julprojekt!.items.length).toBe(5);

      // Root PDF Arrak eller död.pdf handled cleanly in root playlist
      const arrakScore = state.scores.find((s) => s.filename === 'Arrak eller död.pdf');
      expect(arrakScore).toBeTruthy();
      const rootPlaylist = state.setlists.find((sl) =>
        sl.items.some((item) => item.scoreId === arrakScore!.id),
      );
      expect(rootPlaylist).toBeTruthy();

      // Natural sorting in 2025-03 Sånger från Norden (No. 1, No. 2, No. 10)
      const norden = state.setlists.find((sl) => sl.name === '2025-03 Sånger från Norden');
      expect(norden).toBeTruthy();
      const scoreById = new Map(state.scores.map((s) => [s.id, s]));
      const nordenFiles = norden!.items.map((item) => scoreById.get(item.scoreId)?.filename ?? '');
      expect(nordenFiles).toEqual([
        '4 Songs of Love_ No. 1.pdf',
        '4 Songs of Love_ No. 2.pdf',
        '4 Songs of Love_ No. 10.pdf',
      ]);
    } finally {
      await tempDir.cleanup();
    }
  });

  it('Scenario 2: Concert rehearsal vertical reading — switch to Vertikal skroll, 2-finger double-tap Pen & triple-tap Highlighter (~30% opacity), annotate pages 1 & 2, persist across reopen', async () => {
    const pdfBytes = await createMultiPagePdf(3, { title: 'Jul, jul, strålande jul' });
    const filePath = `${SONERNA_ROOT_PATH}\\2024-12 Julprojekt\\Jul, jul, strålande jul.pdf`;
    const score: ScoreRecord = {
      id: 'scen-2-jul',
      filePath,
      sha256: sha256HexSync(pdfBytes),
      title: 'Jul, jul, strålande jul',
      filename: 'Jul, jul, strålande jul.pdf',
      pageCount: 3,
      lastPage: 1,
      lastOpenedAt: null,
      favorite: false,
      tags: ['Jul'],
      crop: null,
      savedBpm: null,
      savedTimeSignature: null,
      savedPitch: null,
    };

    const ipc = installTauriIpcMock({
      virtualFiles: { [filePath]: pdfBytes },
      initialFolders: [{ id: 'f-son', path: SONERNA_ROOT_PATH, addedAt: '2026-01-01T00:00:00Z' }],
      initialScores: [score],
      initialSettings: { ...DEFAULT_APP_SETTINGS },
    });

    const { container } = await renderAppReady({
      pageCount: 3,
      waitForText: 'Jul, jul, strålande jul',
    });

    // Switch reading mode to Vertikal skroll in Settings
    await openSettingsModal(container);
    fireEvent.click(screen.getByText('Vertikal skroll'));
    fireEvent.click(screen.getByLabelText('Stäng'));

    const stage = await openScoreByTitle(container, 'Jul, jul, strålande jul');
    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(3);
      },
      { timeout: 500 },
    );

    // 2-finger double-tap opens Pen -> adjust pen opacity to 75% -> draw on page 1
    runWithFakeTimers(() => {
      twoFingerDoubleTap(stage);
    });
    await waitFor(
      () => {
        expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
      },
      { timeout: 500 },
    );
    const penSlider = findOpacitySlider(container);
    expect(penSlider).not.toBeNull();
    setSliderPercent(penSlider!, 75);

    const p1Canvas = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    mockElementRect(p1Canvas, { left: 40, top: 40, width: 700, height: 980 });
    singleFingerDraw(p1Canvas, [{ x: 120, y: 180 }, { x: 280, y: 210 }]);

    // 2-finger triple-tap switches to Highlighter -> adjust opacity to 30% -> move to page 2 -> annotate
    runWithFakeTimers(() => {
      twoFingerTripleTap(p1Canvas);
    });
    await waitFor(
      () => {
        expect(screen.getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');
      },
      { timeout: 500 },
    );
    const hlSlider = findOpacitySlider(container);
    expect(hlSlider).not.toBeNull();
    setSliderPercent(hlSlider!, 30);

    // Exit annotation mode via 2-finger triple-tap, jump to page 2, re-enter Highlighter via 2-finger triple-tap
    runWithFakeTimers(() => {
      twoFingerTripleTap(p1Canvas);
    });
    await waitFor(
      () => {
        expect(container.querySelector('.notl-sare-ann-toolbar')).toBeNull();
      },
      { timeout: 500 },
    );

    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByLabelText('Sidväljare')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Sidväljare'), { target: { value: '2' } });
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

    const p2Canvas = container.querySelector(
      '[data-page-num="2"] .notl-sare-annotation-root--active',
    ) as HTMLElement | null;
    expect(p2Canvas).not.toBeNull();
    mockElementRect(p2Canvas!, { left: 40, top: 40, width: 700, height: 980 });
    singleFingerDraw(p2Canvas!, [{ x: 150, y: 300 }, { x: 350, y: 310 }]);

    // Exit annotation mode via 2-finger triple-tap, return to library, reopen score
    runWithFakeTimers(() => {
      twoFingerTripleTap(p2Canvas!);
    });
    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByLabelText('Tillbaka')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Tillbaka'));
    await waitFor(() => expect(container.querySelector('.library-header')).not.toBeNull());

    await openScoreByTitle(container, 'Jul, jul, strålande jul');
    await waitFor(() => {
      const settings = ipc.getState().settings as unknown as AppSettings;
      expect(settings.readingMode).toBe('vertical');
      expect(settings.annotationToolState.penOpacity).toBeCloseTo(0.75, 2);
      expect(settings.annotationToolState.highlighterOpacity).toBeCloseTo(0.3, 2);
      const p1 = ipc.getState().annotations.find((a) => a.scoreId === score.id && a.pageNum === 1);
      const p2 = ipc.getState().annotations.find((a) => a.scoreId === score.id && a.pageNum === 2);
      expect(p1?.items.length).toBe(1);
      expect(p1?.items[0].opacity).toBeCloseTo(0.75, 2);
      expect(p2?.items.length).toBe(1);
      expect(p2?.items[0].opacity).toBeCloseTo(0.3, 2);
    });
  });

  it('Scenario 3: Horizontal tablet/laptop reading — Horisontell skroll, mouse-wheel horizontal scroll, tap HUD toggle (no scroll button), disabled tap-zones/half-page, scrubber + bookmark jump, lastPage persists', async () => {
    const pdfBytes = await createMultiPagePdf(4, { title: 'In Paradisum' });
    const filePath = `${SONERNA_ROOT_PATH}\\2024-12 Julprojekt\\Scores\\In Paradisum Galina Grigorjeva v1.pdf`;
    const score: ScoreRecord = {
      id: 'scen-3-para',
      filePath,
      sha256: sha256HexSync(pdfBytes),
      title: 'In Paradisum',
      filename: 'In Paradisum Galina Grigorjeva v1.pdf',
      pageCount: 4,
      lastPage: 1,
      lastOpenedAt: null,
      favorite: false,
      tags: ['Sakral'],
      crop: null,
      savedBpm: null,
      savedTimeSignature: null,
      savedPitch: null,
    };

    const ipc = installTauriIpcMock({
      virtualFiles: { [filePath]: pdfBytes },
      initialScores: [score],
      initialBookmarks: [
        {
          id: 'bm-3',
          scoreId: score.id,
          pageNum: 3,
          label: 'Amen',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      initialSettings: { ...DEFAULT_APP_SETTINGS, halfPageModeDefault: true },
    });

    const { container } = await renderAppReady({
      pageCount: 4,
      waitForText: 'In Paradisum',
    });

    await openSettingsModal(container);
    fireEvent.click(screen.getByText('Horisontell skroll'));
    fireEvent.click(screen.getByLabelText('Stäng'));

    const stage = await openScoreByTitle(container, 'In Paradisum');
    const scrollContainer = setupScrollableStage(stage);

    await waitFor(
      () => {
        expect(container.querySelectorAll('.reader-page-surface').length).toBe(4);
      },
      { timeout: 500 },
    );

    // Wheel deltaY maps to horizontal scrollLeft (modest deltaY keeps page 1 dominant)
    dispatchWheel(scrollContainer, { deltaY: 80, ctrlKey: false });
    expect(scrollContainer.scrollLeft).toBeGreaterThan(0);

    // Right-edge tap must NOT turn page; must toggle HUD, and HUD must have NO scroll button
    singleFingerTap(stage, { x: 760, y: 500 });
    await waitFor(() => {
      expect(container.querySelector('.reader-hud-layer')).not.toBeNull();
    });
    expect(screen.getByText('Sida 1 av 4')).toBeTruthy();

    const hudButtons = Array.from(container.querySelectorAll('.reader-hud-layer button'));
    for (const btn of hudButtons) {
      const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`;
      expect(text).not.toMatch(/skroll|scroll|läsläge|reading mode/i);
    }

    // Half-page turn disabled in horizontal scroll mode
    const halfBtn = screen.queryByText('Halvsidesskift')?.closest('button');
    if (halfBtn) {
      expect(halfBtn.disabled).toBe(true);
    }
    expect(container.querySelector('.reader-half-split')).toBeNull();

    // Scrubber jump to page 2
    fireEvent.change(screen.getByLabelText('Sidväljare'), { target: { value: '2' } });
    await waitFor(() => expect(screen.getByText('Sida 2 av 4')).toBeTruthy());

    // Bookmark jump to page 3
    fireEvent.click(screen.getByLabelText('Bokmärken'));
    await waitFor(() => expect(screen.getByText('Amen')).toBeTruthy());
    fireEvent.click(screen.getByText('Amen'));
    await waitFor(() => expect(screen.getByText('Sida 3 av 4')).toBeTruthy());

    // Back to library & verify lastPage = 3 persisted and resumes on page 3
    fireEvent.click(screen.getByLabelText('Tillbaka'));
    await waitFor(() => expect(container.querySelector('.library-header')).not.toBeNull());
    expect(ipc.getState().scores[0].lastPage).toBe(3);

    const stage2 = await openScoreByTitle(container, 'In Paradisum');
    singleFingerTap(stage2, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Sida 3 av 4')).toBeTruthy());
  });

  it('Scenario 4: Repertoire reuse & duplicate SHA-256 safety — annotate 2025-12 Psalm 24 + BPM/pitch, import 2026-12 (identical bytes + renamed copy), preserve original annotations/BPM/pitch', async () => {
    const tree = await createSonernaVirtualTree();
    const psalm2025Path = `${tree.rootPath}\\2025-12 julkonsert\\Psalm 24 --- Wennerberg.pdf`;
    const psalm2025Bytes = tree.files.get('2025-12 julkonsert/Psalm 24 --- Wennerberg.pdf')!;
    const glad2024Path = `${tree.rootPath}\\2024-04 Valborgskonsert\\Glad såsom fågeln_Vårsång.pdf`;
    const glad2024Bytes = tree.files.get('2024-04 Valborgskonsert/Glad såsom fågeln_Vårsång.pdf')!;

    const existingPsalm2025: ScoreRecord = {
      id: 'existing-psalm-2025',
      filePath: psalm2025Path,
      sha256: sha256HexSync(psalm2025Bytes),
      title: 'Psalm 24 --- Wennerberg',
      filename: 'Psalm 24 --- Wennerberg.pdf',
      pageCount: 2,
      lastPage: 1,
      lastOpenedAt: '2025-12-10T18:00:00Z',
      favorite: true,
      tags: ['Jul'],
      crop: null,
      savedBpm: 84,
      savedTimeSignature: '4/4',
      savedPitch: { midiNotes: [48, 52, 55] },
    };

    const existingGlad2024: ScoreRecord = {
      id: 'existing-glad-2024',
      filePath: glad2024Path,
      sha256: sha256HexSync(glad2024Bytes),
      title: 'Glad såsom fågeln Vårsång',
      filename: 'Glad såsom fågeln_Vårsång.pdf',
      pageCount: 2,
      lastPage: 1,
      lastOpenedAt: null,
      favorite: false,
      tags: ['Vår'],
      crop: null,
      savedBpm: 112,
      savedTimeSignature: '3/4',
      savedPitch: { midiNotes: [50] },
    };

    const existingSetlist2025: FolderLinkedSetlist = {
      id: 'sl-2025-jul',
      name: '2025-12 julkonsert',
      createdAt: '2025-12-01T10:00:00Z',
      items: [{ scoreId: existingPsalm2025.id, position: 0 }],
      sourceFolderPath: `${tree.rootPath}\\2025-12 julkonsert`,
      folderSyncMode: 'single',
      lastSyncedAt: '2025-12-01T10:00:00Z',
    };

    const ipc = installTauriIpcMock({
      tree,
      initialScores: [existingPsalm2025, existingGlad2024],
      initialSetlists: [existingSetlist2025],
      initialAnnotations: [
        {
          scoreId: existingPsalm2025.id,
          pageNum: 1,
          layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
          updatedAt: '2025-12-10T18:05:00Z',
          items: [
            {
              kind: 'text',
              id: 'psalm-note-1',
              layerId: 'default',
              position: { x: 0.2, y: 0.3 },
              text: 'Forte i basarna',
              fontSize: 0.025,
              color: '#d64545',
              opacity: 0.9,
            },
          ],
        },
        {
          scoreId: existingGlad2024.id,
          pageNum: 1,
          layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
          updatedAt: '2024-04-20T18:05:00Z',
          items: [
            {
              kind: 'stamp',
              id: 'glad-stamp-1',
              layerId: 'default',
              stampType: 'breath',
              position: { x: 0.4, y: 0.2 },
              scale: 1,
              color: '#141416',
            },
          ],
        },
      ],
      selectedPlaylistFolderPath: `${tree.rootPath}\\2026-12 julkonsert`,
    });

    const { container } = await renderAppReady({ pageCount: 2 });

    // Import 2026-12 julkonsert (duplicate SHA-256 Psalm 24)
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
        expect(ipc.getState().setlists.some((s) => s.name === '2026-12 julkonsert')).toBe(true);
      },
      { timeout: 500 },
    );

    // Also import 2025-04 Valborgskonsert (renamed identical SHA-256)
    ipc.setSelectedPlaylistFolder(`${tree.rootPath}\\2025-04 Valborgskonsert`);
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
        expect(ipc.getState().setlists.some((s) => s.name === '2025-04 Valborgskonsert')).toBe(true);
      },
      { timeout: 500 },
    );

    // Original scores retain exact annotations, BPM, and pitch
    const state = ipc.getState();
    const preservedPsalm = state.scores.find((s) => s.id === existingPsalm2025.id)!;
    expect(preservedPsalm.savedBpm).toBe(84);
    expect(preservedPsalm.savedPitch?.midiNotes).toEqual([48, 52, 55]);
    const preservedPsalmAnn = state.annotations.find((a) => a.scoreId === existingPsalm2025.id);
    expect(preservedPsalmAnn?.items[0]).toMatchObject({ id: 'psalm-note-1' });

    const preservedGlad = state.scores.find((s) => s.id === existingGlad2024.id)!;
    expect(preservedGlad.savedBpm).toBe(112);
    expect(state.annotations.find((a) => a.scoreId === existingGlad2024.id)?.items.length).toBe(1);

    // Both 2025-12 and 2026-12 playlists are intact and openable
    const sl2025 = state.setlists.find((s) => s.name === '2025-12 julkonsert')!;
    const sl2026 = state.setlists.find((s) => s.name === '2026-12 julkonsert')!;
    expect(sl2025.items.length).toBe(1);
    expect(sl2026.items.length).toBe(3);

    fireEvent.click(screen.getByText('2026-12 julkonsert'));
    fireEvent.click(screen.getByText('Öppna spellista'));
    await waitFor(() => {
      expect(container.querySelector('.reader-stage')).not.toBeNull();
    });
  });

  it('Scenario 5: Full backup & disaster recovery + PDF export — custom settings, per-tool opacities, mixed legacy + explicit annotations, folder-linked setlist -> export -> reset -> restore -> pdfExport', async () => {
    const pdfBytes = await createMultiPagePdf(2, { title: 'Disaster Recovery Score' });
    const folderPath = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const filePath = `${folderPath}\\Ding Dong! Merrily on High.pdf`;
    const score: ScoreRecord = {
      id: 'scen-5-score',
      filePath,
      sha256: sha256HexSync(pdfBytes),
      title: 'Ding Dong! Merrily on High',
      filename: 'Ding Dong! Merrily on High.pdf',
      pageCount: 2,
      lastPage: 1,
      lastOpenedAt: '2026-11-28T12:00:00Z',
      favorite: true,
      tags: ['Jul'],
      crop: null,
      savedBpm: 120,
      savedTimeSignature: '4/4',
      savedPitch: { midiNotes: [55] },
    };

    const customSettings: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'horizontal',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        ...DEFAULT_APP_SETTINGS.annotationToolState,
        tool: 'pen',
        highlighterOpacity: 0.3,
        penOpacity: 0.8,
        shapeOpacity: 0.55,
        stampOpacity: 0.65,
        textOpacity: 0.85,
      },
    };

    const mixedAnnotations: PageAnnotations = {
      scoreId: score.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      updatedAt: '2026-11-28T12:10:00Z',
      items: [
        // Legacy stroke without opacity
        {
          kind: 'stroke',
          id: 's5-leg-hl',
          layerId: 'default',
          tool: 'highlighter',
          points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.2 }],
          color: '#f7c948',
          width: 0.02,
        },
        // Explicit-opacity items
        {
          kind: 'stroke',
          id: 's5-pen',
          layerId: 'default',
          tool: 'pen',
          points: [{ x: 0.1, y: 0.3 }, { x: 0.5, y: 0.3 }],
          color: '#d64545',
          width: 0.004,
          opacity: 0.8,
        },
        {
          kind: 'shape',
          id: 's5-shape',
          layerId: 'default',
          shapeType: 'oval',
          start: { x: 0.2, y: 0.4 },
          end: { x: 0.45, y: 0.5 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.55,
        },
        {
          kind: 'stamp',
          id: 's5-stamp',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.6, y: 0.45 },
          scale: 1,
          color: '#d64545',
          opacity: 0.65,
        },
        {
          kind: 'text',
          id: 's5-text',
          layerId: 'default',
          position: { x: 0.2, y: 0.65 },
          text: 'Gloria!',
          fontSize: 0.024,
          color: '#141416',
          opacity: 0.85,
        },
      ],
    };

    const linkedSetlist: FolderLinkedSetlist = {
      id: 'sl-s5',
      name: '2026-12 julkonsert',
      createdAt: '2026-11-28T12:00:00Z',
      items: [{ scoreId: score.id, position: 0 }],
      sourceFolderPath: folderPath,
      folderSyncMode: 'single',
      lastSyncedAt: '2026-11-28T12:00:00Z',
    };

    const ipc1 = installTauriIpcMock({
      virtualFiles: { [filePath]: pdfBytes },
      initialScores: [score],
      initialSetlists: [linkedSetlist],
      initialAnnotations: [mixedAnnotations],
      initialSettings: customSettings as unknown as Record<string, unknown>,
    });

    const app1 = await renderAppReady({ pageCount: 2, waitForText: 'Ding Dong! Merrily on High' });
    await openSettingsModal(app1.container);
    fireEvent.click(screen.getByText('Säkerhetskopiera anteckningar'));
    await waitFor(() => expect(ipc1.getState().exportedBackups.length).toBe(1));
    const backupJson = ipc1.getState().exportedBackups[0].jsonContent;

    // Reset store completely (clean default session with only disk PDF registered)
    app1.unmount();
    const ipc2 = installTauriIpcMock({
      virtualFiles: { [filePath]: pdfBytes },
      initialScores: [{ ...score, id: 'reimported-s5', savedBpm: null, savedPitch: null, favorite: false }],
      initialSettings: { ...DEFAULT_APP_SETTINGS },
      selectedBackupJson: backupJson,
    });

    const app2 = await renderAppReady({ pageCount: 2, waitForText: 'Ding Dong! Merrily on High' });
    await openSettingsModal(app2.container);
    fireEvent.click(screen.getByText('Återställ anteckningar'));

    await waitFor(() => {
      const state2 = ipc2.getState();
      const restoredSettings = state2.settings as unknown as AppSettings;
      expect(restoredSettings.readingMode).toBe('horizontal');
      expect(restoredSettings.twoFingerGesturesEnabled).toBe(false);
      expect(restoredSettings.annotationToolbarDock).toBe('bottom');
      expect(restoredSettings.annotationToolState.highlighterOpacity).toBeCloseTo(0.3, 2);
      expect(restoredSettings.annotationToolState.penOpacity).toBeCloseTo(0.8, 2);
      expect(restoredSettings.annotationToolState.shapeOpacity).toBeCloseTo(0.55, 2);
      expect(restoredSettings.annotationToolState.stampOpacity).toBeCloseTo(0.65, 2);
      expect(restoredSettings.annotationToolState.textOpacity).toBeCloseTo(0.85, 2);

      const restoredAnns = state2.annotations.find((a) => a.scoreId === 'reimported-s5');
      expect(restoredAnns?.items.length).toBe(5);
      const restoredSl = state2.setlists.find((s) => s.name === '2026-12 julkonsert');
      expect(restoredSl?.sourceFolderPath).toBe(folderPath);
    });

    // Export annotated PDF from restored annotations and inspect real pdf-lib output
    const restoredAnns = ipc2.getState().annotations.filter((a) => a.scoreId === 'reimported-s5');
    const exportedBytes = await exportAnnotatedPdf(pdfBytes, restoredAnns);
    const loaded = await verifyExportedPdfValidWithOpacity(exportedBytes);
    expect(loaded.getPageCount()).toBe(2);
  });

  it('Scenario 6: Live library 120+ scores, NFD/Swedish search & "Synka mapp" — unclipped .resume-hero & .library-controls, folder search, custom order preserved on sync', async () => {
    const tree = await createSonernaVirtualTree();
    const tempDir = await buildSonernaTempDir(tree);

    try {
      const scores: ScoreRecord[] = [];
      const virtualFiles: Record<string, Uint8Array> = {};
      for (const [relPosix, bytes] of tree.files.entries()) {
        if (!relPosix.toLowerCase().endsWith('.pdf')) continue;
        const fullPath = `${tree.rootPath}\\${relPosix.replace(/\//g, '\\')}`;
        virtualFiles[fullPath] = bytes;
        const filename = relPosix.split('/').pop()!;
        scores.push({
          id: `son-${scores.length + 1}`,
          filePath: fullPath,
          sha256: sha256HexSync(bytes),
          title: filename.replace(/\.pdf$/i, '').replace(/_/g, ' '),
          filename,
          pageCount: 2,
          lastPage: 2,
          lastOpenedAt: scores.length === 0 ? '2026-11-30T19:00:00Z' : null,
          favorite: false,
          tags: [],
          crop: null,
          savedBpm: null,
          savedTimeSignature: null,
          savedPitch: null,
        });
      }

      const fillerPdf = await createSamplePdfBytes(2, { title: 'Körrepertoar' });
      const fillerSha = sha256HexSync(fillerPdf);
      for (let i = 1; i <= 110; i += 1) {
        const filePath = `${tree.rootPath}\\Arkiv\\Repertoar_${i}.pdf`;
        virtualFiles[filePath] = fillerPdf;
        scores.push({
          id: `arkiv-${i}`,
          filePath,
          sha256: fillerSha,
          title: `Repertoar ${i}`,
          filename: `Repertoar_${i}.pdf`,
          pageCount: 2,
          lastPage: 1,
          lastOpenedAt: null,
          favorite: false,
          tags: [],
          crop: null,
          savedBpm: null,
          savedTimeSignature: null,
          savedPitch: null,
        });
      }
      expect(scores.length).toBeGreaterThanOrEqual(120);

      // Verify CSS anti-clipping properties in library.css
      const { libraryCss } = readAppStylesheets();
      const resumeCss = extractCssRuleBodies(libraryCss, '.resume-hero').join(' ');
      const controlsCss = extractCssRuleBodies(libraryCss, '.library-controls').join(' ');
      expect(resumeCss).toMatch(/flex-shrink\s*:\s*0/);
      expect(controlsCss).toMatch(/flex-shrink\s*:\s*0/);

      const dryckDir = `${tree.rootPath}\\__Dryckesvisor_SyncTest`;
      const d1 = await createSamplePdfBytes(1, { title: 'Dryckesvisa 1' });
      const d2 = await createSamplePdfBytes(1, { title: 'Dryckesvisa 2' });
      virtualFiles[`${dryckDir}\\Dryckesvisa_1.pdf`] = d1;
      virtualFiles[`${dryckDir}\\Dryckesvisa_2.pdf`] = d2;

      const s1: ScoreRecord = {
        id: 'sync-d1',
        filePath: `${dryckDir}\\Dryckesvisa_1.pdf`,
        sha256: sha256HexSync(d1),
        title: 'Dryckesvisa 1',
        filename: 'Dryckesvisa_1.pdf',
        pageCount: 1,
        lastPage: 1,
        lastOpenedAt: null,
        favorite: false,
        tags: [],
        crop: null,
        savedBpm: null,
        savedTimeSignature: null,
        savedPitch: null,
      };
      const s2: ScoreRecord = {
        id: 'sync-d2',
        filePath: `${dryckDir}\\Dryckesvisa_2.pdf`,
        sha256: sha256HexSync(d2),
        title: 'Dryckesvisa 2',
        filename: 'Dryckesvisa_2.pdf',
        pageCount: 1,
        lastPage: 1,
        lastOpenedAt: null,
        favorite: false,
        tags: [],
        crop: null,
        savedBpm: null,
        savedTimeSignature: null,
        savedPitch: null,
      };
      scores.push(s1, s2);

      const linkedSetlist: FolderLinkedSetlist = {
        id: 'sl-dryck',
        name: 'Dryckesvisor Sync',
        createdAt: '2026-11-01T10:00:00Z',
        items: [
          { scoreId: s1.id, position: 0 },
          { scoreId: s2.id, position: 1 },
        ],
        sourceFolderPath: dryckDir,
        folderSyncMode: 'single',
        lastSyncedAt: '2026-11-01T10:00:00Z',
      };

      const ipc = installTauriIpcMock({
        virtualFiles,
        initialFolders: [{ id: 'f-son', path: tree.rootPath, addedAt: '2026-01-01T00:00:00Z' }],
        initialScores: scores,
        initialSetlists: [linkedSetlist],
      });

      const { container } = await renderAppReady({ pageCount: 2 });

      expect(container.querySelector('.resume-hero')).not.toBeNull();
      expect(container.querySelector('.library-controls')).not.toBeNull();
      expect(container.querySelectorAll('.score-card').length).toBeGreaterThanOrEqual(120);

      // Search by relative folder name "höstprojekt" -> finds NFD Brahms & Vårsånger
      const searchInput = screen.getByPlaceholderText(/Sök/i);
      fireEvent.change(searchInput, { target: { value: 'höstprojekt' } });
      await waitFor(
        () => {
          expect(container.querySelectorAll('.score-card').length).toBe(2);
        },
        { timeout: 500 },
      );

      // Search by NFC "översättning" -> matches NFD filename Brahms o\u0308versa\u0308ttning.pdf
      fireEvent.change(searchInput, { target: { value: 'översättning' } });
      await waitFor(
        () => {
          const cards = container.querySelectorAll('.score-card');
          expect(cards.length).toBe(1);
          expect(cards[0].textContent ?? '').toMatch(/Brahms/i);
        },
        { timeout: 500 },
      );

      // Switch to Spellistor, manually reorder Dryckesvisor Sync (2 before 1), add new PDF, click "Synka mapp"
      fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
      const moveDownBtns = screen.getAllByLabelText('Flytta ner');
      await act(async () => {
        fireEvent.click(moveDownBtns[0]);
      });

      const d3 = await createSamplePdfBytes(1, { title: 'Dryckesvisa 3 Ny' });
      ipc.addFile(`${dryckDir}\\Dryckesvisa_3_Ny.pdf`, d3);

      const syncBtn = await waitFor(() => screen.getByText(/Synka mapp/i), { timeout: 500 });
      fireEvent.click(syncBtn);

      await waitFor(
        () => {
          const titles = Array.from(container.querySelectorAll('.setlist-item-title')).map(
            (el) => el.textContent ?? '',
          );
          expect(titles).toEqual(['Dryckesvisa 2', 'Dryckesvisa 1', 'Dryckesvisa 3 Ny']);
        },
        { timeout: 500 },
      );
    } finally {
      await tempDir.cleanup();
    }
  });

  it('Scenario 7: Direct single-folder playlist (2026-12 julkonsert) + semi-transparent annotations + PDF export', async () => {
    const tree = await createSonernaVirtualTree();
    const jul2026Dir = `${tree.rootPath}\\2026-12 julkonsert`;

    const ipc = installTauriIpcMock({
      tree,
      selectedPlaylistFolderPath: jul2026Dir,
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

    // Creates 1 playlist directly without multi-subfolder prompt
    await waitFor(
      () => {
        expect(screen.queryByText(/En spellista per undermapp/i)).toBeNull();
        const sl = ipc.getState().setlists.find((s) => s.name === '2026-12 julkonsert');
        expect(sl).toBeTruthy();
        expect(sl!.items.length).toBe(3);
      },
      { timeout: 500 },
    );

    // Open Ding Dong! Merrily on High.pdf from playlist
    fireEvent.click(screen.getByText(/Ding Dong! Merrily on High/i));
    const stage = await waitFor(() => {
      const s = container.querySelector('.reader-stage') as HTMLElement | null;
      expect(s).not.toBeNull();
      return s!;
    });
    setupScrollableStage(stage);

    singleFingerTap(stage, { x: 400, y: 500 });
    await waitFor(() => expect(screen.getByText('Anteckna')).toBeTruthy());
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(container.querySelector('.notl-sare-ann-toolbar')).not.toBeNull());

    const annRoot = container.querySelector('.notl-sare-annotation-root--active') as HTMLElement;
    mockElementRect(annRoot, { left: 40, top: 40, width: 700, height: 980 });

    // Pen at 60% opacity
    fireEvent.click(screen.getByLabelText('Penna'));
    const penSlider = findOpacitySlider(container);
    expect(penSlider).not.toBeNull();
    setSliderPercent(penSlider!, 60);
    singleFingerDraw(annRoot, [{ x: 100, y: 150 }, { x: 260, y: 160 }]);

    // Shape at 45% opacity
    fireEvent.click(screen.getByLabelText('Former'));
    const shapeSlider = findOpacitySlider(container);
    expect(shapeSlider).not.toBeNull();
    setSliderPercent(shapeSlider!, 45);
    singleFingerDraw(annRoot, [{ x: 140, y: 260 }, { x: 320, y: 340 }]);

    // Stamp at 50% opacity
    fireEvent.click(screen.getByLabelText('Stämplar'));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Stäng'));
    const stampSlider = findOpacitySlider(container);
    expect(stampSlider).not.toBeNull();
    setSliderPercent(stampSlider!, 50);
    singleFingerTap(annRoot, { x: 420, y: 400 });

    // Text at 75% opacity
    fireEvent.click(screen.getByLabelText('Text'));
    const textSlider = findOpacitySlider(container);
    expect(textSlider).not.toBeNull();
    setSliderPercent(textSlider!, 75);
    singleFingerTap(annRoot, { x: 200, y: 500 });
    await waitFor(() => expect(container.querySelector('.notl-sare-text-popover-input')).not.toBeNull());
    fireEvent.change(container.querySelector('.notl-sare-text-popover-input')!, {
      target: { value: 'Julkänsla' },
    });
    fireEvent.click(screen.getByText('Spara'));

    // Export annotated PDF via toolbar button
    fireEvent.click(screen.getByLabelText('Exportera PDF'));
    await waitFor(() => {
      expect(ipc.getState().exportedPdfs.length).toBe(1);
    });

    const exportedBytes = ipc.getState().exportedPdfs[0].bytes;
    const loaded = await verifyExportedPdfValidWithOpacity(exportedBytes);
    expect(loaded.getPageCount()).toBe(2);
  });
});
