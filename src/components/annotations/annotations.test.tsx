// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import type { PageAnnotations, StampType } from '../../types';
import {
  ANNOTATION_I18N,
  AnnotationCanvas,
  AnnotationToolbar,
  STAMP_CATEGORIES,
  STAMP_DEFINITIONS,
  STAMP_LIST,
  StampPalette,
  createDefaultAnnotationToolState,
  clampToolOpacity,
  cubicSvgPathForPoints,
  getStampsByCategory,
  hitTestItem,
  resolveAnnotationOpacity,
  resolveOpacityValue,
  smoothStrokePoints,
  svgPathForPoints,
  useAnnotationSession,
  type AnnotationToolState,
} from './index';
import { exportAnnotatedPdf } from '../../services/pdfExport';

if (typeof window !== 'undefined' && typeof window.PointerEvent === 'undefined') {
  class MockPointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;
    pressure: number;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 1;
      this.pointerType = params.pointerType ?? 'touch';
      this.pressure = params.pressure ?? 0.5;
    }
  }
  (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent =
    MockPointerEvent as unknown as typeof PointerEvent;
}

afterEach(() => {
  cleanup();
});

const ALL_39_STAMPS: StampType[] = [
  'breath',
  'no_breath',
  'caesura',
  'fermata',
  'cutoff',
  'pitch_up',
  'pitch_down',
  'sharp',
  'flat',
  'natural',
  'half_step',
  'whole_step',
  'ppp',
  'pp',
  'p',
  'mp',
  'mf',
  'f',
  'ff',
  'fff',
  'sfz',
  'fp',
  'cresc_text',
  'dim_text',
  'cresc_hairpin',
  'dim_hairpin',
  'accent',
  'staccato',
  'tenuto',
  'marcato',
  'segno',
  'coda',
  'dc',
  'ds',
  'fine',
  'repeat_start',
  'repeat_end',
  'turn_page',
  'watch_conductor',
];

function makeBasePageAnnotations(): PageAnnotations {
  return {
    scoreId: 'score-1',
    pageNum: 1,
    layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
    items: [],
    updatedAt: '2026-11-22T12:00:00.000Z',
  };
}

describe('annotations i18n and stamps', () => {
  it('provides complete Swedish and English translations for all 39 stamps and tools', () => {
    expect(ANNOTATION_I18N.sv.tools.highlighter).toBe('Stämmarkering');
    expect(ANNOTATION_I18N.sv.tools.pen).toBe('Penna');
    expect(ANNOTATION_I18N.sv.tools.eraser).toBe('Suddgummi');
    expect(ANNOTATION_I18N.sv.tools.text).toBe('Text');
    expect(ANNOTATION_I18N.sv.tools.stamp).toBe('Stämplar');
    expect(ANNOTATION_I18N.sv.tools.shape).toBe('Former');
    expect(ANNOTATION_I18N.sv.layers.addLayer).toBe('+ Nytt lager');
    expect(ANNOTATION_I18N.en.layers.addLayer).toBe('+ Add layer');
    expect(ANNOTATION_I18N.sv.layers.defaultName).toBe('Anteckningar');
    expect(ANNOTATION_I18N.en.layers.defaultName).toBe('Annotations');
    expect(ANNOTATION_I18N.sv.stamps.watch_conductor).toBe('Se dirigenten');
    expect(ANNOTATION_I18N.sv.stamps.turn_page).toBe('Bläddra');

    for (const stamp of ALL_39_STAMPS) {
      expect(ANNOTATION_I18N.sv.stamps[stamp].length).toBeGreaterThan(0);
      expect(ANNOTATION_I18N.en.stamps[stamp].length).toBeGreaterThan(0);
    }
  });

  it('defines vector primitives for all 39 StampType entries across categories', () => {
    expect(STAMP_LIST).toHaveLength(39);
    for (const stamp of ALL_39_STAMPS) {
      const def = STAMP_DEFINITIONS[stamp];
      expect(def).toBeDefined();
      expect(def.primitives.length).toBeGreaterThan(0);
      expect(def.width).toBeGreaterThan(0);
      expect(def.height).toBeGreaterThan(0);
    }

    const totalCategorized = STAMP_CATEGORIES.reduce(
      (sum, cat) => sum + getStampsByCategory(cat).length,
      0
    );
    expect(totalCategorized).toBe(39);
  });
});

describe('geometry helpers', () => {
  it('smoothStrokePoints decimates close points and preserves endpoints', () => {
    const raw = [
      { x: 0.1, y: 0.1 },
      { x: 0.1005, y: 0.1005 },
      { x: 0.2, y: 0.2 },
      { x: 0.3, y: 0.15 },
      { x: 0.4, y: 0.25 },
    ];
    const smoothed = smoothStrokePoints(raw, 0.005);
    expect(smoothed.length).toBe(4);
    expect(smoothed[0]).toEqual({ x: 0.1, y: 0.1 });
    expect(smoothed[smoothed.length - 1]).toEqual({ x: 0.4, y: 0.25 });
  });

  it('svgPathForPoints emits exact line segments at sharp corners (>= 35 deg) and quadratic Beziers on gentle curves', () => {
    expect(svgPathForPoints([])).toBe('');
    expect(svgPathForPoints([{ x: 0.5, y: 0.5 }], 1000, 1000)).toBe(
      'M 500.00 500.00 L 500.00 500.00'
    );
    const sharpPath = svgPathForPoints(
      [
        { x: 0.1, y: 0.2 },
        { x: 0.3, y: 0.4 },
        { x: 0.5, y: 0.2 },
      ],
      1000,
      1000
    );
    expect(sharpPath).toBe('M 100.00 200.00 L 300.00 400.00 L 500.00 200.00');

    const gentlePath = svgPathForPoints(
      [
        { x: 0.1, y: 0.5 },
        { x: 0.3, y: 0.46 },
        { x: 0.5, y: 0.48 },
        { x: 0.7, y: 0.54 },
      ],
      1000,
      1000
    );
    expect(gentlePath).toContain('M 100.00 500.00');
    expect(gentlePath).toContain('Q 300.00 460.00');
    expect(gentlePath).toContain('L 700.00 540.00');
  });

  it('hitTestItem accurately tests strokes, shapes, stamps, and text', () => {
    expect(
      hitTestItem(
        {
          kind: 'stroke',
          id: 's1',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.5 },
            { x: 0.5, y: 0.5 },
          ],
          color: '#141416',
          width: 0.004,
          opacity: 1,
        },
        { x: 0.3, y: 0.505 },
        0.02
      )
    ).toBe(true);

    expect(
      hitTestItem(
        {
          kind: 'shape',
          id: 'sh1',
          layerId: 'default',
          shapeType: 'circle',
          start: { x: 0.5, y: 0.5 },
          end: { x: 0.6, y: 0.5 },
          color: '#d64545',
          width: 0.004,
        },
        { x: 0.6, y: 0.5 },
        0.02
      )
    ).toBe(true);

    expect(
      hitTestItem(
        {
          kind: 'stamp',
          id: 'st1',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.4, y: 0.3 },
          scale: 1,
          color: '#141416',
        },
        { x: 0.41, y: 0.305 },
        0.02
      )
    ).toBe(true);

    expect(
      hitTestItem(
        {
          kind: 'text',
          id: 't1',
          layerId: 'default',
          position: { x: 0.2, y: 0.2 },
          text: 'Andas!',
          fontSize: 0.024,
          color: '#141416',
        },
        { x: 0.23, y: 0.21 },
        0.02
      )
    ).toBe(true);
  });
});

describe('AnnotationCanvas pointer interaction & multi-touch abort', () => {
  function mockBoundingRect(el: Element) {
    Object.defineProperty(el, 'getBoundingClientRect', {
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
  }

  it('commits a multiply-blended highlighter stroke on single-finger drag', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockBoundingRect(root);

    fireEvent.pointerDown(root, { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 150, clientY: 100 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 250, clientY: 100 });

    expect(onChange).toHaveBeenCalledTimes(1);
    const updated = onChange.mock.calls[0][0] as PageAnnotations;
    expect(updated.items).toHaveLength(1);
    expect(updated.items[0].kind).toBe('stroke');
    if (updated.items[0].kind === 'stroke') {
      expect(updated.items[0].tool).toBe('highlighter');
      expect(updated.items[0].multiply).toBe(true);
      expect(updated.items[0].points[0].x).toBeCloseTo(0.1, 2);
    }
  });

  it('aborts accidental <8px 1-finger stroke immediately when 2nd finger touches down and delegates pinch/pan', () => {
    const onChange = vi.fn();
    const onPinchPanStart = vi.fn();
    const onPinchPanMove = vi.fn();
    const onPinchPanEnd = vi.fn();

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
        onPinchPanStart={onPinchPanStart}
        onPinchPanMove={onPinchPanMove}
        onPinchPanEnd={onPinchPanEnd}
      />
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockBoundingRect(root);

    fireEvent.pointerDown(root, { pointerId: 1, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 103, clientY: 202 });
    // Second finger arrives immediately for pinch-zoom
    fireEvent.pointerDown(root, { pointerId: 2, clientX: 300, clientY: 400 });

    expect(onPinchPanStart).toHaveBeenCalledTimes(1);
    expect(onPinchPanStart.mock.calls[0][0]).toHaveLength(2);

    fireEvent.pointerMove(root, { pointerId: 2, clientX: 330, clientY: 430 });
    expect(onPinchPanMove).toHaveBeenCalledTimes(1);

    // Lift pointer 2, then move/lift pointer 1 — no stray stroke should ever commit
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 330, clientY: 430 });
    expect(onPinchPanEnd).toHaveBeenCalledTimes(1);

    fireEvent.pointerMove(root, { pointerId: 1, clientX: 140, clientY: 240 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 140, clientY: 240 });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('places stamps and allows selecting and deleting them via 48px touch handle', () => {
    function Harness() {
      const [annotations, setAnnotations] = useState<PageAnnotations>(
        makeBasePageAnnotations()
      );
      const [toolState, setToolState] = useState<AnnotationToolState>(() => ({
        ...createDefaultAnnotationToolState(),
        tool: 'stamp',
        stampType: 'watch_conductor',
      }));
      return (
        <div>
          <button
            type="button"
            onClick={() => setToolState((s) => ({ ...s, tool: 'select' }))}
          >
            switch-select
          </button>
          <AnnotationCanvas
            pageAnnotations={annotations}
            onChange={setAnnotations}
            toolState={toolState}
            activeLayerId="default"
            active={true}
            showAllAnnotations={true}
            language="sv"
            pageWidth={500}
            pageHeight={707}
          />
        </div>
      );
    }

    const { container } = render(<Harness />);
    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockBoundingRect(root);

    // Place stamp at (0.5, 0.5)
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 250, clientY: 353.5 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 250, clientY: 353.5 });

    expect(container.querySelectorAll('g')).toHaveLength(1);

    // Switch to select tool and tap stamp
    fireEvent.click(screen.getByText('switch-select'));
    fireEvent.pointerDown(root, { pointerId: 2, clientX: 250, clientY: 353.5 });
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 250, clientY: 353.5 });

    const deleteBtn = screen.getByLabelText('Ta bort');
    fireEvent.click(deleteBtn);

    expect(container.querySelectorAll('g')).toHaveLength(0);
  });
});

describe('AnnotationToolbar, StampPalette, and useAnnotationSession', () => {
  it('supports layer creation, stamp selection, undo/redo, and show/hide toggle', () => {
    function SessionHarness() {
      const [annotations, setAnnotations] = useState<PageAnnotations>(
        makeBasePageAnnotations()
      );
      const [paletteOpen, setPaletteOpen] = useState(false);
      const session = useAnnotationSession({
        pageAnnotations: annotations,
        onCommit: setAnnotations,
        language: 'sv',
      });

      return (
        <div>
          <span data-testid="layer-count">{session.layers.length}</span>
          <span data-testid="active-stamp">{session.toolState.stampType}</span>
          <span data-testid="show-all">{String(session.showAllAnnotations)}</span>
          <AnnotationToolbar
            language="sv"
            toolState={session.toolState}
            onToolStateChange={session.setToolState}
            layers={session.layers}
            activeLayerId={session.activeLayerId}
            onSelectLayer={session.setActiveLayerId}
            onAddLayer={session.addLayer}
            onToggleLayerVisibility={session.toggleLayerVisibility}
            onRenameLayer={session.renameLayer}
            onDeleteLayer={session.deleteLayer}
            canUndo={session.canUndo}
            canRedo={session.canRedo}
            onUndo={session.undo}
            onRedo={session.redo}
            showAllAnnotations={session.showAllAnnotations}
            onToggleShowAllAnnotations={session.toggleShowAllAnnotations}
            onOpenStampPalette={() => setPaletteOpen(true)}
            onDone={() => {}}
          />
          <StampPalette
            open={paletteOpen}
            language="sv"
            activeStamp={session.toolState.stampType}
            onSelectStamp={(stampType) =>
              session.setToolState({ ...session.toolState, tool: 'stamp', stampType })
            }
            onClose={() => setPaletteOpen(false)}
          />
        </div>
      );
    }

    render(<SessionHarness />);

    // Open layers popover and add a layer
    fireEvent.click(screen.getByLabelText('Lager'));
    fireEvent.click(screen.getByText('Nytt lager'));
    expect(screen.getByTestId('layer-count').textContent).toBe('2');

    // Undo layer add, then redo
    fireEvent.click(screen.getByLabelText('Ångra'));
    expect(screen.getByTestId('layer-count').textContent).toBe('1');
    fireEvent.click(screen.getByLabelText('Gör om'));
    expect(screen.getByTestId('layer-count').textContent).toBe('2');

    // Toggle visibility of all annotations
    fireEvent.click(screen.getByLabelText('Dölj anteckningar'));
    expect(screen.getByTestId('show-all').textContent).toBe('false');

    // Open stamp palette and pick "Se dirigenten"
    fireEvent.click(screen.getByLabelText('Stämplar'));
    fireEvent.click(screen.getByLabelText('Se dirigenten'));
    expect(screen.getByTestId('active-stamp').textContent).toBe('watch_conductor');
  });
});

describe('pdfExport', () => {
  it('bakes visible strokes, shapes, stamps, and Swedish text into valid PDF bytes in Node/jsdom', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const originalBytes = await doc.save();

    const page1: PageAnnotations = {
      scoreId: 's1',
      pageNum: 1,
      layers: [
        { id: 'default', name: 'Anteckningar', visible: true },
        { id: 'hidden', name: 'Dold', visible: false },
      ],
      items: [
        {
          kind: 'stroke',
          id: 'hl-1',
          layerId: 'default',
          tool: 'highlighter',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.5, y: 0.21 },
            { x: 0.85, y: 0.2 },
          ],
          color: '#f7c948',
          width: 0.024,
          opacity: 0.48,
          multiply: true,
        },
        {
          kind: 'stroke',
          id: 'pen-1',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.2, y: 0.4 },
            { x: 0.25, y: 0.42 },
            { x: 0.3, y: 0.41 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 1,
        },
        {
          kind: 'shape',
          id: 'sh-line',
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.5 },
          end: { x: 0.3, y: 0.5 },
          color: '#2563eb',
          width: 0.003,
        },
        {
          kind: 'shape',
          id: 'sh-bracket',
          layerId: 'default',
          shapeType: 'bracket',
          start: { x: 0.08, y: 0.55 },
          end: { x: 0.1, y: 0.65 },
          color: '#141416',
          width: 0.003,
        },
        {
          kind: 'shape',
          id: 'sh-circle',
          layerId: 'default',
          shapeType: 'circle',
          start: { x: 0.5, y: 0.55 },
          end: { x: 0.55, y: 0.55 },
          color: '#d64545',
          width: 0.003,
        },
        {
          kind: 'shape',
          id: 'sh-oval',
          layerId: 'default',
          shapeType: 'oval',
          start: { x: 0.6, y: 0.5 },
          end: { x: 0.78, y: 0.58 },
          color: '#16a34a',
          width: 0.003,
        },
        {
          kind: 'shape',
          id: 'sh-slur',
          layerId: 'default',
          shapeType: 'slur',
          start: { x: 0.2, y: 0.7 },
          end: { x: 0.6, y: 0.7 },
          color: '#141416',
          width: 0.004,
        },
        {
          kind: 'stamp',
          id: 'st-glasses',
          layerId: 'default',
          stampType: 'watch_conductor',
          position: { x: 0.5, y: 0.15 },
          scale: 1.2,
          rotation: 10,
          color: '#d64545',
        },
        {
          kind: 'stamp',
          id: 'st-mf',
          layerId: 'default',
          stampType: 'mf',
          position: { x: 0.35, y: 0.35 },
          scale: 1.0,
          color: '#141416',
        },
        {
          kind: 'stamp',
          id: 'st-fermata',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.7, y: 0.35 },
          scale: 1.1,
          color: '#141416',
        },
        {
          kind: 'text',
          id: 'tx-1',
          layerId: 'default',
          position: { x: 0.2, y: 0.8 },
          text: 'Andas här! Högt c♯ åäö',
          fontSize: 0.022,
          color: '#141416',
          bgColor: '#fcfbf7',
        },
        {
          kind: 'text',
          id: 'tx-hidden',
          layerId: 'hidden',
          position: { x: 0.2, y: 0.9 },
          text: 'Should not draw',
          fontSize: 0.02,
          color: '#d64545',
        },
      ],
      updatedAt: '2026-11-22T12:00:00.000Z',
    };

    const exportedBytes = await exportAnnotatedPdf(originalBytes, [page1]);
    expect(exportedBytes).toBeInstanceOf(Uint8Array);
    expect(exportedBytes.length).toBeGreaterThan(originalBytes.length);

    const reloaded = await PDFDocument.load(exportedBytes);
    expect(reloaded.getPageCount()).toBe(2);

    const extGState = reloaded
      .getPage(0)
      .node.Resources()
      ?.lookup(PDFName.of('ExtGState'), PDFDict);
    expect(extGState).toBeDefined();
    const hasMultiply = extGState
      ?.entries()
      .some(([, ref]) => {
        const dict = reloaded.context.lookup(ref, PDFDict);
        return dict?.get(PDFName.of('BM'))?.toString() === '/Multiply';
      });
    expect(hasMultiply).toBe(true);
  });

  it('exports all 39 StampType variants cleanly without throwing', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([600, 850]);
    const originalBytes = await doc.save();

    const allStampItems = ALL_39_STAMPS.map((stampType, idx) => ({
      kind: 'stamp' as const,
      id: `st-${idx}`,
      layerId: 'default',
      stampType,
      position: {
        x: 0.1 + (idx % 6) * 0.14,
        y: 0.1 + Math.floor(idx / 6) * 0.12,
      },
      scale: 1,
      color: '#141416',
    }));

    const exportedBytes = await exportAnnotatedPdf(originalBytes, [
      {
        scoreId: 'all-stamps',
        pageNum: 1,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: allStampItems,
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
    ]);

    const reloaded = await PDFDocument.load(exportedBytes);
    expect(reloaded.getPageCount()).toBe(1);
    expect(exportedBytes.length).toBeGreaterThan(originalBytes.length);
  });
});

describe('AnnotationCanvas resize, text, and eraser scrub', () => {
  function mockRect(el: Element) {
    Object.defineProperty(el, 'getBoundingClientRect', {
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
  }

  it('resizes a selected stamp via 48px corner resize handle and creates/edits text notes', () => {
    const onChange = vi.fn();
    const initial: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        {
          kind: 'stamp',
          id: 'stamp-resize-1',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.5, y: 0.5 },
          scale: 1,
          color: '#141416',
        },
      ],
    };

    const { container, rerender } = render(
      <AnnotationCanvas
        pageAnnotations={initial}
        onChange={onChange}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'select' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockRect(root);

    // Select stamp
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 250, clientY: 353.5 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 250, clientY: 353.5 });

    const resizeHandle = screen.getByLabelText('Ändra storlek');
    fireEvent.pointerDown(resizeHandle, { pointerId: 2, clientX: 263, clientY: 367 });
    fireEvent.pointerMove(root, { pointerId: 2, clientX: 290, clientY: 394 });
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 290, clientY: 394 });

    expect(onChange).toHaveBeenCalledTimes(1);
    const resized = onChange.mock.calls[0][0] as PageAnnotations;
    expect(resized.items[0].kind).toBe('stamp');
    if (resized.items[0].kind === 'stamp') {
      expect(resized.items[0].scale).toBeGreaterThan(1.3);
    }

    // Switch to text tool and create a note
    rerender(
      <AnnotationCanvas
        pageAnnotations={resized}
        onChange={onChange}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'text' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );

    fireEvent.pointerDown(root, { pointerId: 3, clientX: 100, clientY: 141 });
    fireEvent.pointerUp(root, { pointerId: 3, clientX: 100, clientY: 141 });

    const textarea = screen.getByPlaceholderText('Skriv anteckning...');
    fireEvent.change(textarea, { target: { value: 'Lättare på upptakten' } });
    fireEvent.click(screen.getByText('Spara'));

    expect(onChange).toHaveBeenCalledTimes(2);
    const withText = onChange.mock.calls[1][0] as PageAnnotations;
    expect(withText.items).toHaveLength(2);
    expect(withText.items[1].kind).toBe('text');
    if (withText.items[1].kind === 'text') {
      expect(withText.items[1].bgColor).toBeUndefined();
    }
    expect(container.querySelectorAll('svg rect')).toHaveLength(0);
  });

  it('R4: renders legacy bgColor text without any background <rect>, omits bgColor on create, and styles inline editor with transparent bg and ink color', () => {
    const onChange = vi.fn();
    const legacyPage: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        {
          kind: 'text',
          id: 'legacy-boxed',
          layerId: 'default',
          position: { x: 0.2, y: 0.25 },
          text: 'Andas här',
          fontSize: 0.023,
          color: '#2563eb',
          bgColor: '#fcfbf7',
          opacity: 0.9,
        },
      ],
    };

    const { container, rerender } = render(
      <AnnotationCanvas
        pageAnnotations={legacyPage}
        onChange={onChange}
        toolState={{
          ...createDefaultAnnotationToolState(),
          tool: 'text',
          textColor: '#d64545',
        }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );

    // Zero <rect> elements even for legacy items carrying bgColor
    expect(container.querySelectorAll('svg rect')).toHaveLength(0);
    expect(container.querySelectorAll('svg text')).toHaveLength(1);
    expect(container.querySelector('.notl-sare-selection-box')).toBeNull();

    // Selecting the text item shows selection overlay box only while selected
    rerender(
      <AnnotationCanvas
        pageAnnotations={legacyPage}
        onChange={onChange}
        toolState={{
          ...createDefaultAnnotationToolState(),
          tool: 'select',
          textColor: '#d64545',
        }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockRect(root);
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 115, clientY: 185 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 115, clientY: 185 });
    expect(container.querySelector('.notl-sare-selection-box')).not.toBeNull();
    expect(container.querySelectorAll('svg rect')).toHaveLength(0);

    // Switch back to text tool and tap empty space to open inline transparent editor
    rerender(
      <AnnotationCanvas
        pageAnnotations={legacyPage}
        onChange={onChange}
        toolState={{
          ...createDefaultAnnotationToolState(),
          tool: 'text',
          textColor: '#d64545',
        }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    fireEvent.pointerDown(root, { pointerId: 2, clientX: 250, clientY: 400 });
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 250, clientY: 400 });

    const input = container.querySelector('.notl-sare-text-popover-input') as HTMLTextAreaElement;
    expect(input).not.toBeNull();
    expect(input.style.color).toBe('rgb(214, 69, 69)');

    fireEvent.change(input, { target: { value: 'Piano subito' } });
    fireEvent.click(screen.getByText('Spara'));

    expect(onChange).toHaveBeenCalledTimes(1);
    const saved = onChange.mock.calls[0][0] as PageAnnotations;
    const created = saved.items.find((i) => i.kind === 'text' && i.text === 'Piano subito');
    expect(created).toBeDefined();
    if (created && created.kind === 'text') {
      expect('bgColor' in created && created.bgColor !== undefined).toBe(false);
    }
  });

  it('R3: AnnotationCanvas live pointer sampling captures dense sharp corners (>= 0.0005 floor)', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'pen' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={1000}
        pageHeight={1414}
      />
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    Object.defineProperty(root, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 1000,
        height: 1414,
        right: 1000,
        bottom: 1414,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    // Draw a small crisp 'V' where apex is 0.008 horizontally & 0.014 vertically,
    // with dense pre-apex sample 0.0009 away (< old 0.0012 floor, >= new 0.0005 floor)
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 200, clientY: 300 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 208, clientY: 319.1 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 208.8, clientY: 320 }); // apex (0.2088, ~0.2263)
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 217, clientY: 300 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 217, clientY: 300 });

    expect(onChange).toHaveBeenCalledTimes(1);
    const saved = onChange.mock.calls[0][0] as PageAnnotations;
    const stroke = saved.items[0];
    expect(stroke.kind).toBe('stroke');
    if (stroke.kind === 'stroke') {
      expect(stroke.points.some((pt) => Math.abs(pt.x - 0.2088) < 0.0002)).toBe(true);
    }
  });

  it('erases items on eraser drag scrub as one batch commit', () => {
    const onChange = vi.fn();
    const initial: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        {
          kind: 'stamp',
          id: 's-a',
          layerId: 'default',
          stampType: 'breath',
          position: { x: 0.2, y: 0.5 },
          scale: 1,
          color: '#141416',
        },
        {
          kind: 'stamp',
          id: 's-b',
          layerId: 'default',
          stampType: 'cutoff',
          position: { x: 0.6, y: 0.5 },
          scale: 1,
          color: '#141416',
        },
      ],
    };

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={initial}
        onChange={onChange}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'eraser' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockRect(root);

    fireEvent.pointerDown(root, { pointerId: 1, clientX: 100, clientY: 353.5 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 300, clientY: 353.5 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 300, clientY: 353.5 });

    expect(onChange).toHaveBeenCalledTimes(1);
    const afterErase = onChange.mock.calls[0][0] as PageAnnotations;
    expect(afterErase.items).toHaveLength(0);
  });
});

describe('Merged geometry, hidden layers, and PDF export assertions', () => {
  function mockRect(el: Element) {
    Object.defineProperty(el, 'getBoundingClientRect', {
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
  }

  it('handles empty/single strokes, corner-preserving smoothing, and cubicSvgPathForPoints', () => {
    expect(smoothStrokePoints([])).toEqual([]);
    expect(smoothStrokePoints([{ x: 0.2, y: 0.3 }])).toEqual([{ x: 0.2, y: 0.3 }]);

    // Sharp turning vertices (>= 35 deg) are pinned with zero inward displacement
    const sharpPoints = [
      { x: 0.1, y: 0.5, p: 0.4 },
      { x: 0.1004, y: 0.5004, p: 0.5 },
      { x: 0.2, y: 0.4, p: 0.6 },
      { x: 0.3, y: 0.6, p: 0.7 },
      { x: 0.4, y: 0.5, p: 0.8 },
    ];
    const smoothedSharp = smoothStrokePoints(sharpPoints, 0.01);
    expect(smoothedSharp).toHaveLength(4);
    expect(smoothedSharp[1]).toEqual({ x: 0.2, y: 0.4, p: 0.6 });
    expect(smoothedSharp[2]).toEqual({ x: 0.3, y: 0.6, p: 0.7 });

    // Gentle low-curvature sweep (< 35 deg) is lightly smoothed (0.15 / 0.70 / 0.15)
    const gentlePoints = [
      { x: 0.1, y: 0.5, p: 0.5 },
      { x: 0.25, y: 0.47, p: 0.5 },
      { x: 0.4, y: 0.49, p: 0.5 },
      { x: 0.55, y: 0.54, p: 0.5 },
    ];
    const smoothedGentle = smoothStrokePoints(gentlePoints, 0.01);
    expect(smoothedGentle).toHaveLength(4);
    expect(smoothedGentle[1].x).toBeCloseTo(0.1 * 0.15 + 0.25 * 0.7 + 0.4 * 0.15, 6);
    expect(smoothedGentle[1].y).toBeCloseTo(0.5 * 0.15 + 0.47 * 0.7 + 0.49 * 0.15, 6);

    // cubicSvgPathForPoints emits exact L at sharp vertices and C on gentle sweeps
    const sharpPts = [
      { x: 0.1, y: 0.2 },
      { x: 0.3, y: 0.5 },
      { x: 0.6, y: 0.3 },
      { x: 0.8, y: 0.4 },
    ];
    const sharpCubic = cubicSvgPathForPoints(sharpPts, 595, 842);
    expect(sharpCubic).toBe('M 59.50 168.40 L 178.50 421.00 L 357.00 252.60 L 476.00 336.80');

    const gentlePts = [
      { x: 0.1, y: 0.5 },
      { x: 0.3, y: 0.46 },
      { x: 0.5, y: 0.48 },
      { x: 0.7, y: 0.54 },
    ];
    const gentleCubic = cubicSvgPathForPoints(gentlePts, 595, 842);
    expect(gentleCubic).toMatch(/^M 59\.50 421\.00 C .+ C .+ L 416\.50 454\.68$/);
  });

  it('R3: preserves crisp vertices on handwritten A, M, and 4 strokes while keeping long slurs smooth and filtering micro-jitter', () => {
    // Letter 'A' peak with dense sampling around apex (0.0008 spacing < 0.0012 default)
    const letterA = [
      { x: 0.2, y: 0.3 },
      { x: 0.2052, y: 0.2807 },
      { x: 0.206, y: 0.28 }, // sharp apex (~150 deg turn), 0.0010 from prev (> 0.0006 floor)
      { x: 0.2068, y: 0.2807 },
      { x: 0.212, y: 0.3 },
    ];
    const smoothedA = smoothStrokePoints(letterA);
    expect(smoothedA.some((pt) => Math.abs(pt.x - 0.206) < 1e-6 && Math.abs(pt.y - 0.28) < 1e-6)).toBe(true);
    const pathA = svgPathForPoints(smoothedA, 1000, 1414);
    expect(pathA).toContain('L 206.00 395.92');

    // Letter 'M' with 3 crisp peaks/valleys
    const letterM = [
      { x: 0.3, y: 0.3 },
      { x: 0.3, y: 0.28 },
      { x: 0.308, y: 0.294 },
      { x: 0.316, y: 0.28 },
      { x: 0.316, y: 0.3 },
    ];
    const smoothedM = smoothStrokePoints(letterM);
    expect(smoothedM).toEqual(letterM);
    expect(svgPathForPoints(smoothedM, 1000, 1000)).toBe(
      'M 300.00 300.00 L 300.00 280.00 L 308.00 294.00 L 316.00 280.00 L 316.00 300.00'
    );
    expect(cubicSvgPathForPoints(smoothedM, 1000, 1000)).toBe(
      'M 300.00 300.00 L 300.00 280.00 L 308.00 294.00 L 316.00 280.00 L 316.00 300.00'
    );

    // Digit '4' with sharp 90-deg corner
    const digit4 = [
      { x: 0.41, y: 0.28 },
      { x: 0.4, y: 0.292 },
      { x: 0.416, y: 0.292 },
    ];
    expect(smoothStrokePoints(digit4)).toEqual(digit4);
    expect(svgPathForPoints(digit4, 1000, 1000)).toBe(
      'M 410.00 280.00 L 400.00 292.00 L 416.00 292.00'
    );

    // Sub-floor micro-jitter (< 0.5 * minDistance) on a straight line is still filtered out
    const jitteryLine = [
      { x: 0.1, y: 0.5 },
      { x: 0.1002, y: 0.5002 },
      { x: 0.1004, y: 0.5 },
      { x: 0.2, y: 0.5 },
    ];
    expect(smoothStrokePoints(jitteryLine)).toEqual([
      { x: 0.1, y: 0.5 },
      { x: 0.2, y: 0.5 },
    ]);

    // Long gentle slur remains smooth (Q in SVG, C in PDF cubic export)
    const slur = [
      { x: 0.1, y: 0.6 },
      { x: 0.2, y: 0.575 },
      { x: 0.35, y: 0.562 },
      { x: 0.5, y: 0.57 },
      { x: 0.65, y: 0.595 },
    ];
    const slurSmoothed = smoothStrokePoints(slur);
    const slurSvg = svgPathForPoints(slurSmoothed, 1000, 1414);
    const slurCubic = cubicSvgPathForPoints(slurSmoothed, 1000, 1414);
    expect(slurSvg).toContain(' Q ');
    expect(slurCubic).toContain(' C ');
  });

  it('tests hitTestItem for slur, bracket, and distant negative cases', () => {
    const slur = {
      kind: 'shape' as const,
      id: 'sh-slur',
      layerId: 'default',
      shapeType: 'slur' as const,
      start: { x: 0.2, y: 0.6 },
      end: { x: 0.6, y: 0.6 },
      control: { x: 0.4, y: 0.5 },
      color: '#d64545',
      width: 0.004,
    };
    expect(hitTestItem(slur, { x: 0.4, y: 0.55 })).toBe(true);
    expect(hitTestItem(slur, { x: 0.4, y: 0.72 })).toBe(false);

    const bracket = {
      kind: 'shape' as const,
      id: 'sh-bracket',
      layerId: 'default',
      shapeType: 'bracket' as const,
      start: { x: 0.1, y: 0.2 },
      end: { x: 0.12, y: 0.5 },
      color: '#141416',
      width: 0.004,
    };
    expect(hitTestItem(bracket, { x: 0.1, y: 0.35 })).toBe(true);
    expect(hitTestItem(bracket, { x: 0.4, y: 0.35 })).toBe(false);

    const text = {
      kind: 'text' as const,
      id: 'txt-1',
      layerId: 'default',
      position: { x: 0.3, y: 0.7 },
      text: 'Crescendo på stämma 2',
      fontSize: 0.023,
      color: '#141416',
    };
    expect(hitTestItem(text, { x: 0.34, y: 0.71 })).toBe(true);
    expect(hitTestItem(text, { x: 0.85, y: 0.9 })).toBe(false);
  });

  it('renders only visible layers and omits hidden-layer ExtGState on 3-page exportAnnotatedPdf', async () => {
    const pageAnnotations: PageAnnotations = {
      scoreId: 'score-layers',
      pageNum: 1,
      layers: [
        { id: 'bass', name: 'Basstämma', visible: true },
        { id: 'hidden-notes', name: 'Dolda anteckningar', visible: false },
      ],
      items: [
        {
          kind: 'text',
          id: 'txt-visible',
          layerId: 'bass',
          position: { x: 0.2, y: 0.3 },
          text: 'Synlig text',
          fontSize: 0.023,
          color: '#141416',
        },
        {
          kind: 'text',
          id: 'txt-hidden',
          layerId: 'hidden-notes',
          position: { x: 0.2, y: 0.5 },
          text: 'Dold text',
          fontSize: 0.023,
          color: '#d64545',
        },
      ],
      updatedAt: '2026-11-22T12:00:00.000Z',
    };

    const { container, rerender } = render(
      <AnnotationCanvas
        pageAnnotations={pageAnnotations}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="bass"
        active={false}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );

    expect(container.textContent).toContain('Synlig text');
    expect(container.textContent).not.toContain('Dold text');

    rerender(
      <AnnotationCanvas
        pageAnnotations={pageAnnotations}
        onChange={vi.fn()}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="bass"
        active={false}
        showAllAnnotations={false}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );
    expect(container.textContent).not.toContain('Synlig text');

    // 3-page PDF export with hidden-only page 2
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const originalBytes = await doc.save();

    const exportedBytes = await exportAnnotatedPdf(originalBytes, [
      {
        scoreId: 'export-check',
        pageNum: 1,
        layers: [{ id: 'default', name: 'Bas', visible: true }],
        items: [
          {
            kind: 'stroke',
            id: 'hl-visible',
            layerId: 'default',
            tool: 'highlighter',
            points: [
              { x: 0.15, y: 0.4 },
              { x: 0.8, y: 0.4 },
            ],
            color: '#f7c948',
            width: 0.024,
            opacity: 0.45,
            multiply: true,
          },
        ],
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
      {
        scoreId: 'export-check',
        pageNum: 2,
        layers: [{ id: 'secret', name: 'Dold', visible: false }],
        items: [
          {
            kind: 'stroke',
            id: 'hl-hidden-page2',
            layerId: 'secret',
            tool: 'highlighter',
            points: [
              { x: 0.2, y: 0.5 },
              { x: 0.7, y: 0.5 },
            ],
            color: '#38bdf8',
            width: 0.024,
            opacity: 0.45,
            multiply: true,
          },
        ],
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
    ]);

    expect(new TextDecoder().decode(exportedBytes.slice(0, 5))).toBe('%PDF-');
    const reloaded = await PDFDocument.load(exportedBytes);
    expect(reloaded.getPageCount()).toBe(3);
    const page2ExtGState = reloaded
      .getPage(1)
      .node.Resources()
      ?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
    expect(page2ExtGState).toBeUndefined();
  });

  it('closes only StampPalette on Escape without bubbling to outer window Escape handlers', () => {
    const outerEscape = vi.fn();
    window.addEventListener('keydown', outerEscape);
    const onClose = vi.fn();

    render(
      <StampPalette
        open={true}
        language="sv"
        activeStamp="breath"
        onSelectStamp={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outerEscape).not.toHaveBeenCalled();

    window.removeEventListener('keydown', outerEscape);
  });

  it('blocks drawing when hidden, commits text on outside tap/exit, re-pinches, sanitizes colors, and resets undo on restoreEpoch', () => {
    const onChange = vi.fn();
    const onPinchPanStart = vi.fn();
    const onPinchPanEnd = vi.fn();

    // 1. Blocks drawing when showAllAnnotations is false
    const { container, rerender } = render(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={createDefaultAnnotationToolState()}
        activeLayerId="default"
        active={true}
        showAllAnnotations={false}
        language="sv"
        pageWidth={500}
        pageHeight={707}
        onPinchPanStart={onPinchPanStart}
        onPinchPanEnd={onPinchPanEnd}
      />,
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockRect(root);
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 150, clientY: 100 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 150, clientY: 100 });
    expect(onChange).not.toHaveBeenCalled();

    // 2. Re-pinch calls onPinchPanStart again when 2nd finger returns
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(root, { pointerId: 2, clientX: 200, clientY: 200 });
    expect(onPinchPanStart).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 200, clientY: 200 });
    expect(onPinchPanEnd).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(root, { pointerId: 3, clientX: 220, clientY: 220 });
    expect(onPinchPanStart).toHaveBeenCalledTimes(2);
    fireEvent.pointerUp(root, { pointerId: 3, clientX: 220, clientY: 220 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 100, clientY: 100 });

    // 3. Sanitizes unsafe SVG colors
    rerender(
      <AnnotationCanvas
        pageAnnotations={{
          ...makeBasePageAnnotations(),
          items: [
            {
              kind: 'stroke',
              id: 'evil-stroke',
              layerId: 'default',
              tool: 'pen',
              points: [
                { x: 0.1, y: 0.2 },
                { x: 0.3, y: 0.4 },
              ],
              color: 'url(#evil)',
              width: 0.004,
              opacity: 1,
            },
          ],
        }}
        onChange={onChange}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'text' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />,
    );
    const pathEl = container.querySelector('path');
    expect(pathEl?.getAttribute('stroke')).toBe('#141416');

    // 4. Outside tap commits non-empty text
    fireEvent.pointerDown(root, { pointerId: 4, clientX: 100, clientY: 140 });
    fireEvent.pointerUp(root, { pointerId: 4, clientX: 100, clientY: 140 });
    fireEvent.change(screen.getByPlaceholderText('Skriv anteckning...'), {
      target: { value: 'Andas!' },
    });
    fireEvent.pointerDown(root, { pointerId: 5, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(root, { pointerId: 5, clientX: 300, clientY: 300 });
    expect(onChange).toHaveBeenCalledTimes(1);
    const committed = onChange.mock.calls[0][0] as PageAnnotations;
    expect(committed.items.some((i) => i.kind === 'text' && i.text === 'Andas!')).toBe(true);

    // 5. useAnnotationSession clears past/future on restoreEpoch and localizes default layer
    function EpochHarness({ epoch }: { epoch: number }) {
      const [anns, setAnns] = useState<PageAnnotations>(makeBasePageAnnotations());
      const session = useAnnotationSession({
        pageAnnotations: anns,
        onCommit: setAnns,
        language: 'en',
        restoreEpoch: epoch,
      });
      return (
        <div>
          <span data-testid="layer-name">{session.layers[0].name}</span>
          <span data-testid="can-undo">{String(session.canUndo)}</span>
          <button type="button" onClick={() => session.addLayer('Extra')}>
            add
          </button>
        </div>
      );
    }

    const { rerender: rerenderEpoch } = render(<EpochHarness epoch={0} />);
    expect(screen.getByTestId('layer-name').textContent).toBe('Annotations');
    fireEvent.click(screen.getByText('add'));
    expect(screen.getByTestId('can-undo').textContent).toBe('true');

    rerenderEpoch(<EpochHarness epoch={1} />);
    expect(screen.getByTestId('can-undo').textContent).toBe('false');
  });
});

describe('F4: per-tool opacity sliders, i18n, and controlled useAnnotationSession', () => {
  it('validates clampToolOpacity, resolveOpacityValue, and resolveAnnotationOpacity defaults and edge cases', () => {
    expect(clampToolOpacity(undefined, 0.48)).toBe(0.48);
    expect(clampToolOpacity(Number.NaN, 0.48)).toBe(0.48);
    expect(clampToolOpacity(0.02, 1)).toBe(0.1);
    expect(clampToolOpacity(1.5, 0.48)).toBe(1);
    expect(clampToolOpacity(0.48, 1)).toBe(0.48);

    expect(resolveOpacityValue(0, 1)).toBe(0);
    expect(resolveOpacityValue(-0.5, 1)).toBe(0);
    expect(resolveOpacityValue(2.5, 0.48)).toBe(1);
    expect(resolveOpacityValue(undefined, 0.48)).toBe(0.48);
    expect(resolveOpacityValue(Number.NaN, 0.48)).toBe(0.48);

    expect(
      resolveAnnotationOpacity({
        kind: 'stroke',
        id: 'hl-legacy',
        layerId: 'default',
        tool: 'highlighter',
        points: [{ x: 0.1, y: 0.1 }],
        color: '#f7c948',
        width: 0.024,
      })
    ).toBe(0.48);
    expect(
      resolveAnnotationOpacity({
        kind: 'stroke',
        id: 'pen-legacy',
        layerId: 'default',
        tool: 'pen',
        points: [{ x: 0.1, y: 0.1 }],
        color: '#d64545',
        width: 0.004,
      })
    ).toBe(1);
    expect(
      resolveAnnotationOpacity({
        kind: 'shape',
        id: 'sh-zero',
        layerId: 'default',
        shapeType: 'line',
        start: { x: 0.1, y: 0.1 },
        end: { x: 0.4, y: 0.1 },
        color: '#d64545',
        width: 0.004,
        opacity: 0,
      })
    ).toBe(0);
    expect(
      resolveAnnotationOpacity({
        kind: 'stamp',
        id: 'st-nan',
        layerId: 'default',
        stampType: 'fermata',
        position: { x: 0.5, y: 0.5 },
        scale: 1,
        color: '#141416',
        opacity: Number.NaN,
      })
    ).toBe(1);
    expect(
      resolveAnnotationOpacity({
        kind: 'text',
        id: 'tx-high',
        layerId: 'default',
        position: { x: 0.2, y: 0.2 },
        text: 'Forte',
        fontSize: 0.023,
        color: '#141416',
        opacity: 2.5,
      })
    ).toBe(1);
  });

  it('renders separate 10%-100% opacity sliders per tool, hides on select/eraser, and translates Opacity in English', () => {
    function ToolbarHarness({ language = 'sv' }: { language?: 'sv' | 'en' }) {
      const [toolState, setToolState] = useState<AnnotationToolState>(() =>
        createDefaultAnnotationToolState()
      );
      return (
        <div>
          <span data-testid="hl-op">{toolState.highlighterOpacity}</span>
          <span data-testid="pen-op">{toolState.penOpacity}</span>
          <span data-testid="shape-op">{toolState.shapeOpacity}</span>
          <AnnotationToolbar
            language={language}
            toolState={toolState}
            onToolStateChange={setToolState}
            layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
            activeLayerId="default"
            onSelectLayer={vi.fn()}
            onAddLayer={vi.fn()}
            onToggleLayerVisibility={vi.fn()}
            onRenameLayer={vi.fn()}
            onDeleteLayer={vi.fn()}
            canUndo={false}
            canRedo={false}
            onUndo={vi.fn()}
            onRedo={vi.fn()}
            showAllAnnotations={true}
            onToggleShowAllAnnotations={vi.fn()}
            onOpenStampPalette={vi.fn()}
            onDone={vi.fn()}
          />
        </div>
      );
    }

    const { rerender } = render(<ToolbarHarness language="sv" />);

    // Highlighter defaults to 48%
    const hlSlider = screen.getByLabelText('Transparens: Stämmarkering') as HTMLInputElement;
    expect(hlSlider.min).toBe('10');
    expect(hlSlider.max).toBe('100');
    expect(hlSlider.value).toBe('48');
    expect(screen.getByText('48%')).toBeTruthy();

    // Pen defaults to 100%, editing pen opacity preserves highlighter & shape opacity
    fireEvent.click(screen.getByLabelText('Penna'));
    const penSlider = screen.getByLabelText('Transparens: Penna') as HTMLInputElement;
    expect(penSlider.value).toBe('100');
    fireEvent.change(penSlider, { target: { value: '60' } });
    expect(screen.getByTestId('pen-op').textContent).toBe('0.6');
    expect(screen.getByTestId('hl-op').textContent).toBe('0.48');
    expect(screen.getByTestId('shape-op').textContent).toBe('1');

    // Clamp extreme out-of-range inputs
    fireEvent.change(penSlider, { target: { value: '5' } });
    expect(screen.getByTestId('pen-op').textContent).toBe('0.1');
    fireEvent.change(penSlider, { target: { value: '140' } });
    expect(screen.getByTestId('pen-op').textContent).toBe('1');

    // Shape, Stamp, and Text all expose sliders defaulting to 100%
    fireEvent.click(screen.getByLabelText('Former'));
    expect((screen.getByLabelText('Transparens: Former') as HTMLInputElement).value).toBe('100');

    fireEvent.click(screen.getByLabelText('Stämplar'));
    expect((screen.getByLabelText('Transparens: Stämplar') as HTMLInputElement).value).toBe('100');

    fireEvent.click(screen.getByLabelText('Text'));
    expect((screen.getByLabelText('Transparens: Text') as HTMLInputElement).value).toBe('100');

    // Select and Eraser do NOT render an opacity slider
    fireEvent.click(screen.getByLabelText('Välj'));
    expect(document.querySelector('.notl-sare-opacity-slider')).toBeNull();
    fireEvent.click(screen.getByLabelText('Suddgummi'));
    expect(document.querySelector('.notl-sare-opacity-slider')).toBeNull();

    // English translation uses 'Opacity'
    expect(ANNOTATION_I18N.en.opacity.label).toBe('Opacity');
    rerender(<ToolbarHarness language="en" />);
    fireEvent.click(screen.getByLabelText('Highlighter'));
    expect(screen.getByLabelText('Opacity: Highlighter')).toBeTruthy();
  });

  it('supports controlled toolState without emitting onToolStateChange on mount or restoreEpoch', () => {
    const onToolStateChange = vi.fn();
    const initialControlled: AnnotationToolState = {
      ...createDefaultAnnotationToolState(),
      tool: 'pen',
      penOpacity: 0.72,
    };

    function ControlledHarness({
      toolState,
      epoch,
    }: {
      toolState: AnnotationToolState;
      epoch: number;
    }) {
      const [anns, setAnns] = useState<PageAnnotations>(makeBasePageAnnotations());
      const session = useAnnotationSession({
        pageAnnotations: anns,
        onCommit: setAnns,
        language: 'sv',
        restoreEpoch: epoch,
        toolState,
        onToolStateChange,
      });
      return (
        <div>
          <span data-testid="ctrl-tool">{session.toolState.tool}</span>
          <span data-testid="ctrl-op">{session.toolState.penOpacity}</span>
          <button
            type="button"
            onClick={() =>
              session.setToolState({
                ...session.toolState,
                penOpacity: 0.35,
              })
            }
          >
            change-op
          </button>
        </div>
      );
    }

    const { rerender } = render(
      <ControlledHarness toolState={initialControlled} epoch={0} />
    );
    expect(screen.getByTestId('ctrl-tool').textContent).toBe('pen');
    expect(screen.getByTestId('ctrl-op').textContent).toBe('0.72');
    expect(onToolStateChange).not.toHaveBeenCalled();

    rerender(<ControlledHarness toolState={initialControlled} epoch={1} />);
    expect(onToolStateChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('change-op'));
    expect(onToolStateChange).toHaveBeenCalledTimes(1);
    expect(onToolStateChange.mock.calls[0][0].penOpacity).toBe(0.35);
    // Controlled prop was not replaced internally until parent updates it
    expect(screen.getByTestId('ctrl-op').textContent).toBe('0.72');
  });
});

describe('F5: AnnotationCanvas opacity creation, rendering, legacy fallback, and clamping', () => {
  function mockCanvasRect(el: Element) {
    Object.defineProperty(el, 'getBoundingClientRect', {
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
  }

  it('attaches active tool opacity on creation across all 5 tools and preserves opacity when editing existing text', () => {
    const onChange = vi.fn();
    const customToolState: AnnotationToolState = {
      ...createDefaultAnnotationToolState(),
      tool: 'highlighter',
      highlighterOpacity: 0.35,
      penOpacity: 0.62,
      shapeType: 'line',
      shapeOpacity: 0.5,
      stampType: 'breath',
      stampOpacity: 0.7,
      textOpacity: 0.8,
    };

    const { container, rerender } = render(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={customToolState}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockCanvasRect(root);

    // 1. Highlighter stroke + draft opacity
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 150, clientY: 100 });
    const draftHlPath = container.querySelector('.notl-sare-annotation-svg--highlighter path');
    expect(draftHlPath?.getAttribute('stroke-opacity')).toBe('0.35');
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 200, clientY: 100 });
    expect((onChange.mock.calls[0][0] as PageAnnotations).items[0].opacity).toBe(0.35);

    // 2. Pen stroke
    rerender(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={{ ...customToolState, tool: 'pen' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    fireEvent.pointerDown(root, { pointerId: 2, clientX: 50, clientY: 200 });
    fireEvent.pointerMove(root, { pointerId: 2, clientX: 150, clientY: 200 });
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 200, clientY: 200 });
    expect((onChange.mock.calls[1][0] as PageAnnotations).items[0].opacity).toBe(0.62);

    // 3. Shape
    rerender(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={{ ...customToolState, tool: 'shape' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    fireEvent.pointerDown(root, { pointerId: 3, clientX: 50, clientY: 300 });
    fireEvent.pointerMove(root, { pointerId: 3, clientX: 200, clientY: 300 });
    fireEvent.pointerUp(root, { pointerId: 3, clientX: 200, clientY: 300 });
    expect((onChange.mock.calls[2][0] as PageAnnotations).items[0].opacity).toBe(0.5);

    // 4. Stamp
    rerender(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={{ ...customToolState, tool: 'stamp' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    fireEvent.pointerDown(root, { pointerId: 4, clientX: 250, clientY: 350 });
    fireEvent.pointerUp(root, { pointerId: 4, clientX: 250, clientY: 350 });
    expect((onChange.mock.calls[3][0] as PageAnnotations).items[0].opacity).toBe(0.7);

    // 5. New text
    rerender(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={onChange}
        toolState={{ ...customToolState, tool: 'text' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    fireEvent.pointerDown(root, { pointerId: 5, clientX: 100, clientY: 150 });
    fireEvent.pointerUp(root, { pointerId: 5, clientX: 100, clientY: 150 });
    fireEvent.change(screen.getByPlaceholderText('Skriv anteckning...'), {
      target: { value: 'Mjukt' },
    });
    fireEvent.click(screen.getByText('Spara'));
    const createdText = (onChange.mock.calls[4][0] as PageAnnotations).items[0];
    expect(createdText.opacity).toBe(0.8);

    // 6. Editing existing text preserves its original opacity even if toolState.textOpacity changed
    const existingTextPage: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        {
          kind: 'text',
          id: 'tx-keep',
          layerId: 'default',
          position: { x: 0.2, y: 0.2 },
          text: 'Original',
          fontSize: 0.023,
          color: '#141416',
          opacity: 0.45,
        },
      ],
    };
    rerender(
      <AnnotationCanvas
        pageAnnotations={existingTextPage}
        onChange={onChange}
        toolState={{ ...customToolState, tool: 'text', textOpacity: 0.95 }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    fireEvent.pointerDown(root, { pointerId: 6, clientX: 115, clientY: 148 });
    fireEvent.pointerUp(root, { pointerId: 6, clientX: 115, clientY: 148 });
    fireEvent.change(screen.getByPlaceholderText('Skriv anteckning...'), {
      target: { value: 'Uppdaterad' },
    });
    fireEvent.click(screen.getByText('Spara'));
    const editedText = (onChange.mock.calls[5][0] as PageAnnotations).items[0];
    expect(editedText.opacity).toBe(0.45);
  });

  it('emits numeric SVG opacity attributes for 1.0, legacy undefined, explicit 0, and clamped NaN/out-of-range items', () => {
    const page: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        // Legacy highlighter (undefined -> 0.48)
        {
          kind: 'stroke',
          id: 'hl-legacy',
          layerId: 'default',
          tool: 'highlighter',
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.4, y: 0.1 },
          ],
          color: '#f7c948',
          width: 0.024,
        },
        // Explicit 1.0 pen & legacy pen
        {
          kind: 'stroke',
          id: 'pen-1',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.4, y: 0.2 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: 1,
        },
        {
          kind: 'stroke',
          id: 'pen-nan',
          layerId: 'default',
          tool: 'pen',
          points: [
            { x: 0.1, y: 0.25 },
            { x: 0.4, y: 0.25 },
          ],
          color: '#d64545',
          width: 0.004,
          opacity: Number.NaN,
        },
        // All 5 shapes covering 0, 1, legacy, -0.5, 2.5
        {
          kind: 'shape',
          id: 'sh-line',
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.3 },
          end: { x: 0.4, y: 0.3 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0,
        },
        {
          kind: 'shape',
          id: 'sh-bracket',
          layerId: 'default',
          shapeType: 'bracket',
          start: { x: 0.1, y: 0.35 },
          end: { x: 0.12, y: 0.45 },
          color: '#2563eb',
          width: 0.004,
        },
        {
          kind: 'shape',
          id: 'sh-circle',
          layerId: 'default',
          shapeType: 'circle',
          start: { x: 0.3, y: 0.45 },
          end: { x: 0.36, y: 0.45 },
          color: '#2563eb',
          width: 0.004,
          opacity: 2.5,
        },
        {
          kind: 'shape',
          id: 'sh-oval',
          layerId: 'default',
          shapeType: 'oval',
          start: { x: 0.5, y: 0.4 },
          end: { x: 0.7, y: 0.5 },
          color: '#2563eb',
          width: 0.004,
          opacity: -0.5,
        },
        {
          kind: 'shape',
          id: 'sh-slur',
          layerId: 'default',
          shapeType: 'slur',
          start: { x: 0.2, y: 0.55 },
          end: { x: 0.6, y: 0.55 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.55,
        },
        // Stamp & Text
        {
          kind: 'stamp',
          id: 'st-legacy',
          layerId: 'default',
          stampType: 'breath',
          position: { x: 0.25, y: 0.7 },
          scale: 1,
          color: '#141416',
        },
        {
          kind: 'text',
          id: 'tx-explicit',
          layerId: 'default',
          position: { x: 0.5, y: 0.75 },
          text: 'Piano',
          fontSize: 0.023,
          color: '#141416',
          opacity: 0.33,
        },
      ],
    };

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
      />
    );

    expect(container.innerHTML).not.toContain('NaN');

    const hlPath = container.querySelector('.notl-sare-annotation-svg--highlighter > path');
    expect(hlPath?.getAttribute('stroke-opacity')).toBe('0.48');

    const fgSvg = container.querySelector(
      '.notl-sare-annotation-svg:not(.notl-sare-annotation-svg--highlighter)'
    )!;
    const fgPaths = fgSvg.querySelectorAll(':scope > path');
    // 2 pen paths + bracket + slur = 4 paths
    expect(fgPaths).toHaveLength(4);
    expect(fgPaths[0].getAttribute('stroke-opacity')).toBe('1');
    expect(fgPaths[1].getAttribute('stroke-opacity')).toBe('1');
    expect(fgPaths[2].getAttribute('stroke-opacity')).toBe('1');
    expect(fgPaths[3].getAttribute('stroke-opacity')).toBe('0.55');

    expect(fgSvg.querySelector('line')?.getAttribute('stroke-opacity')).toBe('0');
    expect(fgSvg.querySelector('circle')?.getAttribute('stroke-opacity')).toBe('1');
    expect(fgSvg.querySelector('ellipse')?.getAttribute('stroke-opacity')).toBe('0');

    const groups = fgSvg.querySelectorAll(':scope > g');
    expect(groups).toHaveLength(2);
    expect(groups[0].getAttribute('opacity')).toBe('1');
    expect(groups[1].getAttribute('opacity')).toBe('0.33');
  });

  it('keeps low-opacity (0.1) and zero-opacity items selectable via select tool', () => {
    const onChange = vi.fn();
    const page: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        {
          kind: 'stamp',
          id: 'st-low',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.5, y: 0.5 },
          scale: 1,
          color: '#141416',
          opacity: 0.1,
        },
      ],
    };

    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={page}
        onChange={onChange}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'select' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={500}
        pageHeight={707}
      />
    );
    const root = container.querySelector('.notl-sare-annotation-root')!;
    mockCanvasRect(root);

    fireEvent.pointerDown(root, { pointerId: 1, clientX: 250, clientY: 353.5 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 250, clientY: 353.5 });

    fireEvent.click(screen.getByLabelText('Ta bort'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0][0] as PageAnnotations).items).toHaveLength(0);
  });
});

describe('Annotations unified Tooltip migration', () => {
  it('renders unified [role="tooltip"] without native title attributes across toolbar, palette, and selection handles', () => {
    const pageWithStamp: PageAnnotations = {
      ...makeBasePageAnnotations(),
      items: [
        {
          kind: 'stamp',
          id: 'st-tip',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.5, y: 0.5 },
          scale: 1,
          color: '#141416',
        },
      ],
    };

    const { container } = render(
      <div>
        <AnnotationToolbar
          language="sv"
          toolState={{ ...createDefaultAnnotationToolState(), tool: 'select' }}
          onToolStateChange={() => {}}
          layers={pageWithStamp.layers}
          activeLayerId="default"
          onSelectLayer={() => {}}
          onAddLayer={() => {}}
          onToggleLayerVisibility={() => {}}
          canUndo={false}
          canRedo={false}
          onUndo={() => {}}
          onRedo={() => {}}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={() => {}}
          onOpenStampPalette={() => {}}
          onExportPdf={() => {}}
          onDone={() => {}}
        />
        <StampPalette
          open={true}
          language="sv"
          activeStamp="fermata"
          onSelectStamp={() => {}}
          onClose={() => {}}
        />
        <AnnotationCanvas
          pageAnnotations={pageWithStamp}
          onChange={() => {}}
          toolState={{ ...createDefaultAnnotationToolState(), tool: 'select' }}
          activeLayerId="default"
          active={true}
          showAllAnnotations={true}
          language="sv"
          pageWidth={500}
          pageHeight={707}
        />
      </div>
    );

    expect(container.querySelectorAll('[title]')).toHaveLength(0);

    const penBtn = screen.getByLabelText('Penna');
    fireEvent.mouseEnter(penBtn.parentElement!);
    expect(screen.getByRole('tooltip').textContent).toBe('Penna');
    fireEvent.mouseLeave(penBtn.parentElement!);

    const closePaletteBtn = screen.getByLabelText('Stäng');
    fireEvent.mouseEnter(closePaletteBtn.parentElement!);
    expect(screen.getByRole('tooltip').textContent).toBe('Stäng');
    fireEvent.mouseLeave(closePaletteBtn.parentElement!);

    const root = container.querySelector('.notl-sare-annotation-root')!;
    Object.defineProperty(root, 'getBoundingClientRect', {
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
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 250, clientY: 353.5 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 250, clientY: 353.5 });

    const deleteHandle = screen.getByLabelText('Ta bort');
    fireEvent.mouseEnter(deleteHandle.parentElement!);
    expect(screen.getByRole('tooltip').textContent).toBe('Ta bort');
  });
});

describe('Annotations viewport-safe popover positioning', () => {
  it('positions layers popover below/above tall wrapped toolbars without clipping on tablet and desktop, and closes on Escape / outside pointerdown', () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 420 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 });

    try {
      const { container, rerender } = render(
        <AnnotationToolbar
          language="sv"
          toolState={createDefaultAnnotationToolState()}
          onToolStateChange={() => {}}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={() => {}}
          onAddLayer={() => {}}
          onToggleLayerVisibility={() => {}}
          canUndo={false}
          canRedo={false}
          onUndo={() => {}}
          onRedo={() => {}}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={() => {}}
          onOpenStampPalette={() => {}}
          dockPosition="top"
          onDone={() => {}}
        />,
      );

      const toolbar = container.querySelector('.notl-sare-ann-toolbar') as HTMLElement;
      const layersBtn = screen.getByLabelText('Lager');
      Object.defineProperty(toolbar, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          top: 10,
          left: 8,
          right: 412,
          bottom: 210,
          width: 404,
          height: 200,
          x: 8,
          y: 10,
          toJSON: () => ({}),
        }),
      });
      Object.defineProperty(layersBtn, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          top: 66,
          left: 340,
          right: 388,
          bottom: 114,
          width: 48,
          height: 48,
          x: 340,
          y: 66,
          toJSON: () => ({}),
        }),
      });

      fireEvent.click(layersBtn);

      const popover = screen.getByRole('dialog', { name: 'Lager' });
      const leftPx = parseInt(popover.style.left, 10);
      const topPx = parseInt(popover.style.top, 10);
      const maxWidthPx = parseInt(popover.style.maxWidth, 10);
      const maxHeightPx = parseInt(popover.style.maxHeight, 10);

      // Top-docked tall toolbar (bottom=210) -> popover opens below at 218 with horizontal clamping inside [12, 408]
      expect(topPx).toBe(218);
      expect(leftPx).toBeGreaterThanOrEqual(12);
      expect(leftPx + 360).toBeLessThanOrEqual(420 - 12);
      expect(maxWidthPx).toBe(420 - 24);
      expect(topPx + maxHeightPx).toBeLessThanOrEqual(700 - 12);
      expect(popover.style.transform).toBe('none');

      // Switch to bottom dock with tall toolbar near bottom (top=480) -> popover sits above toolbar without overflowing top
      Object.defineProperty(toolbar, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          top: 480,
          left: 8,
          right: 412,
          bottom: 690,
          width: 404,
          height: 210,
          x: 8,
          y: 480,
          toJSON: () => ({}),
        }),
      });
      rerender(
        <AnnotationToolbar
          language="sv"
          toolState={createDefaultAnnotationToolState()}
          onToolStateChange={() => {}}
          layers={[{ id: 'default', name: 'Anteckningar', visible: true }]}
          activeLayerId="default"
          onSelectLayer={() => {}}
          onAddLayer={() => {}}
          onToggleLayerVisibility={() => {}}
          canUndo={false}
          canRedo={false}
          onUndo={() => {}}
          onRedo={() => {}}
          showAllAnnotations={true}
          onToggleShowAllAnnotations={() => {}}
          onOpenStampPalette={() => {}}
          dockPosition="bottom"
          onDone={() => {}}
        />,
      );

      const bottomPx = parseInt(popover.style.bottom, 10);
      const bottomMaxH = parseInt(popover.style.maxHeight, 10);
      expect(bottomPx).toBe(700 - 480 + 8);
      expect(bottomMaxH).toBeLessThanOrEqual(700 - bottomPx - 12);
      expect(bottomMaxH).toBe(460);

      // Escape closes layers popover
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Lager' })).toBeNull();

      // Re-open and click outside to close
      fireEvent.click(layersBtn);
      expect(screen.getByRole('dialog', { name: 'Lager' })).toBeTruthy();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole('dialog', { name: 'Lager' })).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origW });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origH });
    }
  });

  it('clamps inline text popover within page bounds near right/bottom corner on narrow 420px tablet page', () => {
    const { container } = render(
      <AnnotationCanvas
        pageAnnotations={makeBasePageAnnotations()}
        onChange={() => {}}
        toolState={{ ...createDefaultAnnotationToolState(), tool: 'text' }}
        activeLayerId="default"
        active={true}
        showAllAnnotations={true}
        language="sv"
        pageWidth={420}
        pageHeight={600}
      />,
    );

    const root = container.querySelector('.notl-sare-annotation-root')!;
    Object.defineProperty(root, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 420,
        height: 600,
        right: 420,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    // Tap near bottom-right corner (410, 590)
    fireEvent.pointerDown(root, { pointerId: 1, clientX: 410, clientY: 590 });
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 410, clientY: 590 });

    const popover = container.querySelector('.notl-sare-text-popover') as HTMLElement;
    expect(popover).toBeTruthy();
    const leftPx = parseInt(popover.style.left, 10);
    const topPx = parseInt(popover.style.top, 10);
    const widthPx = parseInt(popover.style.width, 10);

    expect(leftPx).toBeGreaterThanOrEqual(8);
    expect(topPx).toBeGreaterThanOrEqual(8);
    expect(widthPx).toBe(280);
    expect(leftPx + widthPx).toBeLessThanOrEqual(420 - 8);
    expect(topPx + 152).toBeLessThanOrEqual(600 - 8);
  });
});
