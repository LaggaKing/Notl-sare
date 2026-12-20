import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PEN_WIDTH_PRESETS, HIGHLIGHTER_WIDTH_PRESETS } from '../../src/components/annotations/geometry';
import * as tauriApi from '../../src/services/tauriApi';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type PageAnnotations,
  type ReadingMode,
  type ScoreRecord,
} from '../../src/types';
import {
  mockElementRect,
  readAppStylesheets,
  registerBrowserScore,
  renderAppReady,
  type RenderAppReadyResult,
} from './helpers/appHarness';
import {
  advanceGestureTime,
  dispatchPointer,
  dispatchPointerCancel,
  dispatchWheel,
  excessiveTravelTwoFingerTap,
  pinchZoom,
  singleFingerDraw,
  singleFingerTap,
  twoFingerDoubleTap,
  twoFingerTap,
  twoFingerTripleTap,
} from './helpers/gestureDriver';
import { makeFakePdfDoc } from './helpers/pdfFixtures';

const STAGE_WIDTH = 780;
const STAGE_HEIGHT = 1160;
const PAGE_GAP_PX = 14;

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function seedSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await tauriApi.getSettings();
  const next: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...current,
    ...patch,
    annotationToolState: {
      ...DEFAULT_APP_SETTINGS.annotationToolState,
      ...(current.annotationToolState ?? {}),
      ...(patch.annotationToolState ?? {}),
    },
  };
  return tauriApi.saveSettings(next);
}

async function seedPageStroke(
  scoreId: string,
  pageNum: number,
  color = '#d64545',
  tool: 'pen' | 'highlighter' = 'pen',
): Promise<PageAnnotations> {
  return tauriApi.savePageAnnotations({
    scoreId,
    pageNum,
    layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
    items: [
      {
        kind: 'stroke',
        id: `seeded-${pageNum}-${color}`,
        layerId: 'default',
        tool,
        points: [
          { x: 0.2, y: 0.25 },
          { x: 0.35, y: 0.28 },
          { x: 0.5, y: 0.3 },
        ],
        color,
        width: tool === 'highlighter' ? HIGHLIGHTER_WIDTH_PRESETS.m : PEN_WIDTH_PRESETS.m,
        opacity: tool === 'highlighter' ? 0.48 : 1,
        multiply: tool === 'highlighter',
      },
    ],
    updatedAt: '2026-12-01T12:00:00.000Z',
  });
}

function mockPageCanvasRects(container: HTMLElement): void {
  const stage = container.querySelector('.reader-stage');
  if (stage) {
    mockElementRect(stage, { left: 0, top: 0, width: STAGE_WIDTH, height: STAGE_HEIGHT });
  }
  const frames = Array.from(container.querySelectorAll('.reader-crop-frame'));
  frames.forEach((frame, idx) => {
    const style = (frame as HTMLElement).style;
    const w = parseFloat(style.width || '') || 595;
    const h = parseFloat(style.height || '') || 842;
    const top = idx * (h + PAGE_GAP_PX);
    mockElementRect(frame, { left: Math.max(0, (STAGE_WIDTH - w) / 2), top, width: w, height: h });
    const surface = frame.querySelector('.reader-page-surface');
    if (surface) {
      mockElementRect(surface, { left: Math.max(0, (STAGE_WIDTH - w) / 2), top, width: w, height: h });
    }
    const annRoot = frame.querySelector('.notl-sare-annotation-root');
    if (annRoot) {
      mockElementRect(annRoot, { left: Math.max(0, (STAGE_WIDTH - w) / 2), top, width: w, height: h });
    }
  });
}

async function openScoreInApp(options: {
  title?: string;
  filename?: string;
  pageCount?: number;
  lastPage?: number;
  settingsPatch?: Partial<AppSettings>;
}): Promise<{ app: RenderAppReadyResult; score: ScoreRecord; stage: HTMLElement }> {
  if (options.settingsPatch) {
    await seedSettings(options.settingsPatch);
  }
  const pageCount = options.pageCount ?? 3;
  const filename = options.filename ?? 'test-score.pdf';
  const title = options.title ?? 'Teststycke';
  const score = await registerBrowserScore({
    filename,
    title,
    pageCount,
    lastPage: options.lastPage ?? 1,
  });
  const pdfDoc = makeFakePdfDoc(pageCount);
  const app = await renderAppReady({
    pageCount,
    pdfDoc,
    waitForText: title,
  });

  const openButtons = app.container.querySelectorAll('.score-card-open');
  const targetBtn = Array.from(openButtons).find((el) =>
    el.textContent?.includes(title),
  ) as HTMLElement | undefined;
  expect(targetBtn).toBeTruthy();
  fireEvent.click(targetBtn!);

  await waitFor(() => {
    const stage = app.container.querySelector('.reader-stage');
    expect(stage).not.toBeNull();
    expect(app.container.querySelector('.reader-loading-state')).toBeNull();
    expect(app.container.querySelectorAll('.reader-page-canvas').length).toBeGreaterThan(0);
  });

  const stage = app.container.querySelector('.reader-stage') as HTMLElement;
  mockPageCanvasRects(app.container);
  // Trigger a resize-like settle or microtask flush
  await flushAsync();
  mockPageCanvasRects(app.container);

  return { app, score, stage };
}

function getActiveAnnotationRoot(container: HTMLElement, pageIndex = 0): HTMLElement {
  const roots = Array.from(
    container.querySelectorAll('.notl-sare-annotation-root'),
  ) as HTMLElement[];
  const active = roots.find((r) => r.getAttribute('data-annotation-active') === 'true');
  return active ?? roots[pageIndex] ?? (container.querySelector('.reader-stage') as HTMLElement);
}

function getPageFrames(container: HTMLElement): HTMLElement[] {
  const byDataAttr = Array.from(
    container.querySelectorAll('[data-page-num]'),
  ) as HTMLElement[];
  if (byDataAttr.length > 0) return byDataAttr;
  return Array.from(container.querySelectorAll('.reader-crop-frame')) as HTMLElement[];
}

function findScrollContainer(container: HTMLElement, direction: 'vertical' | 'horizontal'): HTMLElement {
  const candidates = Array.from(
    container.querySelectorAll(
      '.reader-scroll-container, .reader-continuous-container, .reader-scroll-viewport, .reader-stage',
    ),
  ) as HTMLElement[];
  for (const el of candidates) {
    if (el.classList.contains('reader-stage')) continue;
    return el;
  }
  const allDivs = Array.from(container.querySelectorAll('.reader-root *')) as HTMLElement[];
  for (const el of allDivs) {
    const cls = el.className || '';
    if (
      typeof cls === 'string' &&
      (cls.includes('scroll') || cls.includes('continuous')) &&
      !cls.includes('hud')
    ) {
      return el;
    }
    const style = window.getComputedStyle(el);
    if (
      (direction === 'vertical' && (style.overflowY === 'auto' || style.overflowY === 'scroll')) ||
      (direction === 'horizontal' && (style.overflowX === 'auto' || style.overflowX === 'scroll'))
    ) {
      return el;
    }
  }
  return container.querySelector('.reader-stage') as HTMLElement;
}

function installScrollMetrics(
  scrollEl: HTMLElement,
  container: HTMLElement,
  direction: 'vertical' | 'horizontal',
): { getScrollTop: () => number; getScrollLeft: () => number; maxScroll: number } {
  const clientWidth = STAGE_WIDTH;
  const clientHeight = STAGE_HEIGHT;
  let currentScrollTop = 0;
  let currentScrollLeft = 0;

  const getTotals = () => {
    const frames = getPageFrames(container);
    const frameSizes = frames.map((f) => ({
      w: parseFloat(f.style.width || '') || 595,
      h: parseFloat(f.style.height || '') || 842,
    }));
    const gap = Math.max(0, frames.length - 1) * PAGE_GAP_PX;
    const totalW =
      direction === 'horizontal'
        ? Math.max(clientWidth, frameSizes.reduce((sum, s) => sum + s.w, 0) + gap)
        : Math.max(clientWidth, frameSizes.reduce((max, s) => Math.max(max, s.w), 0));
    const totalH =
      direction === 'vertical'
        ? Math.max(clientHeight, frameSizes.reduce((sum, s) => sum + s.h, 0) + gap)
        : Math.max(clientHeight, frameSizes.reduce((max, s) => Math.max(max, s.h), 0));
    return { frames, frameSizes, totalW, totalH };
  };

  const getLiveFrameRect = (targetFrame: HTMLElement) => {
    const { frames, frameSizes, totalW, totalH } = getTotals();
    let offsetX = 0;
    let offsetY = 0;
    for (let idx = 0; idx < frames.length; idx += 1) {
      const { w, h } = frameSizes[idx];
      const left =
        direction === 'horizontal'
          ? offsetX - currentScrollLeft
          : Math.max(0, (totalW - w) / 2) - currentScrollLeft;
      const top =
        direction === 'vertical'
          ? offsetY - currentScrollTop
          : Math.max(0, (totalH - h) / 2) - currentScrollTop;
      if (frames[idx] === targetFrame) {
        return {
          left,
          top,
          width: w,
          height: h,
          right: left + w,
          bottom: top + h,
          x: left,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      }
      offsetX += w + PAGE_GAP_PX;
      offsetY += h + PAGE_GAP_PX;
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
    } as DOMRect;
  };

  const updateFrameRects = () => {
    const { frames } = getTotals();
    frames.forEach((frame) => {
      Object.defineProperty(frame, 'getBoundingClientRect', {
        configurable: true,
        value: () => getLiveFrameRect(frame),
      });
      const surface = frame.querySelector('.reader-page-surface');
      if (surface) {
        Object.defineProperty(surface, 'getBoundingClientRect', {
          configurable: true,
          value: () => getLiveFrameRect(frame),
        });
      }
      const annRoot = frame.querySelector('.notl-sare-annotation-root');
      if (annRoot) {
        Object.defineProperty(annRoot, 'getBoundingClientRect', {
          configurable: true,
          value: () => getLiveFrameRect(frame),
        });
      }
    });
  };

  Object.defineProperty(scrollEl, 'clientWidth', { configurable: true, get: () => clientWidth });
  Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, get: () => clientHeight });
  Object.defineProperty(scrollEl, 'scrollWidth', {
    configurable: true,
    get: () => getTotals().totalW,
  });
  Object.defineProperty(scrollEl, 'scrollHeight', {
    configurable: true,
    get: () => getTotals().totalH,
  });
  Object.defineProperty(scrollEl, 'scrollTop', {
    configurable: true,
    get: () => currentScrollTop,
    set: (val: number) => {
      const maxTop = Math.max(0, getTotals().totalH - clientHeight);
      currentScrollTop = Math.max(0, Math.min(maxTop, Number(val) || 0));
    },
  });
  Object.defineProperty(scrollEl, 'scrollLeft', {
    configurable: true,
    get: () => currentScrollLeft,
    set: (val: number) => {
      const maxLeft = Math.max(0, getTotals().totalW - clientWidth);
      currentScrollLeft = Math.max(0, Math.min(maxLeft, Number(val) || 0));
    },
  });
  Object.defineProperty(scrollEl, 'scrollTo', {
    configurable: true,
    value: (arg1: ScrollToOptions | number, arg2?: number) => {
      const { totalW, totalH } = getTotals();
      if (typeof arg1 === 'number') {
        currentScrollLeft = Math.max(0, Math.min(Math.max(0, totalW - clientWidth), arg1));
        currentScrollTop = Math.max(
          0,
          Math.min(Math.max(0, totalH - clientHeight), arg2 ?? currentScrollTop),
        );
      } else if (arg1 && typeof arg1 === 'object') {
        if (typeof arg1.left === 'number') {
          currentScrollLeft = Math.max(0, Math.min(Math.max(0, totalW - clientWidth), arg1.left));
        }
        if (typeof arg1.top === 'number') {
          currentScrollTop = Math.max(0, Math.min(Math.max(0, totalH - clientHeight), arg1.top));
        }
      }
    },
  });
  mockElementRect(scrollEl, { left: 0, top: 0, width: clientWidth, height: clientHeight });
  updateFrameRects();

  const initialTotals = getTotals();
  return {
    getScrollTop: () => currentScrollTop,
    getScrollLeft: () => currentScrollLeft,
    maxScroll:
      direction === 'vertical'
        ? Math.max(0, initialTotals.totalH - clientHeight)
        : Math.max(0, initialTotals.totalW - clientWidth),
  };
}

function parseTransformScale(transformLayer: Element | null): number {
  if (!transformLayer) return 1;
  const styleTransform = (transformLayer as HTMLElement).style.transform || '';
  const match = /scale\(([^)]+)\)/.exec(styleTransform);
  if (!match) return 1;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : 1;
}

function getZoomScaleFromDom(container: HTMLElement): number {
  const layerScale = parseTransformScale(container.querySelector('.reader-transform-layer'));
  if (layerScale !== 1) return layerScale;
  const zoomedEl = container.querySelector('[data-zoom-scale]');
  if (zoomedEl) {
    const val = Number(zoomedEl.getAttribute('data-zoom-scale'));
    if (Number.isFinite(val)) return val;
  }
  return 1;
}

function openHudByTap(stage: HTMLElement): void {
  singleFingerTap(stage, { x: STAGE_WIDTH / 2, y: STAGE_HEIGHT / 2 });
}

describe('Tier 1 — F6: 2-Finger Double/Triple-Tap Gestures', () => {
  it('1. from reading mode with twoFingerGesturesEnabled, 2-finger double-tap opens annotation mode with Pen selected and saved pen settings', async () => {
    const { app, score, stage } = await openScoreInApp({
      title: 'Gestik Penna',
      settingsPatch: {
        twoFingerGesturesEnabled: true,
        annotationToolState: {
          ...DEFAULT_APP_SETTINGS.annotationToolState,
          tool: 'highlighter',
          penColor: '#2563eb',
          penSize: 'l',
          penOpacity: 0.72,
          highlighterColor: '#38bdf8',
          highlighterSize: 's',
          highlighterOpacity: 0.35,
        },
      },
    });

    expect(screen.queryByRole('toolbar')).toBeNull();

    vi.useFakeTimers();
    twoFingerDoubleTap(stage, { staggerMs: 12, holdMs: 30, interTapMs: 100, settleMs: 400 });
    await flushAsync();

    const toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    const penBtn = within(toolbar!).getByLabelText('Penna');
    const hlBtn = within(toolbar!).getByLabelText('Stämmarkering');
    expect(penBtn.getAttribute('aria-pressed')).toBe('true');
    expect(hlBtn.getAttribute('aria-pressed')).toBe('false');

    // Saved pen color (#2563eb = Blå) and size (L) must be hydrated
    expect(within(toolbar!).getByLabelText('Blå').getAttribute('aria-pressed')).toBe('true');
    expect(within(toolbar!).getByLabelText('L').getAttribute('aria-pressed')).toBe('true');

    // Drawing with the opened pen uses saved pen color, size, and opacity
    const canvasRoot = getActiveAnnotationRoot(app.container);
    mockPageCanvasRects(app.container);
    singleFingerDraw(canvasRoot, [
      { x: 180, y: 260 },
      { x: 240, y: 280 },
      { x: 300, y: 310 },
    ]);
    await flushAsync();

    vi.useRealTimers();
    const savedAnns = await tauriApi.getScoreAnnotations(score.id);
    const strokes = savedAnns.flatMap((p) => p.items).filter((i) => i.kind === 'stroke');
    expect(strokes.length).toBe(1);
    const penStroke = strokes[0];
    if (penStroke.kind === 'stroke') {
      expect(penStroke.tool).toBe('pen');
      expect(penStroke.color.toLowerCase()).toBe('#2563eb');
      expect(penStroke.width).toBeCloseTo(PEN_WIDTH_PRESETS.l, 4);
      expect(penStroke.opacity).toBeCloseTo(0.72, 2);
    }
  });

  it('2. from reading mode, 2-finger triple-tap opens annotation mode with Highlighter selected and saved highlighter settings', async () => {
    const { app, score, stage } = await openScoreInApp({
      title: 'Gestik Highlighter',
      settingsPatch: {
        twoFingerGesturesEnabled: true,
        annotationToolState: {
          ...DEFAULT_APP_SETTINGS.annotationToolState,
          tool: 'pen',
          highlighterColor: '#38bdf8',
          highlighterSize: 's',
          highlighterOpacity: 0.36,
          penColor: '#141416',
          penSize: 'm',
          penOpacity: 1,
        },
      },
    });

    vi.useFakeTimers();
    twoFingerTripleTap(stage, { staggerMs: 10, holdMs: 25, interTapMs: 95, settleMs: 400 });
    await flushAsync();

    const toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');
    expect(within(toolbar!).getByLabelText('Penna').getAttribute('aria-pressed')).toBe('false');
    expect(within(toolbar!).getByLabelText('Himmelsblå').getAttribute('aria-pressed')).toBe('true');
    expect(within(toolbar!).getByLabelText('S').getAttribute('aria-pressed')).toBe('true');

    const canvasRoot = getActiveAnnotationRoot(app.container);
    mockPageCanvasRects(app.container);
    singleFingerDraw(canvasRoot, [
      { x: 180, y: 300 },
      { x: 260, y: 305 },
      { x: 340, y: 310 },
    ]);
    await flushAsync();

    vi.useRealTimers();
    const savedAnns = await tauriApi.getScoreAnnotations(score.id);
    const strokes = savedAnns.flatMap((p) => p.items).filter((i) => i.kind === 'stroke');
    expect(strokes.length).toBe(1);
    const hlStroke = strokes[0];
    if (hlStroke.kind === 'stroke') {
      expect(hlStroke.tool).toBe('highlighter');
      expect(hlStroke.color.toLowerCase()).toBe('#38bdf8');
      expect(hlStroke.width).toBeCloseTo(HIGHLIGHTER_WIDTH_PRESETS.s, 4);
      expect(hlStroke.opacity).toBeCloseTo(0.36, 2);
    }
  });

  it('3. in annotation mode, 2-finger double-tap switches Highlighter to Pen and 2-finger triple-tap switches Pen to Highlighter', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Gestik Växla Verktyg',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    // Open annotation mode via HUD (starts with Highlighter)
    openHudByTap(stage);
    fireEvent.click(screen.getByText('Anteckna'));
    await flushAsync();

    let toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');

    vi.useFakeTimers();
    const canvasRoot = getActiveAnnotationRoot(app.container);
    twoFingerDoubleTap(canvasRoot, { settleMs: 400 });
    await flushAsync();

    toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
    expect(within(toolbar!).getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('false');

    twoFingerTripleTap(getActiveAnnotationRoot(app.container), { settleMs: 400 });
    await flushAsync();

    toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');
    expect(within(toolbar!).getByLabelText('Penna').getAttribute('aria-pressed')).toBe('false');
  });

  it('4. in annotation mode with Pen active, 2-finger double-tap exits annotation mode back to reading mode', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Gestik Stäng Penna',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    vi.useFakeTimers();
    twoFingerDoubleTap(stage, { settleMs: 400 });
    await flushAsync();

    const toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');

    twoFingerDoubleTap(getActiveAnnotationRoot(app.container), { settleMs: 400 });
    await flushAsync();

    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(
      app.container.querySelector('.notl-sare-annotation-root[data-annotation-active="true"]'),
    ).toBeNull();
  });

  it('5. in annotation mode with Highlighter active, 2-finger triple-tap exits annotation mode back to reading mode', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Gestik Stäng Highlighter',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    vi.useFakeTimers();
    twoFingerTripleTap(stage, { settleMs: 400 });
    await flushAsync();

    const toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');

    twoFingerTripleTap(getActiveAnnotationRoot(app.container), { settleMs: 400 });
    await flushAsync();

    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(
      app.container.querySelector('.notl-sare-annotation-root[data-annotation-active="true"]'),
    ).toBeNull();
  });

  it('6. when twoFingerGesturesEnabled is toggled off in Settings, 2-finger double-tap and triple-tap do not open, switch, or close annotation mode', async () => {
    await registerBrowserScore({
      filename: 'gestik-av.pdf',
      title: 'Gestik Avstängd',
      pageCount: 2,
    });
    const app = await renderAppReady({ pageCount: 2, waitForText: 'Gestik Avstängd' });

    // Toggle 2-finger gestures OFF via SettingsModal UI
    fireEvent.click(screen.getByLabelText('Inställningar'));
    const gestureSwitch = screen.getByRole('switch', { name: /2-fingersgester/i });
    expect(gestureSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(gestureSwitch);
    expect(gestureSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByLabelText('Stäng'));

    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
      expect(app.container.querySelector('.reader-loading-state')).toBeNull();
    });
    const stage = app.container.querySelector('.reader-stage') as HTMLElement;
    mockPageCanvasRects(app.container);

    vi.useFakeTimers();
    twoFingerDoubleTap(stage, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    twoFingerTripleTap(stage, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    // Open annotation mode manually via HUD and select Pen
    vi.useRealTimers();
    openHudByTap(stage);
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeNull());
    fireEvent.click(screen.getByLabelText('Penna'));
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');

    vi.useFakeTimers();
    const canvasRoot = getActiveAnnotationRoot(app.container);
    // Triple-tap must NOT switch to Highlighter
    twoFingerTripleTap(canvasRoot, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).not.toBeNull();
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');

    // Double-tap must NOT exit annotation mode
    twoFingerDoubleTap(canvasRoot, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).not.toBeNull();
  });
});

describe('Tier 2 — F6: 2-Finger Gesture Boundary & Corner Cases', () => {
  it('1. disambiguates double-tap and triple-tap cleanly without flickering through Pen before Highlighter activates', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Disambiguering',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    const observedStates: string[] = [];
    const observer = new MutationObserver(() => {
      const tb = app.container.querySelector('[role="toolbar"]');
      if (tb) {
        const penPressed = tb.querySelector('[aria-label="Penna"]')?.getAttribute('aria-pressed');
        const hlPressed = tb
          .querySelector('[aria-label="Stämmarkering"]')
          ?.getAttribute('aria-pressed');
        observedStates.push(`pen=${penPressed},hl=${hlPressed}`);
      }
    });
    observer.observe(app.container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed'],
    });

    vi.useFakeTimers();

    // Perform 2 taps WITHOUT advancing past disambiguation window
    twoFingerDoubleTap(stage, { interTapMs: 95, settleMs: 0 });
    await flushAsync();
    // Immediately after 2nd tap, double-tap MUST wait for triple-tap disambiguation window
    expect(screen.queryByRole('toolbar')).toBeNull();

    // Perform 3rd tap within disambiguation window
    advanceGestureTime(95);
    twoFingerTap(stage, { settleMs: 400 });
    await flushAsync();

    observer.disconnect();

    const toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');
    // Pen must NEVER have flashed active prior to Highlighter
    expect(observedStates.some((s) => s.includes('pen=true'))).toBe(false);

    // Exit annotation mode via triple-tap, then verify 2-tap fires AFTER disambiguation window expires
    twoFingerTripleTap(getActiveAnnotationRoot(app.container), { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    twoFingerDoubleTap(stage, { interTapMs: 95, settleMs: 0 });
    await flushAsync();
    advanceGestureTime(20);
    expect(screen.queryByRole('toolbar')).toBeNull();

    advanceGestureTime(400);
    await flushAsync();
    expect(screen.queryByRole('toolbar')).not.toBeNull();
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
  });

  it('2. pinch-zoom gesture zooms without triggering double or triple-tap annotation toggle', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Nypzoom Kollision',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    vi.useFakeTimers();
    pinchZoom(stage, { startDistance: 80, endDistance: 220, steps: 6, stepMs: 16 });
    advanceGestureTime(90);
    pinchZoom(stage, { startDistance: 100, endDistance: 240, steps: 6, stepMs: 16 });
    advanceGestureTime(450);
    await flushAsync();

    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(getZoomScaleFromDom(app.container)).toBeGreaterThan(1.05);
  });

  it('3. excessive pointer travel and long-press duration do not trigger 2-finger tap gestures', async () => {
    const { stage } = await openScoreInApp({
      title: 'Förflyttning & Långtryck',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    vi.useFakeTimers();

    // Excessive pointer travel across 2 rapid 2-finger gestures
    excessiveTravelTwoFingerTap(stage, { deltaX: 55, deltaY: 55, steps: 4, stepMs: 16 });
    advanceGestureTime(90);
    excessiveTravelTwoFingerTap(stage, { deltaX: -55, deltaY: 55, steps: 4, stepMs: 16 });
    advanceGestureTime(450);
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    // Long press (> tap duration threshold) across 2 gestures
    twoFingerTap(stage, { holdMs: 650, settleMs: 0 });
    advanceGestureTime(90);
    twoFingerTap(stage, { holdMs: 650, settleMs: 450 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('4. stray-dot protection: staggered pointer-1 landing before pointer-2 during 2-finger tap commits zero stray dots, strokes, stamps, shapes, or erasures', async () => {
    const score = await registerBrowserScore({
      filename: 'stray-dot.pdf',
      title: 'Stray Dot Skydd',
      pageCount: 2,
    });
    await seedPageStroke(score.id, 1, '#d64545', 'pen');

    const pdfDoc = makeFakePdfDoc(2);
    const app = await renderAppReady({ pageCount: 2, pdfDoc, waitForText: 'Stray Dot Skydd' });
    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
      expect(app.container.querySelector('.reader-loading-state')).toBeNull();
    });

    const stage = app.container.querySelector('.reader-stage') as HTMLElement;
    mockPageCanvasRects(app.container);
    openHudByTap(stage);
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeNull());
    mockPageCanvasRects(app.container);

    vi.useFakeTimers();

    // Test 2-finger gestures with staggered pointer-1 across Highlighter, Pen, Shape, Stamp, Eraser, and Text
    const toolsToVerify: Array<{
      label: string;
      gesture: 'double' | 'triple';
      expectedAfterLabel: 'Penna' | 'Stämmarkering';
    }> = [
      { label: 'Stämmarkering', gesture: 'double', expectedAfterLabel: 'Penna' },
      { label: 'Penna', gesture: 'triple', expectedAfterLabel: 'Stämmarkering' },
      { label: 'Former', gesture: 'double', expectedAfterLabel: 'Penna' },
      { label: 'Stämplar', gesture: 'double', expectedAfterLabel: 'Penna' },
      { label: 'Suddgummi', gesture: 'triple', expectedAfterLabel: 'Stämmarkering' },
      { label: 'Text', gesture: 'double', expectedAfterLabel: 'Penna' },
    ];

    // Place fingers directly over the seeded stroke coordinates (0.2..0.5 x, 0.25..0.3 y)
    const p1 = { x: 240, y: 240 };
    const p2 = { x: 310, y: 240 };

    for (const entry of toolsToVerify) {
      fireEvent.click(screen.getByLabelText(entry.label));
      // Selecting 'Stämplar' opens <StampPalette /> (role="dialog"); dismiss it cleanly before gesturing
      const openDialog = document.querySelector('[role="dialog"]');
      if (openDialog) {
        const closeBtn = within(openDialog as HTMLElement).getByLabelText(/stäng|close/i);
        fireEvent.click(closeBtn);
        expect(document.querySelector('[role="dialog"]')).toBeNull();
      }
      expect(screen.getByLabelText(entry.label).getAttribute('aria-pressed')).toBe('true');

      const canvasRoot = getActiveAnnotationRoot(app.container);
      if (entry.gesture === 'double') {
        twoFingerDoubleTap(canvasRoot, {
          pointer1: p1,
          pointer2: p2,
          staggerMs: 22,
          holdMs: 25,
          interTapMs: 95,
          settleMs: 400,
        });
      } else {
        twoFingerTripleTap(canvasRoot, {
          pointer1: p1,
          pointer2: p2,
          staggerMs: 22,
          holdMs: 25,
          interTapMs: 95,
          settleMs: 400,
        });
      }
      await flushAsync();

      expect(app.container.querySelector('.notl-sare-text-popover')).toBeNull();
      const toolbarAfter = screen.queryByRole('toolbar');
      expect(toolbarAfter).not.toBeNull();
      expect(
        within(toolbarAfter!).getByLabelText(entry.expectedAfterLabel).getAttribute('aria-pressed'),
      ).toBe('true');
    }

    // With Penna active from the last transition, staggered 2-finger double-tap exits annotation mode cleanly
    twoFingerDoubleTap(getActiveAnnotationRoot(app.container), {
      pointer1: p1,
      pointer2: p2,
      staggerMs: 22,
      holdMs: 25,
      interTapMs: 95,
      settleMs: 400,
    });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(
      app.container.querySelector('.notl-sare-annotation-root[data-annotation-active="true"]'),
    ).toBeNull();
    expect(app.container.querySelector('.notl-sare-text-popover')).toBeNull();

    vi.useRealTimers();
    const afterAnns = await tauriApi.getScoreAnnotations(score.id);
    const page1Items = afterAnns.find((p) => p.pageNum === 1)?.items ?? [];
    expect(page1Items.length).toBe(1);
    expect(page1Items[0].id).toBe('seeded-1-#d64545');
  });

  it('5. single-finger double/triple-tap, 3-finger touch, and pointercancel interruption do not misfire as 2-finger gestures', async () => {
    const { stage } = await openScoreInApp({
      title: 'Felsäkra Pekhändelser',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    vi.useFakeTimers();

    // Single-finger triple-tap must NOT open annotation mode
    singleFingerTap(stage, { x: 350, y: 400 });
    advanceGestureTime(90);
    singleFingerTap(stage, { x: 350, y: 400 });
    advanceGestureTime(90);
    singleFingerTap(stage, { x: 350, y: 400 });
    advanceGestureTime(400);
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    // 3-finger double-tap must NOT open annotation mode
    const doThreeFingerTap = () => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 160, clientY: 260 });
      dispatchPointer(stage, 'pointerdown', { pointerId: 2, isPrimary: false, clientX: 220, clientY: 260 });
      dispatchPointer(stage, 'pointerdown', { pointerId: 3, isPrimary: false, clientX: 280, clientY: 260 });
      advanceGestureTime(30);
      dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 160, clientY: 260 });
      dispatchPointer(stage, 'pointerup', { pointerId: 2, isPrimary: false, clientX: 220, clientY: 260 });
      dispatchPointer(stage, 'pointerup', { pointerId: 3, isPrimary: false, clientX: 280, clientY: 260 });
    };
    doThreeFingerTap();
    advanceGestureTime(95);
    doThreeFingerTap();
    advanceGestureTime(400);
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    // 2-finger tap followed by pointercancel interruption must NOT trigger
    twoFingerTap(stage, { settleMs: 0 });
    advanceGestureTime(95);
    dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 180, clientY: 260 });
    dispatchPointer(stage, 'pointerdown', { pointerId: 2, isPrimary: false, clientX: 240, clientY: 260 });
    dispatchPointerCancel(stage, [1, 2]);
    advanceGestureTime(400);
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    // Subsequent valid 2-finger double-tap still works cleanly
    twoFingerDoubleTap(stage, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).not.toBeNull();
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
  });

  it('6. rapid gesture sequence (double-tap open Pen -> triple-tap switch Highlighter -> triple-tap close) leaves clean state and 0 stray strokes', async () => {
    const { app, score, stage } = await openScoreInApp({
      title: 'Snabb Sekvens',
      settingsPatch: { twoFingerGesturesEnabled: true },
    });

    vi.useFakeTimers();

    // 1. Open Pen
    twoFingerDoubleTap(stage, { interTapMs: 90, settleMs: 400 });
    await flushAsync();
    expect(screen.getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');

    // 2. Switch to Highlighter
    twoFingerTripleTap(getActiveAnnotationRoot(app.container), { interTapMs: 90, settleMs: 400 });
    await flushAsync();
    expect(screen.getByLabelText('Stämmarkering').getAttribute('aria-pressed')).toBe('true');

    // 3. Exit annotation mode
    twoFingerTripleTap(getActiveAnnotationRoot(app.container), { interTapMs: 90, settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();

    vi.useRealTimers();
    const anns = await tauriApi.getScoreAnnotations(score.id);
    const allItems = anns.flatMap((p) => p.items);
    expect(allItems.length).toBe(0);
    expect(app.container.querySelectorAll('.notl-sare-annotation-svg path').length).toBe(0);
  });
});

describe('Tier 1 — F7: Continuous Vertical & Horizontal Scroll Modes', () => {
  it('1. Vertikal skroll renders all pages 1..N in a continuous vertical flow container with small page gap and full-page centered sizing matching page mode', async () => {
    // Measure page-by-page fitted frame dimensions first
    const pageModeRun = await openScoreInApp({
      title: 'Sidstorlek Referens',
      filename: 'ref-size.pdf',
      pageCount: 3,
      settingsPatch: { readingMode: 'page' },
    });
    const refFrames = getPageFrames(pageModeRun.app.container);
    expect(refFrames.length).toBe(1);
    const refW = parseFloat(refFrames[0].style.width || '') || refFrames[0].getBoundingClientRect().width;
    const refH = parseFloat(refFrames[0].style.height || '') || refFrames[0].getBoundingClientRect().height;
    expect(refW).toBeGreaterThan(200);
    expect(refH).toBeGreaterThan(200);
    pageModeRun.app.unmount();

    // Open in Vertikal skroll
    const verticalRun = await openScoreInApp({
      title: 'Vertikal Skroll Test',
      filename: 'vertical-test.pdf',
      pageCount: 3,
      settingsPatch: { readingMode: 'vertical' },
    });

    const pages = getPageFrames(verticalRun.app.container);
    expect(pages.length).toBe(3);

    // Every page frame matches full-page fitted sizing from page mode
    for (const p of pages) {
      const w = parseFloat(p.style.width || '') || p.getBoundingClientRect().width;
      const h = parseFloat(p.style.height || '') || p.getBoundingClientRect().height;
      expect(Math.abs(w - refW)).toBeLessThanOrEqual(2);
      expect(Math.abs(h - refH)).toBeLessThanOrEqual(2);
    }

    // Verify vertical flow layout on the actual page-flow parent & small page gap (8px..24px)
    const flowParent = pages[0].parentElement as HTMLElement;
    const flowStyle = window.getComputedStyle(flowParent);
    const flexDir = flowParent.style.flexDirection || flowStyle.flexDirection;
    expect(flexDir).toBe('column');
    const rawGap = flowParent.style.gap || flowParent.style.rowGap || flowStyle.gap || flowStyle.rowGap;
    if (rawGap && /^\d+px$/i.test(rawGap.trim())) {
      const gapVal = parseFloat(rawGap);
      expect(gapVal).toBeGreaterThanOrEqual(8);
      expect(gapVal).toBeLessThanOrEqual(24);
    } else {
      const { readerCss } = readAppStylesheets();
      expect(readerCss).toMatch(
        /\.reader-[^{}]*(scroll|continuous|flow)[^{}]*\{[^}]*(?:gap|row-gap|column-gap)\s*:\s*(?:[^;}]*(?:px|rem|em)|var\([^)]+\))/is,
      );
    }
    const scrollContainer = findScrollContainer(verticalRun.app.container, 'vertical');
    expect(scrollContainer).toBeTruthy();
  });

  it('2. Horisontell skroll renders all pages 1..N in a continuous horizontal flow container with small page gap', async () => {
    const { app } = await openScoreInApp({
      title: 'Horisontell Skroll Test',
      pageCount: 4,
      settingsPatch: { readingMode: 'horizontal' },
    });

    const pages = getPageFrames(app.container);
    expect(pages.length).toBe(4);

    const flowParent = pages[0].parentElement as HTMLElement;
    const flowStyle = window.getComputedStyle(flowParent);
    const flexDir = flowParent.style.flexDirection || flowStyle.flexDirection;
    expect(flexDir).toBe('row');
    const rawGap = flowParent.style.gap || flowParent.style.columnGap || flowStyle.gap || flowStyle.columnGap;
    if (rawGap && /^\d+px$/i.test(rawGap.trim())) {
      const gapVal = parseFloat(rawGap);
      expect(gapVal).toBeGreaterThanOrEqual(8);
      expect(gapVal).toBeLessThanOrEqual(24);
    } else {
      const { readerCss } = readAppStylesheets();
      expect(readerCss).toMatch(
        /\.reader-[^{}]*(scroll|continuous|flow)[^{}]*\{[^}]*(?:gap|row-gap|column-gap)\s*:\s*(?:[^;}]*(?:px|rem|em)|var\([^)]+\))/is,
      );
    }
    const scrollContainer = findScrollContainer(app.container, 'horizontal');
    expect(scrollContainer).toBeTruthy();
  });

  it('3. standard vertical mouse wheel (deltaY without ctrlKey) in Horisontell skroll translates into horizontal scrolling (scrollLeft updates)', async () => {
    const { app } = await openScoreInApp({
      title: 'Hjul Horisontell',
      pageCount: 4,
      settingsPatch: { readingMode: 'horizontal' },
    });

    const scrollContainer = findScrollContainer(app.container, 'horizontal');
    const metrics = installScrollMetrics(scrollContainer, app.container, 'horizontal');
    expect(metrics.getScrollLeft()).toBe(0);

    dispatchWheel(scrollContainer, { deltaY: 260, deltaX: 0, ctrlKey: false });
    await flushAsync();

    expect(metrics.getScrollLeft()).toBeGreaterThan(0);
    expect(getZoomScaleFromDom(app.container)).toBeLessThanOrEqual(1.02);

    const afterForward = metrics.getScrollLeft();
    dispatchWheel(scrollContainer, { deltaY: -120, deltaX: 0, ctrlKey: false });
    await flushAsync();
    expect(metrics.getScrollLeft()).toBeLessThan(afterForward);
  });

  it('4. in both vertical and horizontal scroll modes, half-page turn & left/right edge tap zones do not turn pages while single tap toggles HUD visibility', async () => {
    for (const mode of ['vertical', 'horizontal'] as ReadingMode[]) {
      const { app, stage } = await openScoreInApp({
        title: `Ingen Halvsida ${mode}`,
        filename: `no-half-${mode}.pdf`,
        pageCount: 3,
        settingsPatch: {
          readingMode: mode,
          tapZonesEnabled: true,
          halfPageModeDefault: true,
        },
      });

      // Left edge tap (< 25%) must NOT turn page; toggles HUD instead
      singleFingerTap(stage, { x: 30, y: 400 });
      await flushAsync();
      expect(app.container.querySelector('.reader-half-split')).toBeNull();
      expect(screen.queryByText('Sida 1 av 3')).not.toBeNull();

      // Close HUD with center tap
      singleFingerTap(stage, { x: STAGE_WIDTH / 2, y: 400 });
      await flushAsync();
      expect(screen.queryByText('Sida 1 av 3')).toBeNull();

      // Right edge tap (> 75%) must NOT enter half-page split or advance to page 2
      singleFingerTap(stage, { x: STAGE_WIDTH - 30, y: 400 });
      await flushAsync();
      expect(app.container.querySelector('.reader-half-split')).toBeNull();
      expect(screen.queryByText('Sida 1 av 3')).not.toBeNull();

      app.unmount();
    }
  });

  it('5. page indicator, HUD scrubber slider jump, bookmarks jump, and debounced lastPage persistence work in scroll mode', async () => {
    const score = await registerBrowserScore({
      filename: 'nav-scroll.pdf',
      title: 'Navigering Skroll',
      pageCount: 4,
      lastPage: 1,
    });
    await tauriApi.upsertBookmark({
      scoreId: score.id,
      pageNum: 4,
      label: 'Final',
    });
    await seedSettings({ readingMode: 'vertical' });

    const pdfDoc = makeFakePdfDoc(4);
    const app = await renderAppReady({ pageCount: 4, pdfDoc, waitForText: 'Navigering Skroll' });
    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
      expect(app.container.querySelector('.reader-loading-state')).toBeNull();
    });

    const stage = app.container.querySelector('.reader-stage') as HTMLElement;
    mockPageCanvasRects(app.container);
    const scrollContainer = findScrollContainer(app.container, 'vertical');
    installScrollMetrics(scrollContainer, app.container, 'vertical');

    // Open HUD and verify page indicator
    openHudByTap(stage);
    expect(screen.getByText('Sida 1 av 4')).toBeTruthy();

    // Scrubber slider jump to page 3
    const scrubber = screen.getByLabelText('Sidväljare') as HTMLInputElement;
    fireEvent.change(scrubber, { target: { value: '3' } });
    await flushAsync();
    expect(screen.getByText('Sida 3 av 4')).toBeTruthy();

    // Bookmark jump to page 4
    fireEvent.click(screen.getByLabelText('Bokmärken'));
    await waitFor(() => expect(screen.getByText('Final')).toBeTruthy());
    fireEvent.click(screen.getByText('Final'));
    await flushAsync();
    expect(screen.getByText('Sida 4 av 4')).toBeTruthy();

    // Scroll to page 2 and verify debounced lastPage persistence
    vi.useFakeTimers();
    const frames = getPageFrames(app.container);
    const frameH = parseFloat(frames[0].style.height || '') || 842;
    scrollContainer.scrollTop = frameH + PAGE_GAP_PX + 120;
    fireEvent.scroll(scrollContainer);
    await flushAsync();

    expect(screen.getByText('Sida 2 av 4')).toBeTruthy();
    advanceGestureTime(800);
    await flushAsync();

    vi.useRealTimers();
    const updatedScores = await tauriApi.listScores();
    const persisted = updatedScores.find((s) => s.id === score.id);
    expect(persisted?.lastPage).toBe(2);
  });

  it('6. multi-page annotations render and save across pages in scroll mode, and ReaderHud has no scroll-mode toggle button', async () => {
    const score = await registerBrowserScore({
      filename: 'multi-ann-scroll.pdf',
      title: 'Flersidiga Anteckningar',
      pageCount: 3,
    });
    await seedPageStroke(score.id, 1, '#d64545', 'pen');
    await seedPageStroke(score.id, 2, '#38bdf8', 'highlighter');
    await seedSettings({ readingMode: 'vertical' });

    const pdfDoc = makeFakePdfDoc(3);
    const app = await renderAppReady({ pageCount: 3, pdfDoc, waitForText: 'Flersidiga Anteckningar' });
    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
      expect(app.container.querySelector('.reader-loading-state')).toBeNull();
    });

    const stage = app.container.querySelector('.reader-stage') as HTMLElement;
    mockPageCanvasRects(app.container);
    const scrollContainer = findScrollContainer(app.container, 'vertical');
    installScrollMetrics(scrollContainer, app.container, 'vertical');

    // Wait for page 1 and page 2 annotations to load and render across pages simultaneously
    await waitFor(() => {
      const frames = getPageFrames(app.container);
      expect(frames.length).toBe(3);
      expect(frames[0].querySelectorAll('.notl-sare-annotation-svg path').length).toBeGreaterThan(0);
      expect(frames[1].querySelectorAll('.notl-sare-annotation-svg path').length).toBeGreaterThan(0);
    });

    // Verify ReaderHud contains NO scroll-mode toggle button
    openHudByTap(stage);
    const hudLayer = app.container.querySelector('.reader-hud-layer');
    expect(hudLayer).not.toBeNull();
    const hudButtons = Array.from(hudLayer!.querySelectorAll('button'));
    const scrollButtons = hudButtons.filter((btn) =>
      /skroll|scroll|vertikal|vertical|horisontell|horizontal|läsläge|reading mode/i.test(
        `${btn.textContent || ''} ${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('data-tooltip') || btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') || btn.getAttribute('title') || ''}`,
      ),
    );
    expect(scrollButtons.length).toBe(0);

    // Scroll to page 2, enter annotation mode, draw new stroke on page 2
    const frames = getPageFrames(app.container);
    const frameH = parseFloat(frames[0].style.height || '') || 842;
    scrollContainer.scrollTop = frameH + PAGE_GAP_PX + 80;
    fireEvent.scroll(scrollContainer);
    await flushAsync();

    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeNull());
    fireEvent.click(screen.getByLabelText('Penna'));

    const page2Root = frames[1].querySelector('.notl-sare-annotation-root') as HTMLElement;
    expect(page2Root).not.toBeNull();
    mockElementRect(page2Root, { left: 92, top: 0, width: 595, height: 842 });
    singleFingerDraw(page2Root, [
      { x: 200, y: 200 },
      { x: 280, y: 220 },
      { x: 360, y: 240 },
    ]);
    await flushAsync();

    await waitFor(async () => {
      const saved = await tauriApi.getScoreAnnotations(score.id);
      const p1 = saved.find((p) => p.pageNum === 1)?.items ?? [];
      const p2 = saved.find((p) => p.pageNum === 2)?.items ?? [];
      expect(p1.length).toBe(1);
      expect(p2.length).toBe(2);
    });
  });
});

describe('Tier 2 — F7: Continuous Scroll Boundary & Corner Cases', () => {
  it('1. single-page PDF (pageCount = 1) in both vertical and horizontal scroll modes renders without crash or invalid page numbers', async () => {
    for (const mode of ['vertical', 'horizontal'] as ReadingMode[]) {
      const { app, stage } = await openScoreInApp({
        title: `Ensidig ${mode}`,
        filename: `single-${mode}.pdf`,
        pageCount: 1,
        settingsPatch: { readingMode: mode },
      });

      expect(getPageFrames(app.container).length).toBe(1);
      const scrollContainer = findScrollContainer(app.container, mode);
      installScrollMetrics(scrollContainer, app.container, mode);
      fireEvent.scroll(scrollContainer);
      dispatchWheel(scrollContainer, { deltaY: 300 });
      await flushAsync();

      openHudByTap(stage);
      expect(screen.getByText('Sida 1 av 1')).toBeTruthy();
      expect(screen.queryByText(/Sida (0|2) av/)).toBeNull();
      app.unmount();
    }
  });

  it('2. Ctrl+wheel and pinch-zoom in vertical and horizontal scroll modes adjust zoom cleanly without breaking scrolling', async () => {
    for (const mode of ['vertical', 'horizontal'] as ReadingMode[]) {
      const { app, stage } = await openScoreInApp({
        title: `Zoom Skroll ${mode}`,
        filename: `zoom-${mode}.pdf`,
        pageCount: 3,
        settingsPatch: { readingMode: mode },
      });

      const scrollContainer = findScrollContainer(app.container, mode);
      const metrics = installScrollMetrics(scrollContainer, app.container, mode);

      dispatchWheel(stage, { deltaY: -120, ctrlKey: true });
      await flushAsync();
      expect(getZoomScaleFromDom(app.container)).toBeGreaterThan(1.05);

      pinchZoom(stage, { startDistance: 80, endDistance: 180, steps: 4 });
      await flushAsync();
      expect(getZoomScaleFromDom(app.container)).toBeGreaterThan(1.05);

      // Scrolling still functions without throwing
      if (mode === 'vertical') {
        scrollContainer.scrollTop = 400;
        fireEvent.scroll(scrollContainer);
        expect(metrics.getScrollTop()).toBe(400);
      } else {
        scrollContainer.scrollLeft = 400;
        fireEvent.scroll(scrollContainer);
        expect(metrics.getScrollLeft()).toBe(400);
      }

      // HUD shows reset zoom pill and resets cleanly
      openHudByTap(stage);
      const resetBtn = screen.getByText(/Återställ zoom/i);
      fireEvent.click(resetBtn);
      await flushAsync();
      expect(getZoomScaleFromDom(app.container)).toBeLessThanOrEqual(1.02);

      app.unmount();
    }
  });

  it('3. large multi-page PDF (8 pages) scroll progression updates current page indicator and debounced lastPage cleanly', async () => {
    const { app, score, stage } = await openScoreInApp({
      title: 'Åtta Sidor',
      pageCount: 8,
      settingsPatch: { readingMode: 'vertical' },
    });

    const frames = getPageFrames(app.container);
    expect(frames.length).toBe(8);
    const frameH = parseFloat(frames[0].style.height || '') || 842;

    const scrollContainer = findScrollContainer(app.container, 'vertical');
    installScrollMetrics(scrollContainer, app.container, 'vertical');

    openHudByTap(stage);
    expect(screen.getByText('Sida 1 av 8')).toBeTruthy();

    vi.useFakeTimers();

    scrollContainer.scrollTop = 2 * (frameH + PAGE_GAP_PX) + 100;
    fireEvent.scroll(scrollContainer);
    await flushAsync();
    expect(screen.getByText('Sida 3 av 8')).toBeTruthy();

    scrollContainer.scrollTop = 5 * (frameH + PAGE_GAP_PX) + 100;
    fireEvent.scroll(scrollContainer);
    await flushAsync();
    expect(screen.getByText('Sida 6 av 8')).toBeTruthy();

    scrollContainer.scrollTop = 7 * (frameH + PAGE_GAP_PX) + 100;
    fireEvent.scroll(scrollContainer);
    await flushAsync();
    expect(screen.getByText('Sida 8 av 8')).toBeTruthy();

    advanceGestureTime(800);
    await flushAsync();

    vi.useRealTimers();
    const saved = (await tauriApi.listScores()).find((s) => s.id === score.id);
    expect(saved?.lastPage).toBe(8);
  });

  it('4. switching readingMode in SettingsModal (page -> vertical -> horizontal -> page) updates reader layout cleanly', async () => {
    await registerBrowserScore({
      filename: 'mode-switch.pdf',
      title: 'Lägesbyte',
      pageCount: 3,
    });
    const pdfDoc = makeFakePdfDoc(3);
    const app = await renderAppReady({ pageCount: 3, pdfDoc, waitForText: 'Lägesbyte' });

    // Switch from default 'page' -> 'vertical' in Library Settings
    fireEvent.click(screen.getByLabelText('Inställningar'));
    fireEvent.click(screen.getByText('Vertikal skroll'));
    fireEvent.click(screen.getByLabelText('Stäng'));

    fireEvent.click(app.container.querySelector('.score-card-open')!);
    await waitFor(() => {
      expect(app.container.querySelector('.reader-stage')).not.toBeNull();
      expect(app.container.querySelector('.reader-loading-state')).toBeNull();
    });
    expect(getPageFrames(app.container).length).toBe(3);

    // Switch vertical -> horizontal from Reader HUD -> Settings
    const stage = app.container.querySelector('.reader-stage') as HTMLElement;
    mockPageCanvasRects(app.container);
    openHudByTap(stage);
    fireEvent.click(screen.getByLabelText('Inställningar'));
    fireEvent.click(screen.getByText('Horisontell skroll'));
    fireEvent.click(screen.getByLabelText('Stäng'));
    await flushAsync();
    expect(getPageFrames(app.container).length).toBe(3);
    expect((await tauriApi.getSettings()).readingMode).toBe('horizontal');

    // Switch horizontal -> page
    fireEvent.click(screen.getByLabelText('Inställningar'));
    fireEvent.click(screen.getByText('Sida för sida'));
    fireEvent.click(screen.getByLabelText('Stäng'));
    await waitFor(() => {
      expect(getPageFrames(app.container).length).toBe(1);
    });
    expect((await tauriApi.getSettings()).readingMode).toBe('page');
  });

  it('5. drawing on page 2 in scroll mode does not accidentally toggle HUD or reset scroll position', async () => {
    const { app, score, stage } = await openScoreInApp({
      title: 'Rita Utan HUD Hopp',
      pageCount: 3,
      settingsPatch: { readingMode: 'vertical', twoFingerGesturesEnabled: true },
    });

    const frames = getPageFrames(app.container);
    const frameH = parseFloat(frames[0].style.height || '') || 842;
    const scrollContainer = findScrollContainer(app.container, 'vertical');
    const metrics = installScrollMetrics(scrollContainer, app.container, 'vertical');

    const targetScroll = frameH + PAGE_GAP_PX + 100;
    scrollContainer.scrollTop = targetScroll;
    fireEvent.scroll(scrollContainer);
    await flushAsync();

    vi.useFakeTimers();
    twoFingerDoubleTap(stage, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).not.toBeNull();

    const page2Root = frames[1].querySelector('.notl-sare-annotation-root') as HTMLElement;
    mockElementRect(page2Root, { left: 92, top: 0, width: 595, height: 842 });
    singleFingerDraw(page2Root, [
      { x: 220, y: 200 },
      { x: 300, y: 230 },
      { x: 380, y: 260 },
    ]);
    await flushAsync();

    // Scroll position must stay at targetScroll, HUD must NOT be visible
    expect(metrics.getScrollTop()).toBe(targetScroll);
    expect(app.container.querySelector('.reader-hud-layer')).toBeNull();

    // Exit annotation mode cleanly and verify HUD stays hidden
    twoFingerDoubleTap(page2Root, { settleMs: 400 });
    await flushAsync();
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(app.container.querySelector('.reader-hud-layer')).toBeNull();

    vi.useRealTimers();
    const saved = await tauriApi.getScoreAnnotations(score.id);
    expect(saved.find((p) => p.pageNum === 2)?.items.length).toBe(1);
  });

  it('6. boundary scroll positions (scrollTop = 0, mid-boundary showing bottom of page 2 and top of page 3 simultaneously, and end of last page) remain valid', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Gränslägen Skroll',
      pageCount: 4,
      settingsPatch: { readingMode: 'vertical' },
    });

    const frames = getPageFrames(app.container);
    expect(frames.length).toBe(4);
    const frameH = parseFloat(frames[0].style.height || '') || 842;

    const scrollContainer = findScrollContainer(app.container, 'vertical');
    const metrics = installScrollMetrics(scrollContainer, app.container, 'vertical');

    openHudByTap(stage);

    // Start boundary: scrollTop = 0
    scrollContainer.scrollTop = 0;
    fireEvent.scroll(scrollContainer);
    await flushAsync();
    expect(screen.getByText('Sida 1 av 4')).toBeTruthy();

    // Mid-boundary between page 2 and page 3: bottom of page 2 and top of page 3 overlap viewport simultaneously
    const boundaryTop = 2 * (frameH + PAGE_GAP_PX) - STAGE_HEIGHT / 2;
    scrollContainer.scrollTop = boundaryTop;
    fireEvent.scroll(scrollContainer);
    await flushAsync();

    // No snap-back: scrollTop remains exactly at boundaryTop
    expect(metrics.getScrollTop()).toBe(boundaryTop);
    const p2Rect = frames[1].getBoundingClientRect();
    const p3Rect = frames[2].getBoundingClientRect();
    expect(p2Rect.bottom).toBeGreaterThan(0);
    expect(p2Rect.top).toBeLessThan(STAGE_HEIGHT);
    expect(p3Rect.top).toBeLessThan(STAGE_HEIGHT);
    expect(p3Rect.bottom).toBeGreaterThan(0);
    expect(screen.getByText(/Sida [23] av 4/)).toBeTruthy();

    // End boundary: bottom of last page
    scrollContainer.scrollTop = metrics.maxScroll;
    fireEvent.scroll(scrollContainer);
    await flushAsync();
    expect(screen.getByText('Sida 4 av 4')).toBeTruthy();
  });

  it('7. 2-finger double-tap in vertical scroll mode opens Penna even when contextmenu & synthetic button=2 fire after first tap, and contextmenu on non-editable stage is prevented', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'Vertikal Gestik & ContextMenu',
      pageCount: 3,
      settingsPatch: {
        readingMode: 'vertical',
        twoFingerGesturesEnabled: true,
      },
    });

    // Global & stage contextmenu on non-editable stage is prevented
    const stageCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    stage.dispatchEvent(stageCtx);
    expect(stageCtx.defaultPrevented).toBe(true);

    // Editable input (bookmark name input) still allows contextmenu
    openHudByTap(stage);
    fireEvent.click(screen.getByLabelText('Bokmärken'));
    const bookmarkInput = await waitFor(
      () => app.container.querySelector('.bookmarks-drawer input') as HTMLInputElement,
    );
    expect(bookmarkInput).not.toBeNull();
    const inputCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    bookmarkInput.dispatchEvent(inputCtx);
    expect(inputCtx.defaultPrevented).toBe(false);
    // Close bookmarks drawer and dismiss HUD
    fireEvent.click(screen.getByLabelText('Stäng'));
    openHudByTap(stage);
    await waitFor(() => expect(app.container.querySelector('.reader-hud-layer')).toBeNull());

    vi.useFakeTimers();

    // First 2-finger tap
    twoFingerTap(stage, {
      pointerIds: [11, 12],
      staggerMs: 12,
      holdMs: 30,
      settleMs: 0,
    });

    // Simulate Windows touch hold firing synthetic button=2 touch events + contextmenu between taps
    dispatchPointer(stage, 'pointerdown', {
      pointerId: 99,
      pointerType: 'touch',
      isPrimary: false,
      button: 2,
      buttons: 2,
      clientX: 210,
      clientY: 260,
    });
    dispatchPointer(stage, 'pointerup', {
      pointerId: 99,
      pointerType: 'touch',
      isPrimary: false,
      button: 2,
      buttons: 0,
      clientX: 210,
      clientY: 260,
    });
    const midCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    stage.dispatchEvent(midCtx);
    expect(midCtx.defaultPrevented).toBe(true);

    advanceGestureTime(80);

    // Second 2-finger tap completes the double-tap gesture
    twoFingerTap(stage, {
      pointerIds: [13, 14],
      staggerMs: 12,
      holdMs: 30,
      settleMs: 400,
    });
    await flushAsync();

    vi.useRealTimers();

    const toolbar = screen.queryByRole('toolbar');
    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getByLabelText('Penna').getAttribute('aria-pressed')).toBe('true');
  });

  it('8. R2 regression: clamped pinch-in at scale=1 near top followed by scroll to page 5 and pinch-out does not jump to top, two-finger pan works, and reset zoom stays centered', async () => {
    const { app, stage } = await openScoreInApp({
      title: 'R2 Pinch Ingen Hopp',
      pageCount: 8,
      settingsPatch: { readingMode: 'vertical' },
    });

    const scrollContainer = findScrollContainer(app.container, 'vertical');
    const metrics = installScrollMetrics(scrollContainer, app.container, 'vertical');
    const frames = getPageFrames(app.container);

    // Clamped pinch-in at top (scale=1)
    pinchZoom(stage, { center: { x: 390, y: 300 }, startDistance: 220, endDistance: 100, steps: 4 });
    await flushAsync();
    expect(getZoomScaleFromDom(app.container)).toBe(1);

    // Scroll down to page 5
    const page5Top = frames[4].getBoundingClientRect().top + metrics.getScrollTop();
    scrollContainer.scrollTop = page5Top + 120;
    fireEvent.scroll(scrollContainer);
    await flushAsync();

    const focalY = 500;
    const beforeRect = frames[4].getBoundingClientRect();
    const expectedRelY = (focalY - beforeRect.top) / beforeRect.height;

    // Pinch-out at page 5 -> must remain anchored at page 5 (never jump to 0)
    pinchZoom(stage, { center: { x: 390, y: focalY }, startDistance: 100, endDistance: 200, steps: 4 });
    await flushAsync();
    expect(getZoomScaleFromDom(app.container)).toBeCloseTo(2, 2);
    expect(metrics.getScrollTop()).toBeGreaterThan(2000);

    const afterRect = frames[4].getBoundingClientRect();
    const actualRelY = (focalY - afterRect.top) / afterRect.height;
    expect(Math.abs(actualRelY - expectedRelY)).toBeLessThan(0.02);

    // Two-finger pan while zoomed in
    const scrollBeforePan = metrics.getScrollTop();
    dispatchPointer(stage, 'pointerdown', { pointerId: 11, clientX: 300, clientY: 500 });
    dispatchPointer(stage, 'pointerdown', { pointerId: 12, isPrimary: false, clientX: 480, clientY: 500 });
    dispatchPointer(stage, 'pointermove', { pointerId: 11, clientX: 300, clientY: 420 });
    dispatchPointer(stage, 'pointermove', { pointerId: 12, isPrimary: false, clientX: 480, clientY: 420 });
    dispatchPointer(stage, 'pointerup', { pointerId: 11, clientX: 300, clientY: 420 });
    dispatchPointer(stage, 'pointerup', { pointerId: 12, isPrimary: false, clientX: 480, clientY: 420 });
    await flushAsync();
    expect(metrics.getScrollTop()).toBeCloseTo(scrollBeforePan + 80, 0);

    // Reset zoom keeps page 5 centered
    openHudByTap(stage);
    fireEvent.click(screen.getByText(/Återställ zoom/i));
    await flushAsync();
    expect(getZoomScaleFromDom(app.container)).toBe(1);
    expect(metrics.getScrollTop()).toBeGreaterThan(2000);
  });

  it('9. R2 trackpad Ctrl+wheel focal anchoring works at deep pages in vertical & horizontal scroll modes and around cursor in single-page mode', async () => {
    // Vertical scroll mode: page 5 focal point preserved
    const vert = await openScoreInApp({
      title: 'R2 Hjul Vertikal',
      filename: 'r2-wheel-v.pdf',
      pageCount: 7,
      settingsPatch: { readingMode: 'vertical' },
    });
    const vScroll = findScrollContainer(vert.app.container, 'vertical');
    const vMetrics = installScrollMetrics(vScroll, vert.app.container, 'vertical');
    const vFrames = getPageFrames(vert.app.container);
    const vPage5Top = vFrames[4].getBoundingClientRect().top + vMetrics.getScrollTop();
    vScroll.scrollTop = vPage5Top + 150;
    fireEvent.scroll(vScroll);
    await flushAsync();

    const vFocalY = 460;
    const vBefore = vFrames[4].getBoundingClientRect();
    const vExpectedRelY = (vFocalY - vBefore.top) / vBefore.height;

    // Clamped Ctrl+wheel down at scale=1 is ignored cleanly
    dispatchWheel(vert.stage, { deltaY: 120, ctrlKey: true, clientX: 390, clientY: 200 });
    await flushAsync();
    expect(getZoomScaleFromDom(vert.app.container)).toBe(1);

    // Zoom in 3 ticks
    for (let i = 0; i < 3; i += 1) {
      dispatchWheel(vert.stage, { deltaY: -120, ctrlKey: true, clientX: 390, clientY: vFocalY });
    }
    await flushAsync();
    const vAfter = vFrames[4].getBoundingClientRect();
    const vActualRelY = (vFocalY - vAfter.top) / vAfter.height;
    expect(Math.abs(vActualRelY - vExpectedRelY)).toBeLessThan(0.02);
    vert.app.unmount();

    // Horizontal scroll mode: page 3 focal point preserved
    const horiz = await openScoreInApp({
      title: 'R2 Hjul Horisontell',
      filename: 'r2-wheel-h.pdf',
      pageCount: 5,
      settingsPatch: {
        readingMode: 'horizontal',
        readerPreferences: { zoomScale: 1, halfPageMode: null },
      },
    });
    const hScroll = findScrollContainer(horiz.app.container, 'horizontal');
    const hMetrics = installScrollMetrics(hScroll, horiz.app.container, 'horizontal');
    const hFrames = getPageFrames(horiz.app.container);
    const hPage3Left = hFrames[2].getBoundingClientRect().left + hMetrics.getScrollLeft();
    hScroll.scrollLeft = hPage3Left + 100;
    fireEvent.scroll(hScroll);
    await flushAsync();

    const hFocalX = 360;
    const hBefore = hFrames[2].getBoundingClientRect();
    const hExpectedRelX = (hFocalX - hBefore.left) / hBefore.width;

    for (let i = 0; i < 3; i += 1) {
      dispatchWheel(horiz.stage, { deltaY: -120, ctrlKey: true, clientX: hFocalX, clientY: 500 });
    }
    await flushAsync();
    const hAfter = hFrames[2].getBoundingClientRect();
    const hActualRelX = (hFocalX - hAfter.left) / hAfter.width;
    expect(Math.abs(hActualRelX - hExpectedRelX)).toBeLessThan(0.02);
    horiz.app.unmount();

    // Single-page mode: Ctrl+wheel zooms around cursor (clientX, clientY)
    const single = await openScoreInApp({
      title: 'R2 Hjul Enkelsida',
      filename: 'r2-wheel-p.pdf',
      pageCount: 2,
      settingsPatch: {
        readingMode: 'page',
        readerPreferences: { zoomScale: 1, halfPageMode: null },
      },
    });
    dispatchWheel(single.stage, { deltaY: -120, ctrlKey: true, clientX: 600, clientY: 220 });
    await flushAsync();
    const layer = single.app.container.querySelector('.reader-transform-layer') as HTMLElement;
    const match = /translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)\s*scale\(([^)]+)\)/.exec(
      layer.style.transform,
    );
    expect(match).not.toBeNull();
    expect(Number(match![3])).toBeCloseTo(1.12, 3);
    expect(Number(match![1])).toBeLessThan(-10);
    expect(Number(match![2])).toBeGreaterThan(10);
    single.app.unmount();
  });

  it('10. R2 cross-page two-finger pinch while annotating in vertical scroll mode zooms cleanly without stray annotations', async () => {
    const { app, score, stage } = await openScoreInApp({
      title: 'R2 Tvärsida Anteckning Pinch',
      pageCount: 4,
      settingsPatch: { readingMode: 'vertical', twoFingerGesturesEnabled: true },
    });

    const scrollContainer = findScrollContainer(app.container, 'vertical');
    installScrollMetrics(scrollContainer, app.container, 'vertical');

    // Open annotation mode
    openHudByTap(stage);
    fireEvent.click(screen.getByText('Anteckna'));
    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeNull());
    fireEvent.click(screen.getByLabelText('Penna'));

    const frames = getPageFrames(app.container);
    const p1Root = frames[0].querySelector('.notl-sare-annotation-root') as HTMLElement;
    const p2Root = frames[1].querySelector('.notl-sare-annotation-root') as HTMLElement;
    expect(p1Root).not.toBeNull();
    expect(p2Root).not.toBeNull();

    const r1 = p1Root.getBoundingClientRect();
    const r2 = p2Root.getBoundingClientRect();

    // Finger 1 on Page 1, Finger 2 on Page 2 -> spread apart
    dispatchPointer(p1Root, 'pointerdown', { pointerId: 1, clientX: 390, clientY: r1.bottom - 40 });
    dispatchPointer(p2Root, 'pointerdown', { pointerId: 2, isPrimary: false, clientX: 390, clientY: r2.top + 40 });
    dispatchPointer(p1Root, 'pointermove', { pointerId: 1, clientX: 390, clientY: r1.bottom - 120 });
    dispatchPointer(p2Root, 'pointermove', { pointerId: 2, isPrimary: false, clientX: 390, clientY: r2.top + 120 });
    dispatchPointer(p1Root, 'pointerup', { pointerId: 1, clientX: 390, clientY: r1.bottom - 120 });
    dispatchPointer(p2Root, 'pointerup', { pointerId: 2, isPrimary: false, clientX: 390, clientY: r2.top + 120 });
    await flushAsync();

    expect(getZoomScaleFromDom(app.container)).toBeGreaterThan(1.5);
    const saved = await tauriApi.getScoreAnnotations(score.id);
    expect(saved.flatMap((p) => p.items)).toHaveLength(0);
  });
});
