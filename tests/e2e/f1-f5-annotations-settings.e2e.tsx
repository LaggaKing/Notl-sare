import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App';
import {
  AnnotationCanvas,
  AnnotationToolbar,
  createDefaultAnnotationToolState,
  useAnnotationSession,
} from '../../src/components/annotations';
import {
  EncryptedPdfError,
  MAX_PDF_BYTES,
  exportAnnotatedPdf,
} from '../../src/services/pdfExport';
import {
  exportBackupJson,
  getPageAnnotations,
  getScoreAnnotations,
  getSettings,
  importBackupJson,
  savePageAnnotations,
  saveSettings,
} from '../../src/services/tauriApi';
import {
  DEFAULT_ANNOTATION_TOOL_STATE,
  DEFAULT_APP_SETTINGS,
  type AnnotationToolState,
  type AppSettings,
  type PageAnnotations,
  type ShapeType,
  type StampType,
} from '../../src/types';
import {
  mockElementRect,
  registerBrowserScore,
  renderAppReady,
} from './helpers/appHarness';
import { singleFingerDraw } from './helpers/gestureDriver';
import {
  createCroppedPdf,
  createRotatedPdf,
  createSamplePdfBytes,
  sha256Hex,
} from './helpers/pdfFixtures';
import { installTauriIpcMock } from './helpers/sonernaTree';

// ---------------------------------------------------------------------------
// Shared Opaque-Box Test Helpers
// ---------------------------------------------------------------------------

function makePageAnnotations(
  scoreId = 'score-e2e',
  pageNum = 1,
  items: PageAnnotations['items'] = [],
): PageAnnotations {
  return {
    scoreId,
    pageNum,
    layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
    items,
    updatedAt: '2026-11-22T12:00:00.000Z',
  };
}

function makeLegacyBackupV1(overrides: {
  settings?: Record<string, unknown>;
  scores?: Array<Record<string, unknown>>;
  setlists?: Array<Record<string, unknown>>;
} = {}): string {
  return JSON.stringify({
    version: 1,
    exportedAt: '2026-11-22T12:00:00.000Z',
    settings: overrides.settings ?? {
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
    },
    scores: overrides.scores ?? [],
    setlists: overrides.setlists ?? [],
  });
}

async function openFirstScoreIntoAnnotationMode(container: HTMLElement): Promise<void> {
  const card = container.querySelector('.score-card-open') as HTMLElement | null;
  expect(card).not.toBeNull();
  await act(async () => {
    fireEvent.click(card!);
  });

  await waitFor(() => {
    expect(container.querySelector('.reader-stage')).not.toBeNull();
  });

  act(() => {
    fireEvent.keyDown(window, { key: 'Escape' });
  });

  await waitFor(() => {
    expect(screen.getByText(/^(Anteckna|Annotate)$/i)).toBeTruthy();
  });

  fireEvent.click(screen.getByText(/^(Anteckna|Annotate)$/i));

  await waitFor(() => {
    expect(container.querySelector('.notl-sare-ann-toolbar')).not.toBeNull();
  });
}

function findOpacityRangeInput(root: ParentNode): HTMLInputElement | null {
  const inputs = Array.from(
    root.querySelectorAll('input[type="range"]'),
  ) as HTMLInputElement[];
  if (inputs.length === 0) return null;
  const labeled = inputs.find((el) => {
    const tooltip = el.getAttribute('data-tooltip') ?? el.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? el.getAttribute('title') ?? '';
    const label = `${el.getAttribute('aria-label') ?? ''} ${tooltip} ${el.className}`;
    return /opacit|transparen/i.test(label);
  });
  return labeled ?? inputs[0] ?? null;
}

function readNormalizedSliderOpacity(slider: HTMLInputElement): number {
  const val = Number(slider.value);
  const max = Number(slider.max || 100);
  if (max > 1.5) {
    return val / 100;
  }
  return val;
}

function setNormalizedSliderOpacity(slider: HTMLInputElement, normalized: number): void {
  const max = Number(slider.max || 100);
  const targetValue = max > 1.5 ? String(Math.round(normalized * 100)) : String(normalized);
  fireEvent.change(slider, { target: { value: targetValue } });
}

function readElementOpacity(el: Element | null): number | null {
  if (!el) return null;
  const candidates = [
    el.getAttribute('opacity'),
    el.getAttribute('stroke-opacity'),
    el.getAttribute('fill-opacity'),
    (el as SVGElement).style?.opacity,
    (el as SVGElement).style?.strokeOpacity,
    (el as SVGElement).style?.fillOpacity,
  ];
  for (const raw of candidates) {
    if (raw !== null && raw !== undefined && raw !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

async function extractPdfExtGStateOpacities(pdfBytes: Uint8Array): Promise<number[]> {
  const reloaded = await PDFDocument.load(pdfBytes);
  const values: number[] = [];
  for (const page of reloaded.getPages()) {
    const extGState = page.node
      .Resources()
      ?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
    if (!extGState) continue;
    for (const [, ref] of extGState.entries()) {
      const dict = reloaded.context.lookupMaybe(ref, PDFDict);
      if (!dict) continue;
      for (const keyName of ['CA', 'ca']) {
        const val = dict.get(PDFName.of(keyName));
        if (val instanceof PDFNumber) {
          values.push(val.asNumber());
        } else if (
          val &&
          typeof (val as { asNumber?: () => number }).asNumber === 'function'
        ) {
          values.push((val as { asNumber: () => number }).asNumber());
        }
      }
    }
  }
  return values;
}

// ===========================================================================
// F1: Persistent Annotation State & Settings Schema
// ===========================================================================

describe('Tier 1 — F1: Persistent Annotation State & Settings Schema', () => {
  it('DEFAULT_APP_SETTINGS and getSettings/saveSettings include readingMode, twoFingerGesturesEnabled, annotationToolbarDock, and full annotationToolState', async () => {
    expect(DEFAULT_APP_SETTINGS.readingMode).toBe('page');
    expect(DEFAULT_APP_SETTINGS.twoFingerGesturesEnabled).toBe(true);
    expect(DEFAULT_APP_SETTINGS.annotationToolbarDock).toBe('top');
    expect(DEFAULT_APP_SETTINGS.annotationToolState).toEqual(
      expect.objectContaining({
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
      }),
    );

    const initial = await getSettings();
    expect(initial).toEqual(DEFAULT_APP_SETTINGS);

    const custom: AppSettings = {
      ...initial,
      readingMode: 'vertical',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        tool: 'pen',
        highlighterColor: '#38bdf8',
        highlighterSize: 'l',
        highlighterOpacity: 0.35,
        penColor: '#2563eb',
        penSize: 's',
        penOpacity: 0.82,
        shapeType: 'circle',
        shapeColor: '#16a34a',
        shapeSize: 'l',
        shapeOpacity: 0.65,
        stampType: 'fermata',
        stampColor: '#c98617',
        stampSize: 's',
        stampOpacity: 0.9,
        textColor: '#d64545',
        textSize: 'l',
        textOpacity: 0.55,
      },
    };

    const saved = await saveSettings(custom);
    expect(saved).toEqual(custom);
    const reloaded = await getSettings();
    expect(reloaded).toEqual(custom);
  });

  it('persists customized settings and annotationToolState across <App /> unmount and remount', async () => {
    const customSettings: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'horizontal',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        ...DEFAULT_ANNOTATION_TOOL_STATE,
        tool: 'shape',
        shapeType: 'oval',
        penOpacity: 0.64,
        highlighterOpacity: 0.3,
      },
    };
    await saveSettings(customSettings);

    const firstMount = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));
    expect(
      screen.getByRole('button', { name: 'Horisontell skroll' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByRole('switch', { name: /2-fingersgester/i }).getAttribute('aria-checked'),
    ).toBe('false');
    firstMount.unmount();

    const secondMount = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));
    expect(
      screen.getByRole('button', { name: 'Horisontell skroll' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByRole('switch', { name: /2-fingersgester/i }).getAttribute('aria-checked'),
    ).toBe('false');

    const persisted = await getSettings();
    expect(persisted.annotationToolbarDock).toBe('bottom');
    expect(persisted.annotationToolState.tool).toBe('shape');
    expect(persisted.annotationToolState.shapeType).toBe('oval');
    expect(persisted.annotationToolState.penOpacity).toBe(0.64);
    expect(persisted.annotationToolState.highlighterOpacity).toBe(0.3);
    secondMount.unmount();
  });

  it('backup v1 exportBackupJson and importBackupJson round-trip restores full annotationToolState and annotationToolbarDock', async () => {
    const custom: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'vertical',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        tool: 'stamp',
        highlighterColor: '#4ade80',
        highlighterSize: 's',
        highlighterOpacity: 0.25,
        penColor: '#141416',
        penSize: 'l',
        penOpacity: 0.72,
        shapeType: 'bracket',
        shapeColor: '#2563eb',
        shapeSize: 's',
        shapeOpacity: 0.6,
        stampType: 'watch_conductor',
        stampColor: '#2563eb',
        stampSize: 'l',
        stampOpacity: 0.88,
        textColor: '#16a34a',
        textSize: 's',
        textOpacity: 0.44,
      },
    };

    await saveSettings(custom);
    const exportedJson = await exportBackupJson();

    await window.__NOTL_SARE_TEST_API__!.resetBrowserStore();
    expect(await getSettings()).toEqual(DEFAULT_APP_SETTINGS);

    await importBackupJson(exportedJson);
    const restored = await getSettings();
    expect(restored).toEqual(custom);
  });

  it('Tauri IPC save_settings and get_settings payload preserves all new fields', async () => {
    const ipc = installTauriIpcMock();
    const custom: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'horizontal',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        ...DEFAULT_ANNOTATION_TOOL_STATE,
        tool: 'text',
        textColor: '#2563eb',
        textSize: 'l',
        textOpacity: 0.55,
      },
    };

    await saveSettings(custom);
    const saveCalls = ipc.getCalls('save_settings');
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0].args).toEqual({ settings: custom });

    const fetched = await getSettings();
    expect(fetched.readingMode).toBe('horizontal');
    expect(fetched.twoFingerGesturesEnabled).toBe(false);
    expect(fetched.annotationToolbarDock).toBe('bottom');
    expect(fetched.annotationToolState).toEqual(custom.annotationToolState);
  });

  it('AnnotationToolbar dock toggle (top <-> bottom) persists across closing/re-opening annotation mode and <App /> remount', async () => {
    await registerBrowserScore({
      filename: 'dock-persist.pdf',
      title: 'Dock Persist Piece',
      pageCount: 2,
    });

    const first = await renderAppReady({ pageCount: 2, waitForText: 'Dock Persist Piece' });
    await openFirstScoreIntoAnnotationMode(first.container);

    const initialToolbar = first.container.querySelector('.notl-sare-ann-toolbar')!;
    expect(initialToolbar.className).toContain('notl-sare-ann-toolbar--top');

    fireEvent.click(screen.getByLabelText('Fäst nere'));

    await waitFor(() => {
      const tb = first.container.querySelector('.notl-sare-ann-toolbar')!;
      expect(tb.className).toContain('notl-sare-ann-toolbar--bottom');
    });

    // Exit annotation mode and re-enter
    fireEvent.click(screen.getByText('Klar'));
    await waitFor(() => {
      expect(first.container.querySelector('.notl-sare-ann-toolbar')).toBeNull();
    });

    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => {
      const tb = first.container.querySelector('.notl-sare-ann-toolbar')!;
      expect(tb.className).toContain('notl-sare-ann-toolbar--bottom');
    });

    first.unmount();

    // Remount <App /> and verify persisted dock
    const second = await renderAppReady({ pageCount: 2, waitForText: 'Dock Persist Piece' });
    await openFirstScoreIntoAnnotationMode(second.container);

    const remountedToolbar = second.container.querySelector('.notl-sare-ann-toolbar')!;
    expect(remountedToolbar.className).toContain('notl-sare-ann-toolbar--bottom');
    expect((await getSettings()).annotationToolbarDock).toBe('bottom');
    second.unmount();
  });
});

describe('Tier 2 — F1: Settings Schema Boundary & Validation', () => {
  it('legacy backup v1 missing readingMode, twoFingerGesturesEnabled, annotationToolbarDock, and annotationToolState falls back cleanly to defaults', async () => {
    const legacyJson = makeLegacyBackupV1({
      settings: {
        language: 'en',
        noteNaming: 'en',
        theme: 'light',
        paperTint: 'warm',
        referencePitchHz: 442,
        swipeEnabled: false,
        tapZonesEnabled: false,
        halfPageModeDefault: true,
        autoCropDefault: false,
        defaultVoiceProfile: 'bass',
        wakeLockEnabled: false,
      },
    });

    await importBackupJson(legacyJson);
    const restored = await getSettings();
    expect(restored.language).toBe('en');
    expect(restored.referencePitchHz).toBe(442);
    expect(restored.readingMode).toBe('page');
    expect(restored.twoFingerGesturesEnabled).toBe(true);
    expect(restored.annotationToolbarDock).toBe('top');
    expect(restored.annotationToolState).toEqual(DEFAULT_ANNOTATION_TOOL_STATE);
  });

  it('rejects invalid readingMode, annotationToolbarDock, and non-finite opacity in backup without corrupting existing store', async () => {
    const baseline: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'vertical',
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        ...DEFAULT_ANNOTATION_TOOL_STATE,
        penOpacity: 0.77,
      },
    };
    await saveSettings(baseline);

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: { readingMode: 'diagonal' },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: { annotationToolbarDock: 'left' },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: {
            annotationToolState: { highlighterOpacity: 'not-a-number' },
          },
        }),
      ),
    ).rejects.toThrow();

    // Existing store must remain completely intact after rejected backups
    expect(await getSettings()).toEqual(baseline);

    // Numeric out-of-range tool opacities (-0.2, 1.5) are safely normalized to [0.1, 1.0]
    const normalizedSaved = await saveSettings({
      ...baseline,
      annotationToolState: {
        ...baseline.annotationToolState,
        highlighterOpacity: -0.2,
        penOpacity: 1.5,
        shapeOpacity: Number.NaN,
      },
    });
    expect(normalizedSaved.annotationToolState.highlighterOpacity).toBe(0.1);
    expect(normalizedSaved.annotationToolState.penOpacity).toBe(1);
    expect(normalizedSaved.annotationToolState.shapeOpacity).toBe(
      DEFAULT_ANNOTATION_TOOL_STATE.shapeOpacity,
    );
  });

  it('rejects invalid hex/CSS colors in backup import and normalizes invalid colors in saveSettings', async () => {
    const baseline: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      annotationToolState: {
        ...DEFAULT_ANNOTATION_TOOL_STATE,
        penColor: '#2563eb',
      },
    };
    await saveSettings(baseline);

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: {
            annotationToolState: { penColor: 'javascript:alert(1)' },
          },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: {
            annotationToolState: { highlighterColor: '#12' },
          },
        }),
      ),
    ).rejects.toThrow();

    expect((await getSettings()).annotationToolState.penColor).toBe('#2563eb');

    const normalized = await saveSettings({
      ...baseline,
      annotationToolState: {
        ...baseline.annotationToolState,
        penColor: 'url(#evil)',
        textColor: '#zzz',
      },
    });
    expect(normalized.annotationToolState.penColor).toBe(
      DEFAULT_ANNOTATION_TOOL_STATE.penColor,
    );
    expect(normalized.annotationToolState.textColor).toBe(
      DEFAULT_ANNOTATION_TOOL_STATE.textColor,
    );
  });

  it('rejects prototype pollution keys (__proto__, constructor, prototype) in backup JSON without mutating state', async () => {
    const baseline: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'vertical',
    };
    await saveSettings(baseline);

    const maliciousJson = `{
      "version": 1,
      "exportedAt": "2026-11-22T12:00:00.000Z",
      "settings": {
        "readingMode": "horizontal",
        "__proto__": { "polluted": true }
      },
      "scores": [],
      "setlists": []
    }`;

    await expect(importBackupJson(maliciousJson)).rejects.toThrow(/Forbidden key/i);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(await getSettings()).toEqual(baseline);
  });

  it('validates ShapeType and StampType unions across valid values and rejects unknown variants in backup', async () => {
    const validShapes: ShapeType[] = ['line', 'bracket', 'circle', 'oval', 'slur'];
    const validStamps: StampType[] = ['breath', 'fermata', 'watch_conductor', 'coda'];

    for (const shapeType of validShapes) {
      const saved = await saveSettings({
        ...DEFAULT_APP_SETTINGS,
        annotationToolState: {
          ...DEFAULT_ANNOTATION_TOOL_STATE,
          shapeType,
        },
      });
      expect(saved.annotationToolState.shapeType).toBe(shapeType);
    }

    for (const stampType of validStamps) {
      const saved = await saveSettings({
        ...DEFAULT_APP_SETTINGS,
        annotationToolState: {
          ...DEFAULT_ANNOTATION_TOOL_STATE,
          stampType,
        },
      });
      expect(saved.annotationToolState.stampType).toBe(stampType);
    }

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: {
            annotationToolState: { shapeType: 'hexagon' },
          },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      importBackupJson(
        makeLegacyBackupV1({
          settings: {
            annotationToolState: { stampType: 'nonexistent_stamp' },
          },
        }),
      ),
    ).rejects.toThrow();
  });
});

// ===========================================================================
// F2: Backward-Compatible Annotation Opacity Model
// ===========================================================================

describe('Tier 1 — F2: Backward-Compatible Annotation Opacity Model', () => {
  it('imports legacy backup v1 containing stroke (highlighter & pen), shape, stamp, and text WITHOUT opacity field', async () => {
    const score = await registerBrowserScore({
      filename: 'legacy-no-opacity.pdf',
      title: 'Legacy No Opacity',
      pageCount: 2,
    });

    const legacyBackup = makeLegacyBackupV1({
      scores: [
        {
          sha256: score.sha256,
          filename: score.filename,
          title: score.title,
          pageCount: 2,
          lastPage: 1,
          lastOpenedAt: null,
          favorite: false,
          tags: [],
          crop: null,
          savedBpm: null,
          savedTimeSignature: null,
          savedPitch: null,
          bookmarks: [],
          annotations: [
            {
              pageNum: 1,
              layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
              items: [
                {
                  kind: 'stroke',
                  id: 'legacy-hl',
                  layerId: 'default',
                  tool: 'highlighter',
                  points: [
                    { x: 0.1, y: 0.2 },
                    { x: 0.4, y: 0.2 },
                  ],
                  color: '#f7c948',
                  width: 0.024,
                  multiply: true,
                },
                {
                  kind: 'stroke',
                  id: 'legacy-pen',
                  layerId: 'default',
                  tool: 'pen',
                  points: [
                    { x: 0.2, y: 0.3 },
                    { x: 0.5, y: 0.3 },
                  ],
                  color: '#d64545',
                  width: 0.004,
                },
                {
                  kind: 'shape',
                  id: 'legacy-shape',
                  layerId: 'default',
                  shapeType: 'slur',
                  start: { x: 0.2, y: 0.5 },
                  end: { x: 0.6, y: 0.5 },
                  color: '#141416',
                  width: 0.004,
                },
                {
                  kind: 'stamp',
                  id: 'legacy-stamp',
                  layerId: 'default',
                  stampType: 'fermata',
                  position: { x: 0.5, y: 0.6 },
                  scale: 1,
                  color: '#141416',
                },
                {
                  kind: 'text',
                  id: 'legacy-text',
                  layerId: 'default',
                  position: { x: 0.3, y: 0.75 },
                  text: 'Andas',
                  fontSize: 0.023,
                  color: '#141416',
                },
              ],
              updatedAt: '2026-10-01T10:00:00.000Z',
            },
          ],
        },
      ],
    });

    const result = await importBackupJson(legacyBackup);
    expect(result.scoresUpdated).toBe(1);
    expect(result.annotationsRestored).toBe(1);

    const restored = await getPageAnnotations(score.id, 1);
    expect(restored.items).toHaveLength(5);
    for (const item of restored.items) {
      expect(item.opacity).toBeUndefined();
    }
  });

  it('preserves explicit opacity (0.1, 0.48, 0.75, 1.0) across savePageAnnotations and getPageAnnotations for all 4 annotation types', async () => {
    const score = await registerBrowserScore({
      filename: 'explicit-opacity.pdf',
      title: 'Explicit Opacity',
      pageCount: 1,
    });

    const payload = makePageAnnotations(score.id, 1, [
      {
        kind: 'stroke',
        id: 'st-hl',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        opacity: 0.48,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'st-pen',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.3 },
          { x: 0.5, y: 0.3 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 0.1,
      },
      {
        kind: 'shape',
        id: 'sh-1',
        layerId: 'default',
        shapeType: 'circle',
        start: { x: 0.4, y: 0.5 },
        end: { x: 0.5, y: 0.5 },
        color: '#2563eb',
        width: 0.004,
        opacity: 0.75,
      },
      {
        kind: 'stamp',
        id: 'sp-1',
        layerId: 'default',
        stampType: 'breath',
        position: { x: 0.6, y: 0.4 },
        scale: 1,
        color: '#141416',
        opacity: 0.75,
      },
      {
        kind: 'text',
        id: 'tx-1',
        layerId: 'default',
        position: { x: 0.2, y: 0.7 },
        text: 'Piano',
        fontSize: 0.023,
        color: '#141416',
        opacity: 1.0,
      },
    ]);

    await savePageAnnotations(payload);
    const loaded = await getPageAnnotations(score.id, 1);
    expect(loaded.items.map((i) => i.opacity)).toEqual([0.48, 0.1, 0.75, 0.75, 1.0]);

    const allPages = await getScoreAnnotations(score.id);
    expect(allPages).toHaveLength(1);
    expect(allPages[0].items.map((i) => i.opacity)).toEqual([0.48, 0.1, 0.75, 0.75, 1.0]);
  });

  it('backup v1 round-trip preserves explicit opacity on stroke, shape, stamp, and text', async () => {
    const pdfBytes = await createSamplePdfBytes(1, { seed: 'roundtrip-opacity' });
    const pdfSha = await sha256Hex(pdfBytes);
    const score = await registerBrowserScore({
      filename: 'roundtrip-opacity.pdf',
      title: 'Roundtrip Opacity',
      bytes: pdfBytes,
      pageCount: 1,
    });

    await savePageAnnotations(
      makePageAnnotations(score.id, 1, [
        {
          kind: 'stroke',
          id: 's1',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.3, y: 0.2 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 0.25,
        },
        {
          kind: 'shape',
          id: 'sh1',
          layerId: 'default',
          shapeType: 'oval',
          start: { x: 0.2, y: 0.3 },
          end: { x: 0.4, y: 0.4 },
          color: '#16a34a',
          width: 0.004,
          opacity: 0.62,
        },
        {
          kind: 'stamp',
          id: 'sp1',
          layerId: 'default',
          stampType: 'mf',
          position: { x: 0.5, y: 0.5 },
          scale: 1,
          color: '#141416',
          opacity: 0.4,
        },
        {
          kind: 'text',
          id: 'tx1',
          layerId: 'default',
          position: { x: 0.3, y: 0.8 },
          text: 'Crescendo',
          fontSize: 0.023,
          color: '#141416',
          opacity: 0.85,
        },
      ]),
    );

    const backupJson = await exportBackupJson();
    await window.__NOTL_SARE_TEST_API__!.resetBrowserStore();

    const freshScore = await registerBrowserScore({
      filename: 'roundtrip-opacity.pdf',
      title: 'Roundtrip Opacity',
      bytes: pdfBytes,
      pageCount: 1,
    });
    expect(freshScore.sha256).toBe(pdfSha);

    const res = await importBackupJson(backupJson);
    expect(res.annotationsRestored).toBe(1);

    const restored = await getPageAnnotations(freshScore.id, 1);
    expect(restored.items.map((i) => i.opacity)).toEqual([0.25, 0.62, 0.4, 0.85]);
  });

  it('exportAnnotatedPdf exports valid %PDF- bytes cleanly with legacy annotations (missing opacity) across all 4 types', async () => {
    const originalBytes = await createSamplePdfBytes(1, { seed: 'legacy-export' });
    const legacyPage = makePageAnnotations('legacy-exp', 1, [
      {
        kind: 'stroke',
        id: 'hl-legacy',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.6, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'pen-legacy',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.2, y: 0.35 },
          { x: 0.5, y: 0.35 },
        ],
        color: '#d64545',
        width: 0.004,
      },
      {
        kind: 'shape',
        id: 'shape-legacy',
        layerId: 'default',
        shapeType: 'line',
        start: { x: 0.15, y: 0.5 },
        end: { x: 0.75, y: 0.5 },
        color: '#2563eb',
        width: 0.004,
      },
      {
        kind: 'stamp',
        id: 'stamp-legacy',
        layerId: 'default',
        stampType: 'fermata',
        position: { x: 0.5, y: 0.65 },
        scale: 1,
        color: '#141416',
      },
      {
        kind: 'text',
        id: 'text-legacy',
        layerId: 'default',
        position: { x: 0.2, y: 0.8 },
        text: 'Legacy Note',
        fontSize: 0.023,
        color: '#141416',
      },
    ]);

    const exported = await exportAnnotatedPdf(originalBytes, [legacyPage]);
    expect(new TextDecoder().decode(exported.slice(0, 5))).toBe('%PDF-');
    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it('exportAnnotatedPdf exports valid %PDF- bytes cleanly with explicit-opacity annotations across all 4 types', async () => {
    const originalBytes = await createSamplePdfBytes(1, { seed: 'explicit-export' });
    const explicitPage = makePageAnnotations('exp', 1, [
      {
        kind: 'stroke',
        id: 'hl-exp',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.6, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        opacity: 0.35,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'pen-exp',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.2, y: 0.35 },
          { x: 0.5, y: 0.35 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 0.55,
      },
      {
        kind: 'shape',
        id: 'shape-exp',
        layerId: 'default',
        shapeType: 'circle',
        start: { x: 0.4, y: 0.5 },
        end: { x: 0.5, y: 0.5 },
        color: '#2563eb',
        width: 0.004,
        opacity: 0.7,
      },
      {
        kind: 'stamp',
        id: 'stamp-exp',
        layerId: 'default',
        stampType: 'breath',
        position: { x: 0.6, y: 0.65 },
        scale: 1,
        color: '#141416',
        opacity: 0.45,
      },
      {
        kind: 'text',
        id: 'text-exp',
        layerId: 'default',
        position: { x: 0.2, y: 0.8 },
        text: 'Explicit Opacity',
        fontSize: 0.023,
        color: '#141416',
        opacity: 0.8,
      },
    ]);

    const exported = await exportAnnotatedPdf(originalBytes, [explicitPage]);
    expect(new TextDecoder().decode(exported.slice(0, 5))).toBe('%PDF-');
    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(1);
    expect(exported.byteLength).toBeGreaterThan(originalBytes.byteLength);

    const opacities = await extractPdfExtGStateOpacities(exported);
    for (const expectedOpacity of [0.35, 0.55, 0.7, 0.45, 0.8]) {
      expect(opacities.some((v) => Math.abs(v - expectedOpacity) < 0.02)).toBe(true);
    }
  });
});

describe('Tier 2 — F2: Opacity Validation & Mixed Legacy/New Boundary Cases', () => {
  it('rejects out-of-range and non-finite opacity values in annotation backup payload before store mutation', async () => {
    const score = await registerBrowserScore({
      filename: 'guard-opacity.pdf',
      title: 'Guard Opacity',
      pageCount: 1,
    });

    await savePageAnnotations(
      makePageAnnotations(score.id, 1, [
        {
          kind: 'text',
          id: 'existing-safe',
          layerId: 'default',
          position: { x: 0.2, y: 0.2 },
          text: 'Keep me',
          fontSize: 0.02,
          color: '#141416',
          opacity: 0.8,
        },
      ]),
    );

    const makeInvalidBackup = (badOpacity: unknown) =>
      makeLegacyBackupV1({
        scores: [
          {
            sha256: score.sha256,
            filename: score.filename,
            title: score.title,
            pageCount: 1,
            lastPage: 1,
            lastOpenedAt: null,
            favorite: false,
            tags: [],
            crop: null,
            savedBpm: null,
            savedTimeSignature: null,
            savedPitch: null,
            bookmarks: [],
            annotations: [
              {
                pageNum: 1,
                layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
                items: [
                  {
                    kind: 'stroke',
                    id: 'bad-item',
                    layerId: 'default',
                    tool: 'pen',
                    points: [
                      { x: 0.1, y: 0.1 },
                      { x: 0.3, y: 0.3 },
                    ],
                    color: '#d64545',
                    width: 0.004,
                    opacity: badOpacity,
                  },
                ],
                updatedAt: '',
              },
            ],
          },
        ],
      });

    for (const bad of [-0.05, 1.05, 'NaN', 'Infinity']) {
      await expect(importBackupJson(makeInvalidBackup(bad))).rejects.toThrow();
    }

    const after = await getPageAnnotations(score.id, 1);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].id).toBe('existing-safe');
  });

  it('validates and round-trips extreme valid opacity boundaries (0.1 and 1.0)', async () => {
    const score = await registerBrowserScore({
      filename: 'boundary-opacity.pdf',
      title: 'Boundary Opacity',
      pageCount: 1,
    });

    await savePageAnnotations(
      makePageAnnotations(score.id, 1, [
        {
          kind: 'stroke',
          id: 'min-op',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.4, y: 0.2 },
          ],
          color: '#141416',
          width: 0.004,
          opacity: 0.1,
        },
        {
          kind: 'shape',
          id: 'max-op',
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.4 },
          end: { x: 0.5, y: 0.4 },
          color: '#d64545',
          width: 0.004,
          opacity: 1.0,
        },
      ]),
    );

    const json = await exportBackupJson();
    await importBackupJson(json);
    const restored = await getPageAnnotations(score.id, 1);
    expect(restored.items.map((i) => i.opacity)).toEqual([0.1, 1.0]);
  });

  it('legacy highlighter without opacity defaults to 0.48 while legacy pen, shape, stamp, and text default to 1.0 on render and export', async () => {
    const legacyPage = makePageAnnotations('legacy-defaults', 1, [
      {
        kind: 'stroke',
        id: 'legacy-hl',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.6, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'legacy-pen',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.35 },
          { x: 0.6, y: 0.35 },
        ],
        color: '#d64545',
        width: 0.004,
      },
      {
        kind: 'shape',
        id: 'legacy-shape',
        layerId: 'default',
        shapeType: 'line',
        start: { x: 0.1, y: 0.5 },
        end: { x: 0.6, y: 0.5 },
        color: '#2563eb',
        width: 0.004,
      },
      {
        kind: 'stamp',
        id: 'legacy-stamp',
        layerId: 'default',
        stampType: 'breath',
        position: { x: 0.5, y: 0.65 },
        scale: 1,
        color: '#141416',
      },
      {
        kind: 'text',
        id: 'legacy-text',
        layerId: 'default',
        position: { x: 0.2, y: 0.8 },
        text: 'Legacy Default Opacity',
        fontSize: 0.023,
        color: '#141416',
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={legacyPage}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    const hlPath = container.querySelector('.notl-sare-annotation-svg--highlighter path');
    expect(readElementOpacity(hlPath)).toBeCloseTo(0.48, 2);

    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    )!;
    const penPath = fgSvg.querySelector('path');
    const shapeLine = fgSvg.querySelector('line');
    const penOp = readElementOpacity(penPath);
    const shapeOp = readElementOpacity(shapeLine);
    expect(penOp === null || penOp === 1).toBe(true);
    expect(shapeOp === null || shapeOp === 1).toBe(true);

    const originalBytes = await createSamplePdfBytes(1);
    const exportedBytes = await exportAnnotatedPdf(originalBytes, [legacyPage]);
    const gStateOpacities = await extractPdfExtGStateOpacities(exportedBytes);
    expect(gStateOpacities.some((v) => Math.abs(v - 0.48) < 0.02)).toBe(true);
  });

  it('handles mixed legacy (no opacity) and explicit-opacity annotations on the same page cleanly', async () => {
    const score = await registerBrowserScore({
      filename: 'mixed-opacity.pdf',
      title: 'Mixed Opacity',
      pageCount: 1,
    });

    const mixedPage = makePageAnnotations(score.id, 1, [
      {
        kind: 'stroke',
        id: 'hl-legacy',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'pen-new',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.3 },
          { x: 0.5, y: 0.3 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 0.3,
      },
      {
        kind: 'stamp',
        id: 'stamp-legacy',
        layerId: 'default',
        stampType: 'fermata',
        position: { x: 0.4, y: 0.5 },
        scale: 1,
        color: '#141416',
      },
      {
        kind: 'text',
        id: 'text-new',
        layerId: 'default',
        position: { x: 0.2, y: 0.7 },
        text: 'Mixed',
        fontSize: 0.023,
        color: '#141416',
        opacity: 0.55,
      },
    ]);

    await savePageAnnotations(mixedPage);
    const backup = await exportBackupJson();
    await importBackupJson(backup);

    const loaded = await getPageAnnotations(score.id, 1);
    expect(loaded.items).toHaveLength(4);
    expect(loaded.items[0].opacity).toBeUndefined();
    expect(loaded.items[1].opacity).toBe(0.3);
    expect(loaded.items[2].opacity).toBeUndefined();
    expect(loaded.items[3].opacity).toBe(0.55);

    const exported = await exportAnnotatedPdf(await createSamplePdfBytes(1), [loaded]);
    expect(new TextDecoder().decode(exported.slice(0, 5))).toBe('%PDF-');
  });

  it('preserves EncryptedPdfError and MAX_PDF_BYTES guard in exportAnnotatedPdf when opacity items are present', async () => {
    const plainBytes = await createSamplePdfBytes(1);
    const plainText = new TextDecoder('latin1').decode(plainBytes);
    const encryptedStub = plainText.replace(
      '/Root ',
      '/Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 >> /Root ',
    );
    const encryptedBytes = Uint8Array.from(encryptedStub, (ch) => ch.charCodeAt(0));

    const anns = [
      makePageAnnotations('enc', 1, [
        {
          kind: 'stroke',
          id: 'p1',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.4, y: 0.2 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 0.5,
        },
      ]),
    ];

    await expect(exportAnnotatedPdf(encryptedBytes, anns)).rejects.toBeInstanceOf(
      EncryptedPdfError,
    );

    const oversized = { byteLength: MAX_PDF_BYTES + 1 } as unknown as Uint8Array;
    await expect(exportAnnotatedPdf(oversized, anns)).rejects.toThrow(/200 MB/);
  });
});

// ===========================================================================
// F3: Settings UI for Reading Mode & 2-Finger Gestures
// ===========================================================================

describe('Tier 1 — F3: Settings UI for Reading Mode & 2-Finger Gestures', () => {
  it('SettingsModal opened from <App /> exposes reading mode options and 2-finger gesture toggle', async () => {
    const app = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    expect(screen.getByText('Läsläge')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sida för sida' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Vertikal skroll' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Horisontell skroll' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /2-fingersgester/i })).toBeTruthy();
    app.unmount();
  });

  it('2-finger gesture toggle defaults to ON (aria-checked="true")', async () => {
    const app = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    const toggle = screen.getByRole('switch', { name: /2-fingersgester/i });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByRole('button', { name: 'Sida för sida' }).getAttribute('aria-pressed'),
    ).toBe('true');
    app.unmount();
  });

  it('switching reading mode persists in settings and across <App /> unmount and remount', async () => {
    const first = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vertikal skroll' }));
    });

    expect(
      screen.getByRole('button', { name: 'Vertikal skroll' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect((await getSettings()).readingMode).toBe('vertical');
    first.unmount();

    const second = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));
    expect(
      screen.getByRole('button', { name: 'Vertikal skroll' }).getAttribute('aria-pressed'),
    ).toBe('true');
    second.unmount();
  });

  it('toggling 2-finger gestures OFF and back ON persists across <App /> remount', async () => {
    const first = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    const toggle = screen.getByRole('switch', { name: /2-fingersgester/i });
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect((await getSettings()).twoFingerGesturesEnabled).toBe(false);
    first.unmount();

    const second = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));
    const remountedToggle = screen.getByRole('switch', { name: /2-fingersgester/i });
    expect(remountedToggle.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      fireEvent.click(remountedToggle);
    });
    expect(remountedToggle.getAttribute('aria-checked')).toBe('true');
    expect((await getSettings()).twoFingerGesturesEnabled).toBe(true);
    second.unmount();
  });

  it('ReaderHud contains NO scroll-mode or reading-mode toggle button', async () => {
    await registerBrowserScore({
      filename: 'hud-clean.pdf',
      title: 'Clean HUD Score',
      pageCount: 2,
    });
    const app = await renderAppReady({ pageCount: 2, waitForText: 'Clean HUD Score' });

    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    await waitFor(() => {
      expect(app.container.querySelector('.reader-hud-layer')).not.toBeNull();
    });

    const hudButtons = Array.from(
      app.container.querySelectorAll('.reader-hud-layer button'),
    );
    expect(hudButtons.length).toBeGreaterThan(4);
    for (const btn of hudButtons) {
      const tooltip = btn.getAttribute('data-tooltip') ?? btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? btn.getAttribute('title') ?? '';
      const label = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''} ${tooltip}`;
      expect(label).not.toMatch(/skroll|scroll|läsläge|reading mode/i);
    }
    app.unmount();
  });
});

describe('Tier 2 — F3: Settings UI Edge Cases & State Synchronization', () => {
  it('language switch (sv <-> en) dynamically updates reading mode and 2-finger gesture labels', async () => {
    const app = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    expect(screen.getByText('Läsläge')).toBeTruthy();
    expect(screen.getByText('Sida för sida')).toBeTruthy();
    expect(screen.getByText('Vertikal skroll')).toBeTruthy();
    expect(screen.getByText('Horisontell skroll')).toBeTruthy();
    expect(screen.getByText('2-fingersgester')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Engelska' }));
    });

    expect(screen.getByText('Reading mode')).toBeTruthy();
    expect(screen.getByText('Page by page')).toBeTruthy();
    expect(screen.getByText('Vertical scroll')).toBeTruthy();
    expect(screen.getByText('Horizontal scroll')).toBeTruthy();
    expect(screen.getByText('2-finger gestures')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Swedish' }));
    });
    expect(screen.getByText('Läsläge')).toBeTruthy();
    app.unmount();
  });

  it('pressing Escape after changing reading mode closes modal and preserves persisted value', async () => {
    const app = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Horisontell skroll' }));
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect((await getSettings()).readingMode).toBe('horizontal');
    app.unmount();
  });

  it('handles rapid cycling page -> vertical -> horizontal -> page cleanly and persists final choice', async () => {
    const app = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vertikal skroll' }));
      fireEvent.click(screen.getByRole('button', { name: 'Horisontell skroll' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sida för sida' }));
    });

    await waitFor(async () => {
      expect((await getSettings()).readingMode).toBe('page');
    });
    expect(
      screen.getByRole('button', { name: 'Sida för sida' }).getAttribute('aria-pressed'),
    ).toBe('true');
    app.unmount();
  });

  it('changing reading mode and 2-finger gestures while a score is open updates active reader state', async () => {
    await registerBrowserScore({
      filename: 'live-settings.pdf',
      title: 'Live Settings Score',
      pageCount: 2,
    });
    const app = await renderAppReady({ pageCount: 2, waitForText: 'Live Settings Score' });

    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
    });

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Inställningar')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Inställningar'));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vertikal skroll' }));
      fireEvent.click(screen.getByRole('switch', { name: /2-fingersgester/i }));
    });

    fireEvent.click(screen.getByLabelText('Stäng'));

    await waitFor(async () => {
      const s = await getSettings();
      expect(s.readingMode).toBe('vertical');
      expect(s.twoFingerGesturesEnabled).toBe(false);
    });
    expect(app.container.querySelector('.reader-stage')).not.toBeNull();
    app.unmount();
  });

  it('backup restore updates SettingsModal UI state immediately', async () => {
    const backupJson = JSON.stringify({
      version: 1,
      exportedAt: '2026-11-22T12:00:00.000Z',
      settings: {
        ...DEFAULT_APP_SETTINGS,
        language: 'en',
        readingMode: 'horizontal',
        twoFingerGesturesEnabled: false,
        annotationToolbarDock: 'bottom',
      },
      scores: [],
      setlists: [],
    });

    installTauriIpcMock({ selectedBackupJson: backupJson });
    const app = await renderAppReady();

    fireEvent.click(screen.getByLabelText('Inställningar'));
    expect(
      screen.getByRole('button', { name: 'Sida för sida' }).getAttribute('aria-pressed'),
    ).toBe('true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Återställ anteckningar' }));
    });

    await waitFor(() => {
      expect(screen.getByText('Horizontal scroll')).toBeTruthy();
    });
    expect(
      screen.getByRole('button', { name: 'Horizontal scroll' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByRole('switch', { name: /2-finger gestures/i }).getAttribute('aria-checked'),
    ).toBe('false');
    app.unmount();
  });

  it('grays out swipe, tap zones, and half-page default in vertical/horizontal scroll modes with combined description + disabled reason tooltip', async () => {
    const app = await renderAppReady();
    fireEvent.click(screen.getByLabelText('Inställningar'));

    // Toggle halfPageDefault ON in page mode so we can verify its saved boolean state is preserved
    const halfPageToggleBefore = screen.getByRole('switch', { name: /Halvsidesskift som standard/i }) as HTMLButtonElement;
    expect(halfPageToggleBefore.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(halfPageToggleBefore);
    });
    expect(halfPageToggleBefore.getAttribute('aria-checked')).toBe('true');

    for (const [modeLabel, expectedDescCheck] of [
      ['Vertikal skroll', /Vertikal skroll/],
      ['Horisontell skroll', /Horisontell skroll/],
    ] as const) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: modeLabel }));
      });

      const scrollIncompatible = [
        {
          name: /Svep för att bläddra/i,
          desc: /Bläddra mellan sidor genom att svepa/i,
        },
        {
          name: /Tryckzoner/i,
          desc: /Tryck på vänster eller höger kant/i,
        },
        {
          name: /Halvsidesskift som standard/i,
          desc: /Aktiverar halvsidesskift som standard/i,
        },
      ];

      for (const item of scrollIncompatible) {
        const toggle = screen.getByRole('switch', { name: item.name }) as HTMLButtonElement;
        expect(toggle.disabled).toBe(true);
        expect(toggle.classList.contains('is-disabled')).toBe(true);

        const anchor = toggle.closest('[data-tooltip]') as HTMLElement;
        expect(anchor).not.toBeNull();
        fireEvent.mouseEnter(anchor);
        const tooltip = screen.getByRole('tooltip');
        expect(tooltip.textContent).toMatch(item.desc);
        expect(tooltip.textContent).toMatch(/Inaktiverad eftersom Läsläge är inställt på/i);
        expect(tooltip.textContent).toMatch(expectedDescCheck);
        fireEvent.mouseLeave(anchor);
      }

      // Saved boolean values were NOT mutated
      expect(
        screen.getByRole('switch', { name: /Halvsidesskift som standard/i }).getAttribute('aria-checked'),
      ).toBe('true');
      expect((await getSettings()).halfPageModeDefault).toBe(true);
    }

    // Switch back to Sida för sida -> all three re-enabled with saved state preserved
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sida för sida' }));
    });
    for (const name of [/Svep för att bläddra/i, /Tryckzoner/i, /Halvsidesskift som standard/i]) {
      const toggle = screen.getByRole('switch', { name }) as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
      expect(toggle.classList.contains('is-disabled')).toBe(false);
    }
    expect(
      screen.getByRole('switch', { name: /Halvsidesskift som standard/i }).getAttribute('aria-checked'),
    ).toBe('true');

    app.unmount();
  });
});

// ===========================================================================
// F4: Per-Tool Opacity Sliders & Tool Persistence Wiring
// ===========================================================================

describe('Tier 1 — F4: Per-Tool Opacity Sliders & Tool Persistence Wiring', () => {
  it('AnnotationToolbar renders a separate opacity slider (10%–100%) for highlighter, pen, shape, stamp, and text', () => {
    function Harness() {
      const [toolState, setToolState] = useState<AnnotationToolState>(() =>
        createDefaultAnnotationToolState(),
      );
      return (
        <AnnotationToolbar
          language="sv"
          toolState={toolState}
          onToolStateChange={setToolState}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={vi.fn()}
          onAddLayer={vi.fn()}
          onToggleLayerVisibility={vi.fn()}
          canUndo={false}
          canRedo={false}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={vi.fn()}
          onOpenStampPalette={vi.fn()}
          onDone={vi.fn()}
        />
      );
    }

    const { container } = render(<Harness />);
    const toolLabels = ['Stämmarkering', 'Penna', 'Former', 'Stämplar', 'Text'];

    for (const label of toolLabels) {
      fireEvent.click(screen.getByLabelText(label));
      const slider = findOpacityRangeInput(container);
      expect(slider, `Expected opacity slider when ${label} is selected`).not.toBeNull();
    }
  });

  it('initial opacity slider defaults are ~48% for highlighter and 100% for pen, shape, stamp, and text', () => {
    function Harness() {
      const [toolState, setToolState] = useState<AnnotationToolState>(() =>
        createDefaultAnnotationToolState(),
      );
      return (
        <AnnotationToolbar
          language="sv"
          toolState={toolState}
          onToolStateChange={setToolState}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={vi.fn()}
          onAddLayer={vi.fn()}
          onToggleLayerVisibility={vi.fn()}
          canUndo={false}
          canRedo={false}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={vi.fn()}
          onOpenStampPalette={vi.fn()}
          onDone={vi.fn()}
        />
      );
    }

    const { container } = render(<Harness />);

    const hlSlider = findOpacityRangeInput(container)!;
    expect(hlSlider).not.toBeNull();
    const hlOp = readNormalizedSliderOpacity(hlSlider);
    expect(hlOp).toBeGreaterThanOrEqual(0.45);
    expect(hlOp).toBeLessThanOrEqual(0.52);

    for (const label of ['Penna', 'Former', 'Stämplar', 'Text']) {
      fireEvent.click(screen.getByLabelText(label));
      const slider = findOpacityRangeInput(container)!;
      expect(slider).not.toBeNull();
      expect(readNormalizedSliderOpacity(slider)).toBeCloseTo(1, 2);
    }
  });

  it('changing opacity on pen (e.g. 60%) does not affect highlighter (~48%) or shape (100%)', () => {
    function Harness() {
      const [toolState, setToolState] = useState<AnnotationToolState>(() =>
        createDefaultAnnotationToolState(),
      );
      return (
        <AnnotationToolbar
          language="sv"
          toolState={toolState}
          onToolStateChange={setToolState}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={vi.fn()}
          onAddLayer={vi.fn()}
          onToggleLayerVisibility={vi.fn()}
          canUndo={false}
          canRedo={false}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={vi.fn()}
          onOpenStampPalette={vi.fn()}
          onDone={vi.fn()}
        />
      );
    }

    const { container } = render(<Harness />);

    fireEvent.click(screen.getByLabelText('Penna'));
    setNormalizedSliderOpacity(findOpacityRangeInput(container)!, 0.6);

    fireEvent.click(screen.getByLabelText('Stämmarkering'));
    const hlVal = readNormalizedSliderOpacity(findOpacityRangeInput(container)!);
    expect(hlVal).toBeGreaterThanOrEqual(0.45);
    expect(hlVal).toBeLessThanOrEqual(0.52);

    fireEvent.click(screen.getByLabelText('Former'));
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(1, 2);

    fireEvent.click(screen.getByLabelText('Penna'));
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.6, 2);
  });

  it('switching tools and closing/re-opening annotation mode or remounting <App /> restores tool, color, size, opacity, shapeType, and stampType', async () => {
    await registerBrowserScore({
      filename: 'tool-persist.pdf',
      title: 'Tool Persist Score',
      pageCount: 2,
    });

    const first = await renderAppReady({ pageCount: 2, waitForText: 'Tool Persist Score' });
    await openFirstScoreIntoAnnotationMode(first.container);

    // Customize shape tool
    fireEvent.click(screen.getByLabelText('Former'));
    fireEvent.click(screen.getByLabelText('Cirkel'));
    fireEvent.click(screen.getByLabelText('Blå'));
    fireEvent.click(screen.getByLabelText('L'));
    const shapeSlider = findOpacityRangeInput(first.container)!;
    expect(shapeSlider).not.toBeNull();
    setNormalizedSliderOpacity(shapeSlider, 0.55);

    // Close and re-open annotation mode
    fireEvent.click(screen.getByText('Klar'));
    await waitFor(() => {
      expect(first.container.querySelector('.notl-sare-ann-toolbar')).toBeNull();
    });
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => {
      expect(first.container.querySelector('.notl-sare-ann-toolbar')).not.toBeNull();
    });

    expect(screen.getByLabelText('Former').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Cirkel').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Blå').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('L').getAttribute('aria-pressed')).toBe('true');
    expect(
      readNormalizedSliderOpacity(findOpacityRangeInput(first.container)!),
    ).toBeCloseTo(0.55, 2);

    first.unmount();

    // Remount <App /> and verify persistence
    const second = await renderAppReady({ pageCount: 2, waitForText: 'Tool Persist Score' });
    await openFirstScoreIntoAnnotationMode(second.container);

    expect(screen.getByLabelText('Former').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Cirkel').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Blå').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('L').getAttribute('aria-pressed')).toBe('true');
    expect(
      readNormalizedSliderOpacity(findOpacityRangeInput(second.container)!),
    ).toBeCloseTo(0.55, 2);
    second.unmount();
  });

  it('select and eraser tools do not expose an opacity slider and preserve per-tool opacity settings', () => {
    function Harness() {
      const [toolState, setToolState] = useState<AnnotationToolState>(() =>
        createDefaultAnnotationToolState(),
      );
      return (
        <AnnotationToolbar
          language="sv"
          toolState={toolState}
          onToolStateChange={setToolState}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={vi.fn()}
          onAddLayer={vi.fn()}
          onToggleLayerVisibility={vi.fn()}
          canUndo={false}
          canRedo={false}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={vi.fn()}
          onOpenStampPalette={vi.fn()}
          onDone={vi.fn()}
        />
      );
    }

    const { container } = render(<Harness />);

    fireEvent.click(screen.getByLabelText('Stämmarkering'));
    setNormalizedSliderOpacity(findOpacityRangeInput(container)!, 0.3);

    fireEvent.click(screen.getByLabelText('Penna'));
    setNormalizedSliderOpacity(findOpacityRangeInput(container)!, 0.7);

    fireEvent.click(screen.getByLabelText('Välj'));
    expect(findOpacityRangeInput(container)).toBeNull();

    fireEvent.click(screen.getByLabelText('Suddgummi'));
    expect(findOpacityRangeInput(container)).toBeNull();

    fireEvent.click(screen.getByLabelText('Penna'));
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.7, 2);

    fireEvent.click(screen.getByLabelText('Stämmarkering'));
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.3, 2);
  });
});

describe('Tier 2 — F4: Opacity Slider Boundary & Edge Cases', () => {
  it('enforces extreme slider bounds (10% minimum and 100% maximum)', () => {
    const onToolStateChange = vi.fn();
    const { container, rerender } = render(
      <AnnotationToolbar
        language="sv"
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'pen', penOpacity: 1 }}
        onToolStateChange={onToolStateChange}
        layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
        activeLayerId="default"
        onSelectLayer={vi.fn()}
        onAddLayer={vi.fn()}
        onToggleLayerVisibility={vi.fn()}
        canUndo={false}
        canRedo={false}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        showAllAnnotations={true}
        onToggleShowAllAnnotations={vi.fn()}
        onOpenStampPalette={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    const slider = findOpacityRangeInput(container)!;
    expect(slider).not.toBeNull();

    setNormalizedSliderOpacity(slider, 0.1);
    expect(onToolStateChange).toHaveBeenCalled();
    const minCall = onToolStateChange.mock.calls.at(-1)![0] as AnnotationToolState;
    expect(minCall.penOpacity).toBeCloseTo(0.1, 2);

    rerender(
      <AnnotationToolbar
        language="sv"
        toolState={minCall}
        onToolStateChange={onToolStateChange}
        layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
        activeLayerId="default"
        onSelectLayer={vi.fn()}
        onAddLayer={vi.fn()}
        onToggleLayerVisibility={vi.fn()}
        canUndo={false}
        canRedo={false}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        showAllAnnotations={true}
        onToggleShowAllAnnotations={vi.fn()}
        onOpenStampPalette={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    setNormalizedSliderOpacity(findOpacityRangeInput(container)!, 1.0);
    const maxCall = onToolStateChange.mock.calls.at(-1)![0] as AnnotationToolState;
    expect(maxCall.penOpacity).toBeCloseTo(1.0, 2);
  });

  it('displays highlighter default ~48% text and slider value consistently on fresh session', () => {
    const { container } = render(
      <AnnotationToolbar
        language="sv"
        toolState={createDefaultAnnotationToolState()}
        onToolStateChange={vi.fn()}
        layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
        activeLayerId="default"
        onSelectLayer={vi.fn()}
        onAddLayer={vi.fn()}
        onToggleLayerVisibility={vi.fn()}
        canUndo={false}
        canRedo={false}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        showAllAnnotations={true}
        onToggleShowAllAnnotations={vi.fn()}
        onOpenStampPalette={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    const slider = findOpacityRangeInput(container)!;
    expect(slider).not.toBeNull();
    const op = readNormalizedSliderOpacity(slider);
    expect(op).toBeGreaterThanOrEqual(0.45);
    expect(op).toBeLessThanOrEqual(0.52);
    expect(container.textContent).toMatch(/48\s*%|50\s*%/);
  });

  it('round-trips shapeType, stampType, and per-tool opacities for all 5 tools across <App /> remount', async () => {
    await registerBrowserScore({
      filename: 'all-five-tools.pdf',
      title: 'All Five Tools',
      pageCount: 1,
    });

    const first = await renderAppReady({ pageCount: 1, waitForText: 'All Five Tools' });
    await openFirstScoreIntoAnnotationMode(first.container);

    // 1. Highlighter -> 25%
    setNormalizedSliderOpacity(findOpacityRangeInput(first.container)!, 0.25);

    // 2. Pen -> 40%
    fireEvent.click(screen.getByLabelText('Penna'));
    setNormalizedSliderOpacity(findOpacityRangeInput(first.container)!, 0.4);

    // 3. Shape -> oval + 65%
    fireEvent.click(screen.getByLabelText('Former'));
    fireEvent.click(screen.getByLabelText('Oval'));
    setNormalizedSliderOpacity(findOpacityRangeInput(first.container)!, 0.65);

    // 4. Stamp -> fermata + 80%
    fireEvent.click(screen.getByLabelText('Stämplar'));
    await waitFor(() => {
      expect(screen.getByLabelText('Fermat')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Fermat'));
    setNormalizedSliderOpacity(findOpacityRangeInput(first.container)!, 0.8);

    // 5. Text -> 50%
    fireEvent.click(screen.getByLabelText('Text'));
    setNormalizedSliderOpacity(findOpacityRangeInput(first.container)!, 0.5);

    first.unmount();

    const second = await renderAppReady({ pageCount: 1, waitForText: 'All Five Tools' });
    await openFirstScoreIntoAnnotationMode(second.container);

    expect(screen.getByLabelText('Text').getAttribute('aria-pressed')).toBe('true');
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(second.container)!)).toBeCloseTo(
      0.5,
      2,
    );

    const persisted = await getSettings();
    expect(persisted.annotationToolState.highlighterOpacity).toBeCloseTo(0.25, 2);
    expect(persisted.annotationToolState.penOpacity).toBeCloseTo(0.4, 2);
    expect(persisted.annotationToolState.shapeType).toBe('oval');
    expect(persisted.annotationToolState.shapeOpacity).toBeCloseTo(0.65, 2);
    expect(persisted.annotationToolState.stampType).toBe('fermata');
    expect(persisted.annotationToolState.stampOpacity).toBeCloseTo(0.8, 2);
    expect(persisted.annotationToolState.textOpacity).toBeCloseTo(0.5, 2);
    second.unmount();
  });

  it('undo/redo of page annotations does not break or reset saved tool opacity', async () => {
    function UndoOpacityHarness() {
      const [anns, setAnns] = useState<PageAnnotations>(() => makePageAnnotations('u1', 1));
      const session = useAnnotationSession({
        pageAnnotations: anns,
        onCommit: setAnns,
        language: 'sv',
      });
      return (
        <div>
          <AnnotationToolbar
            language="sv"
            toolState={session.toolState}
            onToolStateChange={session.setToolState}
            layers={session.layers}
            activeLayerId={session.activeLayerId}
            onSelectLayer={session.setActiveLayerId}
            onAddLayer={session.addLayer}
            onToggleLayerVisibility={session.toggleLayerVisibility}
            canUndo={session.canUndo}
            canRedo={session.canRedo}
            onUndo={session.undo}
            onRedo={session.redo}
            showAllAnnotations={session.showAllAnnotations}
            onToggleShowAllAnnotations={session.toggleShowAllAnnotations}
            onOpenStampPalette={vi.fn()}
            onDone={vi.fn()}
          />
          <AnnotationCanvas
            pageAnnotations={session.normalizedAnnotations}
            onChange={session.handleCanvasChange}
            toolState={session.toolState}
            activeLayerId={session.activeLayerId}
            active={true}
            showAllAnnotations={session.showAllAnnotations}
            language="sv"
            pageWidth={500}
            pageHeight={707}
          />
        </div>
      );
    }

    const { container } = render(<UndoOpacityHarness />);
    fireEvent.click(screen.getByLabelText('Penna'));
    const slider = findOpacityRangeInput(container)!;
    expect(slider).not.toBeNull();
    setNormalizedSliderOpacity(slider, 0.45);

    const canvasRoot = container.querySelector('.notl-sare-annotation-root')!;
    mockElementRect(canvasRoot, { width: 500, height: 707 });
    singleFingerDraw(canvasRoot, [
      { x: 50, y: 100 },
      { x: 200, y: 120 },
    ]);

    fireEvent.click(screen.getByLabelText('Ångra'));
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.45, 2);

    fireEvent.click(screen.getByLabelText('Gör om'));
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.45, 2);
  });

  it('dock switch (top <-> bottom) keeps opacity slider rendered and functional', () => {
    function DockHarness() {
      const [toolState, setToolState] = useState<AnnotationToolState>(() =>
        createDefaultAnnotationToolState(),
      );
      const [dock, setDock] = useState<'top' | 'bottom'>('top');
      return (
        <AnnotationToolbar
          language="sv"
          toolState={toolState}
          onToolStateChange={setToolState}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={vi.fn()}
          onAddLayer={vi.fn()}
          onToggleLayerVisibility={vi.fn()}
          canUndo={false}
          canRedo={false}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={vi.fn()}
          onOpenStampPalette={vi.fn()}
          onDone={vi.fn()}
          dockPosition={dock}
          onDockPositionChange={setDock}
        />
      );
    }

    const { container } = render(<DockHarness />);
    fireEvent.click(screen.getByLabelText('Fäst nere'));
    expect(container.querySelector('.notl-sare-ann-toolbar--bottom')).not.toBeNull();

    const sliderBottom = findOpacityRangeInput(container)!;
    expect(sliderBottom).not.toBeNull();
    setNormalizedSliderOpacity(sliderBottom, 0.25);
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.25, 2);

    fireEvent.click(screen.getByLabelText('Fäst uppe'));
    expect(container.querySelector('.notl-sare-ann-toolbar--top')).not.toBeNull();
    expect(readNormalizedSliderOpacity(findOpacityRangeInput(container)!)).toBeCloseTo(0.25, 2);
  });
});

// ===========================================================================
// F5: Opacity Rendering on Canvas & PDF Export
// ===========================================================================

describe('Tier 1 — F5: Opacity Rendering on Canvas & PDF Export', () => {
  it('AnnotationCanvas renders highlighter, pen, shape, stamp, and text SVG elements with their item opacity', () => {
    const page = makePageAnnotations('render-op', 1, [
      {
        kind: 'stroke',
        id: 'hl-op',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.15 },
          { x: 0.5, y: 0.15 },
        ],
        color: '#f7c948',
        width: 0.024,
        opacity: 0.22,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'pen-op',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.3 },
          { x: 0.5, y: 0.3 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 0.45,
      },
      {
        kind: 'shape',
        id: 'shape-op',
        layerId: 'default',
        shapeType: 'line',
        start: { x: 0.1, y: 0.45 },
        end: { x: 0.5, y: 0.45 },
        color: '#2563eb',
        width: 0.004,
        opacity: 0.65,
      },
      {
        kind: 'stamp',
        id: 'stamp-op',
        layerId: 'default',
        stampType: 'breath',
        position: { x: 0.4, y: 0.6 },
        scale: 1,
        color: '#141416',
        opacity: 0.8,
      },
      {
        kind: 'text',
        id: 'text-op',
        layerId: 'default',
        position: { x: 0.2, y: 0.78 },
        text: 'Transparent Text',
        fontSize: 0.023,
        color: '#141416',
        opacity: 0.35,
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    const hlPath = container.querySelector('.notl-sare-annotation-svg--highlighter path');
    expect(readElementOpacity(hlPath)).toBeCloseTo(0.22, 2);

    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    )!;
    const penPath = fgSvg.querySelector(':scope > path');
    expect(readElementOpacity(penPath)).toBeCloseTo(0.45, 2);

    const shapeLine = fgSvg.querySelector(':scope > line');
    expect(readElementOpacity(shapeLine)).toBeCloseTo(0.65, 2);

    const groups = Array.from(fgSvg.querySelectorAll(':scope > g'));
    expect(groups).toHaveLength(2);
    const stampGroup = groups.find((g) => !g.querySelector('text'))!;
    const textGroup = groups.find((g) => Boolean(g.querySelector('text')))!;
    expect(readElementOpacity(stampGroup)).toBeCloseTo(0.8, 2);

    const textOp =
      readElementOpacity(textGroup) ?? readElementOpacity(textGroup.querySelector('text'));
    expect(textOp).toBeCloseTo(0.35, 2);
  });

  it('legacy annotations missing opacity render on AnnotationCanvas with safe defaults (0.48 highlighter, 1 others)', () => {
    const page = makePageAnnotations('legacy-canvas', 1, [
      {
        kind: 'stroke',
        id: 'hl-1',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'pen-1',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.35 },
          { x: 0.5, y: 0.35 },
        ],
        color: '#d64545',
        width: 0.004,
      },
      {
        kind: 'shape',
        id: 'shape-1',
        layerId: 'default',
        shapeType: 'circle',
        start: { x: 0.4, y: 0.5 },
        end: { x: 0.5, y: 0.5 },
        color: '#2563eb',
        width: 0.004,
      },
      {
        kind: 'stamp',
        id: 'stamp-1',
        layerId: 'default',
        stampType: 'fermata',
        position: { x: 0.6, y: 0.65 },
        scale: 1,
        color: '#141416',
      },
      {
        kind: 'text',
        id: 'text-1',
        layerId: 'default',
        position: { x: 0.2, y: 0.8 },
        text: 'Legacy',
        fontSize: 0.023,
        color: '#141416',
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    const hlPath = container.querySelector('.notl-sare-annotation-svg--highlighter path');
    expect(readElementOpacity(hlPath)).toBeCloseTo(0.48, 2);

    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    )!;
    const penOp = readElementOpacity(fgSvg.querySelector(':scope > path'));
    const circleOp = readElementOpacity(fgSvg.querySelector(':scope > circle'));
    const groups = Array.from(fgSvg.querySelectorAll(':scope > g'));
    const stampOp = readElementOpacity(groups[0]);
    const textOp = readElementOpacity(groups[1]);

    expect(penOp === null || penOp === 1).toBe(true);
    expect(circleOp === null || circleOp === 1).toBe(true);
    expect(stampOp === null || stampOp === 1).toBe(true);
    expect(textOp === null || textOp === 1).toBe(true);
  });

  it('exportAnnotatedPdf applies ExtGState opacity on real pdf-lib PDF bytes for strokes, shapes, stamps, and text', async () => {
    const originalBytes = await createSamplePdfBytes(1, { seed: 'extgstate-all' });
    const exported = await exportAnnotatedPdf(originalBytes, [
      makePageAnnotations('extg', 1, [
        {
          kind: 'stroke',
          id: 'pen-g',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.5, y: 0.2 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 0.33,
        },
        {
          kind: 'shape',
          id: 'shape-g',
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.35 },
          end: { x: 0.6, y: 0.35 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.55,
        },
        {
          kind: 'stamp',
          id: 'stamp-g',
          layerId: 'default',
          stampType: 'mf',
          position: { x: 0.5, y: 0.55 },
          scale: 1,
          color: '#141416',
          opacity: 0.72,
        },
        {
          kind: 'text',
          id: 'text-g',
          layerId: 'default',
          position: { x: 0.2, y: 0.75 },
          text: 'Dolce',
          fontSize: 0.024,
          color: '#141416',
          opacity: 0.42,
        },
      ]),
    ]);

    const opacities = await extractPdfExtGStateOpacities(exported);
    expect(opacities.some((v) => Math.abs(v - 0.33) < 0.02)).toBe(true);
    expect(opacities.some((v) => Math.abs(v - 0.55) < 0.02)).toBe(true);
    expect(opacities.some((v) => Math.abs(v - 0.72) < 0.02)).toBe(true);
    expect(opacities.some((v) => Math.abs(v - 0.42) < 0.02)).toBe(true);
  });

  it('changing opacity slider updates the opacity of newly drawn annotation on AnnotationCanvas', () => {
    function DrawWithOpacityHarness() {
      const [anns, setAnns] = useState<PageAnnotations>(() => makePageAnnotations('draw-op', 1));
      const session = useAnnotationSession({
        pageAnnotations: anns,
        onCommit: setAnns,
        language: 'sv',
      });
      return (
        <div>
          <AnnotationToolbar
            language="sv"
            toolState={session.toolState}
            onToolStateChange={session.setToolState}
            layers={session.layers}
            activeLayerId={session.activeLayerId}
            onSelectLayer={session.setActiveLayerId}
            onAddLayer={session.addLayer}
            onToggleLayerVisibility={session.toggleLayerVisibility}
            canUndo={session.canUndo}
            canRedo={session.canRedo}
            onUndo={session.undo}
            onRedo={session.redo}
            showAllAnnotations={session.showAllAnnotations}
            onToggleShowAllAnnotations={session.toggleShowAllAnnotations}
            onOpenStampPalette={vi.fn()}
            onDone={vi.fn()}
          />
          <AnnotationCanvas
            pageAnnotations={session.normalizedAnnotations}
            onChange={session.handleCanvasChange}
            toolState={session.toolState}
            activeLayerId={session.activeLayerId}
            active={true}
            showAllAnnotations={session.showAllAnnotations}
            language="sv"
            pageWidth={500}
            pageHeight={707}
          />
        </div>
      );
    }

    const { container } = render(<DrawWithOpacityHarness />);

    fireEvent.click(screen.getByLabelText('Penna'));
    const slider = findOpacityRangeInput(container)!;
    expect(slider).not.toBeNull();
    setNormalizedSliderOpacity(slider, 0.4);

    const canvasRoot = container.querySelector('.notl-sare-annotation-root')!;
    mockElementRect(canvasRoot, { width: 500, height: 707 });
    singleFingerDraw(canvasRoot, [
      { x: 60, y: 120 },
      { x: 220, y: 120 },
    ]);

    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    )!;
    const drawnPath = fgSvg.querySelector(':scope > path');
    expect(drawnPath).not.toBeNull();
    expect(readElementOpacity(drawnPath)).toBeCloseTo(0.4, 2);
  });

  it('rotated (/Rotate 90) and cropped (/CropBox) PDFs export cleanly with opacity annotations', async () => {
    const rotatedBytes = await createRotatedPdf(90, 1, { seed: 'rot90-op' });
    const croppedBytes = await createCroppedPdf(
      { x: 36, y: 48, width: 520, height: 740 },
      1,
      { seed: 'crop-op' },
    );

    const items: PageAnnotations['items'] = [
      {
        kind: 'stroke',
        id: 'hl-rot',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.7, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        opacity: 0.4,
        multiply: true,
      },
      {
        kind: 'shape',
        id: 'sh-rot',
        layerId: 'default',
        shapeType: 'slur',
        start: { x: 0.2, y: 0.4 },
        end: { x: 0.6, y: 0.4 },
        color: '#d64545',
        width: 0.004,
        opacity: 0.6,
      },
      {
        kind: 'stamp',
        id: 'sp-rot',
        layerId: 'default',
        stampType: 'fermata',
        position: { x: 0.5, y: 0.6 },
        scale: 1,
        color: '#141416',
        opacity: 0.75,
      },
      {
        kind: 'text',
        id: 'tx-rot',
        layerId: 'default',
        position: { x: 0.2, y: 0.8 },
        text: 'Rotated & Cropped',
        fontSize: 0.023,
        color: '#141416',
        opacity: 0.5,
      },
    ];

    const outRot = await exportAnnotatedPdf(rotatedBytes, [
      makePageAnnotations('rot', 1, items),
    ]);
    expect(new TextDecoder().decode(outRot.slice(0, 5))).toBe('%PDF-');
    expect((await extractPdfExtGStateOpacities(outRot)).some((v) => Math.abs(v - 0.6) < 0.02)).toBe(
      true,
    );

    const outCrop = await exportAnnotatedPdf(croppedBytes, [
      makePageAnnotations('crop', 1, items),
    ]);
    expect(new TextDecoder().decode(outCrop.slice(0, 5))).toBe('%PDF-');
    expect((await extractPdfExtGStateOpacities(outCrop)).some((v) => Math.abs(v - 0.6) < 0.02)).toBe(
      true,
    );
  });
});

describe('Tier 2 — F5: Canvas & PDF Export Opacity Edge Cases', () => {
  it('preserves 0.1 vs 1.0 opacity distinction in both SVG DOM and exported PDF ExtGState', async () => {
    const page = makePageAnnotations('distinct-op', 1, [
      {
        kind: 'stroke',
        id: 'pen-min',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.2 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 0.1,
      },
      {
        kind: 'stroke',
        id: 'pen-max',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.4 },
          { x: 0.5, y: 0.4 },
        ],
        color: '#2563eb',
        width: 0.004,
        opacity: 1.0,
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    const paths = Array.from(
      container.querySelectorAll(
        '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter) > path',
      ),
    );
    expect(paths).toHaveLength(2);
    expect(readElementOpacity(paths[0])).toBeCloseTo(0.1, 2);
    expect(readElementOpacity(paths[1])).toBeCloseTo(1.0, 2);

    const exported = await exportAnnotatedPdf(await createSamplePdfBytes(1), [page]);
    const opacities = await extractPdfExtGStateOpacities(exported);
    expect(opacities.some((v) => Math.abs(v - 0.1) < 0.01)).toBe(true);
  });

  it('renders and exports multiple overlapping annotations across highlighter multiply and foreground layers', async () => {
    const page = makePageAnnotations('overlap', 1, [
      {
        kind: 'stroke',
        id: 'hl-bg',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.2, y: 0.5 },
          { x: 0.8, y: 0.5 },
        ],
        color: '#f7c948',
        width: 0.03,
        opacity: 0.48,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'pen-fg',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.2, y: 0.5 },
          { x: 0.8, y: 0.5 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 0.6,
      },
      {
        kind: 'shape',
        id: 'shape-fg',
        layerId: 'default',
        shapeType: 'oval',
        start: { x: 0.3, y: 0.45 },
        end: { x: 0.7, y: 0.55 },
        color: '#2563eb',
        width: 0.004,
        opacity: 0.5,
      },
      {
        kind: 'stamp',
        id: 'stamp-fg',
        layerId: 'default',
        stampType: 'accent',
        position: { x: 0.5, y: 0.5 },
        scale: 1,
        color: '#141416',
        opacity: 0.7,
      },
      {
        kind: 'text',
        id: 'text-fg',
        layerId: 'default',
        position: { x: 0.4, y: 0.5 },
        text: 'Overlap',
        fontSize: 0.023,
        color: '#141416',
        opacity: 0.8,
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    expect(
      container.querySelectorAll('.notl-sare-annotation-svg--highlighter path'),
    ).toHaveLength(1);
    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    )!;
    expect(fgSvg.querySelectorAll(':scope > path, :scope > ellipse, :scope > g')).toHaveLength(
      4,
    );

    const exported = await exportAnnotatedPdf(await createSamplePdfBytes(1), [page]);
    const reloaded = await PDFDocument.load(exported);
    const extGState = reloaded
      .getPage(0)
      .node.Resources()
      ?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
    expect(extGState).toBeDefined();
    const hasMultiply = extGState!.entries().some(([, ref]) => {
      const dict = reloaded.context.lookupMaybe(ref, PDFDict);
      return dict?.get(PDFName.of('BM'))?.toString() === '/Multiply';
    });
    expect(hasMultiply).toBe(true);
  });

  it('clamps malformed or out-of-range item opacity (-0.5, 2.5, NaN) safely on canvas render and PDF export', async () => {
    const page = makePageAnnotations('clamp-op', 1, [
      {
        kind: 'stroke',
        id: 'hl-nan-op',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.12 },
          { x: 0.4, y: 0.12 },
        ],
        color: '#f7c948',
        width: 0.024,
        opacity: Number.NaN,
        multiply: true,
      },
      {
        kind: 'stroke',
        id: 'neg-pen-op',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.4, y: 0.2 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: -0.5,
      },
      {
        kind: 'stroke',
        id: 'nan-pen-op',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.28 },
          { x: 0.4, y: 0.28 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: Number.NaN,
      },
      {
        kind: 'stroke',
        id: 'high-pen-op',
        layerId: 'default',
        tool: 'pen',
        points: [
          { x: 0.1, y: 0.34 },
          { x: 0.4, y: 0.34 },
        ],
        color: '#d64545',
        width: 0.004,
        opacity: 2.5,
      },
      {
        kind: 'shape',
        id: 'high-line-op',
        layerId: 'default',
        shapeType: 'line',
        start: { x: 0.1, y: 0.42 },
        end: { x: 0.5, y: 0.42 },
        color: '#2563eb',
        width: 0.004,
        opacity: 2.5,
      },
      {
        kind: 'shape',
        id: 'nan-circle-op',
        layerId: 'default',
        shapeType: 'circle',
        start: { x: 0.3, y: 0.52 },
        end: { x: 0.38, y: 0.52 },
        color: '#2563eb',
        width: 0.004,
        opacity: Number.NaN,
      },
      {
        kind: 'shape',
        id: 'neg-oval-op',
        layerId: 'default',
        shapeType: 'oval',
        start: { x: 0.55, y: 0.48 },
        end: { x: 0.75, y: 0.58 },
        color: '#2563eb',
        width: 0.004,
        opacity: -0.5,
      },
      {
        kind: 'stamp',
        id: 'nan-stamp-op',
        layerId: 'default',
        stampType: 'breath',
        position: { x: 0.25, y: 0.68 },
        scale: 1,
        color: '#141416',
        opacity: Number.NaN,
      },
      {
        kind: 'stamp',
        id: 'neg-stamp-op',
        layerId: 'default',
        stampType: 'caesura',
        position: { x: 0.55, y: 0.68 },
        scale: 1,
        color: '#141416',
        opacity: -0.5,
      },
      {
        kind: 'text',
        id: 'nan-text-op',
        layerId: 'default',
        position: { x: 0.2, y: 0.8 },
        text: 'Safe Fallback',
        fontSize: 0.023,
        color: '#141416',
        opacity: Number.NaN,
      },
      {
        kind: 'text',
        id: 'high-text-op',
        layerId: 'default',
        position: { x: 0.55, y: 0.8 },
        text: 'Safe High',
        fontSize: 0.023,
        color: '#141416',
        opacity: 2.5,
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    expect(container.innerHTML).not.toContain('NaN');

    const assertClampedOpacity = (op: number | null, label: string) => {
      expect(op, `${label} opacity should be rendered and finite`).not.toBeNull();
      expect(Number.isFinite(op), `${label} opacity should be finite`).toBe(true);
      expect(op!, `${label} opacity should be >= 0`).toBeGreaterThanOrEqual(0);
      expect(op!, `${label} opacity should be <= 1`).toBeLessThanOrEqual(1);
    };

    const hlPath = container.querySelector('.notl-sare-annotation-svg--highlighter > path');
    assertClampedOpacity(readElementOpacity(hlPath), 'highlighter NaN');

    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)',
    )!;
    const penPaths = Array.from(fgSvg.querySelectorAll(':scope > path'));
    expect(penPaths).toHaveLength(3);
    assertClampedOpacity(readElementOpacity(penPaths[0]), 'pen -0.5');
    assertClampedOpacity(readElementOpacity(penPaths[1]), 'pen NaN');
    assertClampedOpacity(readElementOpacity(penPaths[2]), 'pen 2.5');

    assertClampedOpacity(
      readElementOpacity(fgSvg.querySelector(':scope > line')),
      'shape line 2.5',
    );
    assertClampedOpacity(
      readElementOpacity(fgSvg.querySelector(':scope > circle')),
      'shape circle NaN',
    );
    assertClampedOpacity(
      readElementOpacity(fgSvg.querySelector(':scope > ellipse')),
      'shape oval -0.5',
    );

    const groups = Array.from(fgSvg.querySelectorAll(':scope > g'));
    const stampGroups = groups.filter((g) => !g.querySelector('text'));
    const textGroups = groups.filter((g) => Boolean(g.querySelector('text')));
    expect(stampGroups).toHaveLength(2);
    expect(textGroups).toHaveLength(2);

    assertClampedOpacity(readElementOpacity(stampGroups[0]), 'stamp NaN');
    assertClampedOpacity(readElementOpacity(stampGroups[1]), 'stamp -0.5');
    assertClampedOpacity(
      readElementOpacity(textGroups[0]) ??
        readElementOpacity(textGroups[0].querySelector('text')),
      'text NaN',
    );
    assertClampedOpacity(
      readElementOpacity(textGroups[1]) ??
        readElementOpacity(textGroups[1].querySelector('text')),
      'text 2.5',
    );

    const exported = await exportAnnotatedPdf(await createSamplePdfBytes(1), [page]);
    expect(new TextDecoder().decode(exported.slice(0, 5))).toBe('%PDF-');
    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(1);
    const opacities = await extractPdfExtGStateOpacities(exported);
    expect(opacities.length).toBeGreaterThan(0);
    for (const op of opacities) {
      expect(Number.isFinite(op)).toBe(true);
      expect(op).toBeGreaterThanOrEqual(0);
      expect(op).toBeLessThanOrEqual(1);
    }
  });

  it('exportAnnotatedPdf on a 2-page PDF with empty annotations returns valid PDF bytes', async () => {
    const originalBytes = await createSamplePdfBytes(2, { seed: 'empty-anns' });
    const exported = await exportAnnotatedPdf(originalBytes, [
      makePageAnnotations('empty', 1, []),
      makePageAnnotations('empty', 2, []),
    ]);

    expect(new TextDecoder().decode(exported.slice(0, 5))).toBe('%PDF-');
    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBe(2);
  });

  it('showAllAnnotations = false hides all annotation items regardless of their opacity', () => {
    const page = makePageAnnotations('hidden-all', 1, [
      {
        kind: 'stroke',
        id: 'hl-h',
        layerId: 'default',
        tool: 'highlighter',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.2 },
        ],
        color: '#f7c948',
        width: 0.024,
        opacity: 0.9,
        multiply: true,
      },
      {
        kind: 'text',
        id: 'txt-h',
        layerId: 'default',
        position: { x: 0.2, y: 0.5 },
        text: 'Hidden Note',
        fontSize: 0.023,
        color: '#141416',
        opacity: 1.0,
      },
    ]);

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={true}
        showAllAnnotations={false}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    expect(container.querySelectorAll('.notl-sare-annotation-svg')).toHaveLength(0);
    expect(container.textContent).not.toContain('Hidden Note');
  });

  it('persists annotationPreferences (showAllAnnotations, activeLayerId, toolbarCollapsed), metronomePreferences, and pianoPreferences across <App /> remount', async () => {
    const score = await registerBrowserScore({
      filename: 'r5-tools-anns.pdf',
      title: 'R5 Tools & Annotations',
      pageCount: 2,
    });

    const first = await renderAppReady({ pageCount: 2, waitForText: 'R5 Tools & Annotations' });
    await openFirstScoreIntoAnnotationMode(first.container);

    // 1. Add a second layer (which sets activeLayerId to the new layer) and toggle showAllAnnotations OFF
    fireEvent.click(screen.getByLabelText('Lager'));
    await waitFor(() => {
      expect(screen.getByText('Nytt lager')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Nytt lager'));
    await waitFor(async () => {
      expect((await getSettings()).annotationPreferences.activeLayerId).not.toBe('default');
    });
    const customLayerId = (await getSettings()).annotationPreferences.activeLayerId;

    // Close layers popover and hide all annotations
    fireEvent.click(screen.getByRole('button', { name: 'Lager' }));
    fireEvent.click(screen.getByLabelText('Dölj anteckningar'));
    expect((await getSettings()).annotationPreferences.showAllAnnotations).toBe(false);

    // Collapse annotation toolbar
    fireEvent.click(screen.getByLabelText('Minimera verktygsrad'));
    expect((await getSettings()).annotationPreferences.toolbarCollapsed).toBe(true);
    fireEvent.click(screen.getByText('Klar'));

    // 2. Open Metronome (score has no saved BPM): adjust BPM, time sig, audible, volume, collapsed
    fireEvent.click(screen.getByText('Metronom'));
    const metroPanel = first.container.querySelector('.nl-metronome-overlay') as HTMLElement;
    fireEvent.click(within(metroPanel).getByLabelText('Öka tempo'));
    fireEvent.click(within(metroPanel).getByLabelText('Öka tempo'));
    fireEvent.click(within(metroPanel).getByRole('button', { name: '3/4' }));
    fireEvent.click(within(metroPanel).getByLabelText('Ljud på/av'));
    const metroVolSlider = within(metroPanel).getByLabelText('Volym') as HTMLInputElement;
    fireEvent.change(metroVolSlider, { target: { value: '0.45' } });
    fireEvent.click(within(metroPanel).getByLabelText('Minimera'));

    // 3. Open Piano: shift octave up, enable Hold, adjust volume, collapse
    fireEvent.click(screen.getByText('Startton / Piano'));
    const pianoPanel = first.container.querySelector('.nl-piano-overlay') as HTMLElement;
    fireEvent.click(within(pianoPanel).getByLabelText('Högre oktav'));
    fireEvent.click(within(pianoPanel).getByText('Håll ton / Ackord'));
    const pianoVolSlider = within(pianoPanel).getByLabelText('Volym') as HTMLInputElement;
    fireEvent.change(pianoVolSlider, { target: { value: '0.35' } });
    fireEvent.click(within(pianoPanel).getByLabelText('Minimera'));

    // Unmount flushes any debounced volume slider saves
    first.unmount();

    const persisted = await getSettings();
    expect(persisted.annotationPreferences).toEqual({
      showAllAnnotations: false,
      activeLayerId: customLayerId,
      toolbarCollapsed: true,
    });
    expect(persisted.metronomePreferences).toEqual({
      bpm: 102,
      timeSignature: '3/4',
      audible: true,
      volume: 0.45,
      collapsed: true,
    });
    expect(persisted.pianoPreferences).toEqual({
      startMidi: 48,
      volume: 0.35,
      hold: true,
      collapsed: true,
    });

    // Remount <App /> and verify full UI restoration
    const second = await renderAppReady({ pageCount: 2, waitForText: 'R5 Tools & Annotations' });
    await openFirstScoreIntoAnnotationMode(second.container);

    expect(
      second.container.querySelector('.notl-sare-ann-toolbar--collapsed'),
    ).not.toBeNull();
    fireEvent.click(screen.getByLabelText('Visa verktygsrad'));
    expect(screen.getByLabelText('Visa anteckningar').getAttribute('aria-pressed')).toBe('false');
    expect((await getPageAnnotations(score.id, 1)).layers.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByText('Klar'));

    fireEvent.click(screen.getByText('Metronom'));
    const metroPanel2 = second.container.querySelector('.nl-metronome-overlay') as HTMLElement;
    expect(within(metroPanel2).getByText('102 BPM')).toBeTruthy();
    expect(within(metroPanel2).getByText('Ljud på')).toBeTruthy();
    expect(within(metroPanel2).getByLabelText('Expandera')).toBeTruthy();

    fireEvent.click(screen.getByText('Startton / Piano'));
    const pianoPanel2 = second.container.querySelector('.nl-piano-overlay') as HTMLElement;
    fireEvent.click(within(pianoPanel2).getByLabelText('Expandera'));
    expect(within(pianoPanel2).getByText('C3 – G4')).toBeTruthy();
    expect(
      within(pianoPanel2)
        .getByText('Håll ton / Ackord')
        .closest('button')!
        .getAttribute('aria-pressed'),
    ).toBe('true');

    second.unmount();
  });

  it('persists readerPreferences (zoomScale and halfPageMode) across <App /> reload/remount and resets zoomScale to 1 via Återställ zoom', async () => {
    await registerBrowserScore({
      filename: 'r5-reader-prefs.pdf',
      title: 'R5 Reader Prefs',
      pageCount: 3,
    });

    const first = await renderAppReady({ pageCount: 3, waitForText: 'R5 Reader Prefs' });
    fireEvent.click(first.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(first.container.querySelector('.reader-stage')).not.toBeNull();
      expect(first.container.querySelector('.reader-loading-state')).toBeNull();
    });

    const stage = first.container.querySelector('.reader-stage') as HTMLElement;

    // 1. Zoom in via Ctrl+wheel bursts (~1.76x)
    for (let i = 0; i < 5; i += 1) {
      stage.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -120,
          clientX: 400,
          clientY: 500,
        }),
      );
    }

    // 2. Open HUD and toggle Halvsidesskift ON
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await waitFor(() => {
      expect(screen.getByText('Halvsidesskift')).toBeTruthy();
    });
    const halfBtn1 = screen.getByText('Halvsidesskift').closest('button')!;
    expect(halfBtn1.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(halfBtn1);
    expect(halfBtn1.getAttribute('aria-pressed')).toBe('true');

    // Unmount flushes debounced zoomScale and persists both preferences
    first.unmount();

    const persisted = await getSettings();
    expect(persisted.readerPreferences.zoomScale).toBeCloseTo(Math.pow(1.12, 5), 3);
    expect(persisted.readerPreferences.halfPageMode).toBe(true);

    // Remount <App /> and reopen score -> both zoomScale and halfPageMode are hydrated
    const second = await renderAppReady({ pageCount: 3, waitForText: 'R5 Reader Prefs' });
    fireEvent.click(second.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(second.container.querySelector('.reader-transform-layer')).not.toBeNull();
      expect(second.container.querySelector('.reader-loading-state')).toBeNull();
    });

    const layer = second.container.querySelector('.reader-transform-layer') as HTMLElement;
    expect(layer.style.transform).toContain(
      `scale(${persisted.readerPreferences.zoomScale})`,
    );

    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await waitFor(() => {
      expect(screen.getByText('Halvsidesskift')).toBeTruthy();
    });
    expect(
      screen.getByText('Halvsidesskift').closest('button')!.getAttribute('aria-pressed'),
    ).toBe('true');

    // Clicking Återställ zoom resets scale to 1 and persists zoomScale = 1
    fireEvent.click(screen.getByText(/Återställ zoom/i));
    expect(layer.style.transform).toContain('scale(1)');
    await waitFor(async () => {
      expect((await getSettings()).readerPreferences.zoomScale).toBe(1);
    });

    second.unmount();
  });
});
