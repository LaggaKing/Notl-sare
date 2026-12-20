import { describe, expect, it } from 'vitest';
import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
  degrees,
} from 'pdf-lib';
import type { AnnotationItem, PageAnnotations } from '../types';
import {
  EncryptedPdfError,
  exportAnnotatedPdf,
  getPageMetrics,
  mapVisualNormToPdfPoint,
  MAX_PDF_BYTES,
} from './pdfExport';

function extractContentStreamStrings(pdfDoc: PDFDocument, pageIndex: number): string {
  const page = pdfDoc.getPages()[pageIndex];
  const contents = page.node.Contents();
  if (!contents) return '';
  const decoder = new TextDecoder('latin1');
  const decodeStream = (stream: unknown): string => {
    if (stream instanceof PDFRawStream) {
      return decoder.decode(decodePDFRawStream(stream).decode());
    }
    if (stream && typeof stream === 'object' && 'contents' in stream && stream.contents instanceof Uint8Array) {
      return decoder.decode(stream.contents);
    }
    return '';
  };

  if ('asArray' in contents && typeof contents.asArray === 'function') {
    return contents
      .asArray()
      .map((ref) => decodeStream(pdfDoc.context.lookup(ref)))
      .join('\n');
  }
  return decodeStream(contents);
}

describe('pdfExport coordinate rotation & encryption handling', () => {
  it('maps visual normalized coordinates accurately across 0, 90, 180, and 270 degree rotations', async () => {
    const doc = await PDFDocument.create();
    const p0 = doc.addPage([200, 400]);
    p0.setRotation(degrees(0));
    const p90 = doc.addPage([200, 400]);
    p90.setRotation(degrees(90));
    const p180 = doc.addPage([200, 400]);
    p180.setRotation(degrees(180));
    const p270 = doc.addPage([200, 400]);
    p270.setRotation(degrees(270));

    const m0 = getPageMetrics(p0);
    expect(m0.pageW).toBe(200);
    expect(m0.pageH).toBe(400);
    expect(mapVisualNormToPdfPoint({ x: 0.25, y: 0.1 }, m0)).toEqual({ x: 50, y: 360 });

    const m90 = getPageMetrics(p90);
    expect(m90.pageW).toBe(400);
    expect(m90.pageH).toBe(200);
    expect(mapVisualNormToPdfPoint({ x: 0, y: 0 }, m90)).toEqual({ x: 0, y: 0 });
    expect(mapVisualNormToPdfPoint({ x: 1, y: 0 }, m90)).toEqual({ x: 0, y: 400 });
    expect(mapVisualNormToPdfPoint({ x: 0.25, y: 0.1 }, m90)).toEqual({ x: 20, y: 100 });

    const m180 = getPageMetrics(p180);
    expect(m180.pageW).toBe(200);
    expect(m180.pageH).toBe(400);
    expect(mapVisualNormToPdfPoint({ x: 0, y: 0 }, m180)).toEqual({ x: 200, y: 0 });
    expect(mapVisualNormToPdfPoint({ x: 0.25, y: 0.1 }, m180)).toEqual({ x: 150, y: 40 });

    const m270 = getPageMetrics(p270);
    expect(m270.pageW).toBe(400);
    expect(m270.pageH).toBe(200);
    expect(mapVisualNormToPdfPoint({ x: 0, y: 0 }, m270)).toEqual({ x: 200, y: 400 });
    expect(mapVisualNormToPdfPoint({ x: 1, y: 0 }, m270)).toEqual({ x: 200, y: 0 });
    expect(mapVisualNormToPdfPoint({ x: 0.25, y: 0.1 }, m270)).toEqual({ x: 180, y: 300 });
  });

  it('bakes annotations onto 90, 180, and 270 degree rotated PDF pages using matching CTM transforms', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 400]).setRotation(degrees(90));
    doc.addPage([200, 400]).setRotation(degrees(180));
    doc.addPage([200, 400]).setRotation(degrees(270));
    const originalBytes = await doc.save();

    const makePageAnn = (pageNum: number): PageAnnotations => ({
      scoreId: 's1',
      pageNum,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'shape',
          id: `line-${pageNum}`,
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.2 },
          end: { x: 0.8, y: 0.2 },
          color: '#d64545',
          width: 0.005,
        },
        {
          kind: 'text',
          id: `text-${pageNum}`,
          layerId: 'default',
          position: { x: 0.2, y: 0.3 },
          text: 'Andas!',
          fontSize: 0.03,
          color: '#141416',
        },
      ],
      updatedAt: '',
    });

    const exportedBytes = await exportAnnotatedPdf(originalBytes, [
      makePageAnn(1),
      makePageAnn(2),
      makePageAnn(3),
    ]);
    const reloaded = await PDFDocument.load(exportedBytes);

    expect(extractContentStreamStrings(reloaded, 0)).toContain('0 1 -1 0 200 0 cm');
    expect(extractContentStreamStrings(reloaded, 1)).toContain('-1 0 0 -1 200 400 cm');
    expect(extractContentStreamStrings(reloaded, 2)).toContain('0 -1 1 0 0 400 cm');
  });

  it('rejects encrypted PDFs with EncryptedPdfError and enforces MAX_PDF_BYTES', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 300]);
    const plainBytes = await doc.save({ useObjectStreams: false });

    const plainText = new TextDecoder('latin1').decode(plainBytes);
    const encryptedStub = plainText.replace(
      '/Root ',
      '/Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 >> /Root ',
    );
    const encryptedBytes = Uint8Array.from(encryptedStub, (ch) => ch.charCodeAt(0));

    await expect(exportAnnotatedPdf(encryptedBytes, [])).rejects.toBeInstanceOf(
      EncryptedPdfError,
    );

    const fakeHuge = { byteLength: MAX_PDF_BYTES + 1 } as unknown as Uint8Array;
    await expect(exportAnnotatedPdf(fakeHuge, [])).rejects.toThrow(/200 MB/);
  });
});

interface ExtGStateSnapshot {
  ca?: number;
  CA?: number;
  BM?: string;
}

async function exportSingleItemAndReadExtGStates(
  item: AnnotationItem,
): Promise<ExtGStateSnapshot[]> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  const originalBytes = await doc.save();

  const exportedBytes = await exportAnnotatedPdf(originalBytes, [
    {
      scoreId: 'extgstate-check',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [item],
      updatedAt: '',
    },
  ]);

  const reloaded = await PDFDocument.load(exportedBytes);
  const extGState = reloaded
    .getPage(0)
    .node.Resources()
    ?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  if (!extGState) return [];

  return extGState.entries().map(([, ref]) => {
    const dict = reloaded.context.lookup(ref, PDFDict);
    const caObj = dict.get(PDFName.of('ca'));
    const CAObj = dict.get(PDFName.of('CA'));
    const bmObj = dict.get(PDFName.of('BM'));
    return {
      ...(caObj instanceof PDFNumber ? { ca: caObj.asNumber() } : {}),
      ...(CAObj instanceof PDFNumber ? { CA: CAObj.asNumber() } : {}),
      ...(bmObj ? { BM: bmObj.toString() } : {}),
    };
  });
}

describe('F5: pdfExport per-item opacity and ExtGState verification', () => {
  it('applies legacy defaults (0.48 highlighter / 1 pen), explicit 0, NaN fallback, clamping, and rgba alpha scaling on strokes', async () => {
    const legacyHl = await exportSingleItemAndReadExtGStates({
      kind: 'stroke',
      id: 'hl-legacy',
      layerId: 'default',
      tool: 'highlighter',
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.8, y: 0.2 },
      ],
      color: '#f7c948',
      width: 0.024,
    });
    expect(legacyHl).toHaveLength(1);
    expect(legacyHl[0].CA).toBeCloseTo(0.48, 4);
    expect(legacyHl[0].BM).toBe('/Multiply');

    const nanHl = await exportSingleItemAndReadExtGStates({
      kind: 'stroke',
      id: 'hl-nan',
      layerId: 'default',
      tool: 'highlighter',
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.8, y: 0.2 },
      ],
      color: '#f7c948',
      width: 0.024,
      opacity: Number.NaN,
    });
    expect(nanHl[0].CA).toBeCloseTo(0.48, 4);

    const zeroPen = await exportSingleItemAndReadExtGStates({
      kind: 'stroke',
      id: 'pen-zero',
      layerId: 'default',
      tool: 'pen',
      points: [
        { x: 0.1, y: 0.3 },
        { x: 0.6, y: 0.3 },
      ],
      color: '#d64545',
      width: 0.004,
      opacity: 0,
    });
    expect(zeroPen[0].CA).toBe(0);

    const clampedHighPen = await exportSingleItemAndReadExtGStates({
      kind: 'stroke',
      id: 'pen-high',
      layerId: 'default',
      tool: 'pen',
      points: [
        { x: 0.1, y: 0.4 },
        { x: 0.6, y: 0.4 },
      ],
      color: '#d64545',
      width: 0.004,
      opacity: 2.5,
    });
    expect(clampedHighPen[0].CA).toBe(1);

    const clampedLowPen = await exportSingleItemAndReadExtGStates({
      kind: 'stroke',
      id: 'pen-low',
      layerId: 'default',
      tool: 'pen',
      points: [
        { x: 0.1, y: 0.45 },
        { x: 0.6, y: 0.45 },
      ],
      color: '#d64545',
      width: 0.004,
      opacity: -0.5,
    });
    expect(clampedLowPen[0].CA).toBe(0);

    const rgbaScaledPen = await exportSingleItemAndReadExtGStates({
      kind: 'stroke',
      id: 'pen-rgba',
      layerId: 'default',
      tool: 'pen',
      points: [
        { x: 0.1, y: 0.5 },
        { x: 0.6, y: 0.5 },
      ],
      color: 'rgba(214, 69, 69, 0.5)',
      width: 0.004,
      opacity: 0.5,
    });
    expect(rgbaScaledPen[0].CA).toBeCloseTo(0.25, 4);
  });

  it('writes CA ExtGState opacity across all 5 shape types (line, bracket, circle, oval, slur)', async () => {
    const shapes: Array<{ item: AnnotationItem; expectedCA: number }> = [
      {
        item: {
          kind: 'shape',
          id: 'sh-line',
          layerId: 'default',
          shapeType: 'line',
          start: { x: 0.1, y: 0.2 },
          end: { x: 0.5, y: 0.2 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.25,
        },
        expectedCA: 0.25,
      },
      {
        item: {
          kind: 'shape',
          id: 'sh-bracket',
          layerId: 'default',
          shapeType: 'bracket',
          start: { x: 0.1, y: 0.3 },
          end: { x: 0.15, y: 0.5 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.35,
        },
        expectedCA: 0.35,
      },
      {
        item: {
          kind: 'shape',
          id: 'sh-circle',
          layerId: 'default',
          shapeType: 'circle',
          start: { x: 0.5, y: 0.5 },
          end: { x: 0.65, y: 0.5 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.45,
        },
        expectedCA: 0.45,
      },
      {
        item: {
          kind: 'shape',
          id: 'sh-oval',
          layerId: 'default',
          shapeType: 'oval',
          start: { x: 0.3, y: 0.3 },
          end: { x: 0.7, y: 0.5 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.55,
        },
        expectedCA: 0.55,
      },
      {
        item: {
          kind: 'shape',
          id: 'sh-slur',
          layerId: 'default',
          shapeType: 'slur',
          start: { x: 0.2, y: 0.6 },
          end: { x: 0.8, y: 0.6 },
          color: '#2563eb',
          width: 0.004,
          opacity: 0.65,
        },
        expectedCA: 0.65,
      },
    ];

    for (const { item, expectedCA } of shapes) {
      const states = await exportSingleItemAndReadExtGStates(item);
      expect(states.length).toBeGreaterThanOrEqual(1);
      expect(states[0].CA).toBeCloseTo(expectedCA, 4);
    }

    const legacyCircle = await exportSingleItemAndReadExtGStates({
      kind: 'shape',
      id: 'sh-circle-legacy',
      layerId: 'default',
      shapeType: 'circle',
      start: { x: 0.5, y: 0.5 },
      end: { x: 0.6, y: 0.5 },
      color: '#2563eb',
      width: 0.004,
    });
    expect(legacyCircle[0].CA).toBe(1);
  });

  it('writes ca vs CA ExtGState opacity for filled, stroked, and text stamps', async () => {
    const filledBreath = await exportSingleItemAndReadExtGStates({
      kind: 'stamp',
      id: 'st-breath',
      layerId: 'default',
      stampType: 'breath',
      position: { x: 0.5, y: 0.5 },
      scale: 1,
      color: '#141416',
      opacity: 0.4,
    });
    expect(filledBreath[0].ca).toBeCloseTo(0.4, 4);
    expect(filledBreath[0].CA).toBeUndefined();

    const strokedCaesura = await exportSingleItemAndReadExtGStates({
      kind: 'stamp',
      id: 'st-caesura',
      layerId: 'default',
      stampType: 'caesura',
      position: { x: 0.5, y: 0.5 },
      scale: 1,
      color: '#141416',
      opacity: 0.4,
    });
    expect(strokedCaesura[0].CA).toBeCloseTo(0.4, 4);
    expect(strokedCaesura[0].ca).toBeUndefined();

    const textMf = await exportSingleItemAndReadExtGStates({
      kind: 'stamp',
      id: 'st-mf',
      layerId: 'default',
      stampType: 'mf',
      position: { x: 0.5, y: 0.5 },
      scale: 1,
      color: '#141416',
      opacity: 0.4,
    });
    expect(textMf[0].ca).toBeCloseTo(0.4, 4);
  });

  it('exports pure transparent text annotations without background rectangle even when legacy bgColor is present', async () => {
    const plainText = await exportSingleItemAndReadExtGStates({
      kind: 'text',
      id: 'tx-plain',
      layerId: 'default',
      position: { x: 0.2, y: 0.3 },
      text: 'Cresc.',
      fontSize: 0.025,
      color: '#141416',
      opacity: 0.5,
    });
    expect(plainText).toHaveLength(1);
    expect(plainText[0].ca).toBeCloseTo(0.5, 4);
    expect(plainText[0].CA).toBeUndefined();

    const legacyBgText = await exportSingleItemAndReadExtGStates({
      kind: 'text',
      id: 'tx-legacy-bg',
      layerId: 'default',
      position: { x: 0.2, y: 0.3 },
      text: 'Andas!',
      fontSize: 0.025,
      color: '#141416',
      bgColor: '#fcfbf7',
      opacity: 0.5,
    });
    expect(legacyBgText).toHaveLength(1);
    expect(legacyBgText[0].ca).toBeCloseTo(0.5, 4);
    expect(legacyBgText[0].CA).toBeUndefined();

    const zeroOpacityText = await exportSingleItemAndReadExtGStates({
      kind: 'text',
      id: 'tx-zero',
      layerId: 'default',
      position: { x: 0.2, y: 0.3 },
      text: 'Silent',
      fontSize: 0.025,
      color: '#141416',
      bgColor: '#fcfbf7',
      opacity: 0,
    });
    expect(zeroOpacityText).toHaveLength(1);
    expect(zeroOpacityText[0].ca).toBe(0);
    expect(zeroOpacityText[0].CA).toBeUndefined();

    // Verify exported PDF content stream contains text operators (Tj/TJ) and zero rectangle operators (re)
    const doc = await PDFDocument.create();
    doc.addPage([400, 600]);
    const bytes = await exportAnnotatedPdf(await doc.save(), [
      {
        scoreId: 'transparent-text',
        pageNum: 1,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: [
          {
            kind: 'text',
            id: 'tx-stream',
            layerId: 'default',
            position: { x: 0.2, y: 0.3 },
            text: 'Andas!',
            fontSize: 0.025,
            color: '#141416',
            bgColor: '#fcfbf7',
          },
        ],
        updatedAt: '',
      },
    ]);
    const reloaded = await PDFDocument.load(bytes);
    const stream = extractContentStreamStrings(reloaded, 0);
    expect(stream).toMatch(/\bTj\b|\bTJ\b/);
    expect(stream).not.toMatch(/\bre\b/);
  });

  it('R3: exports sharp-corner pen strokes with exact line-to operators while preserving smooth curves on slurs', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([500, 700]);
    const bytes = await exportAnnotatedPdf(await doc.save(), [
      {
        scoreId: 'sharp-stroke-pdf',
        pageNum: 1,
        layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
        items: [
          {
            kind: 'stroke',
            id: 'pen-sharp-m',
            layerId: 'default',
            tool: 'pen',
            points: [
              { x: 0.1, y: 0.3 },
              { x: 0.1, y: 0.2 },
              { x: 0.15, y: 0.27 },
              { x: 0.2, y: 0.2 },
              { x: 0.2, y: 0.3 },
            ],
            color: '#141416',
            width: 0.004,
          },
        ],
        updatedAt: '',
      },
    ]);
    const reloaded = await PDFDocument.load(bytes);
    const stream = extractContentStreamStrings(reloaded, 0);
    // Sharp corners emit straight PDF line segments (l) and zero cubic curves (c)
    expect(stream).toMatch(/\bl\b/);
    expect(stream).not.toMatch(/\bc\b/);
  });
});
