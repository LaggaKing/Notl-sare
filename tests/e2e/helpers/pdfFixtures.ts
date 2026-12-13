import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { vi } from 'vitest';
import type { PageDimensions, PdfScoreDocument, RenderedPage } from '../../../src/pdf';
import type { NormalizedRect } from '../../../src/types';

const FIXED_PDF_DATE = new Date('2026-01-01T00:00:00.000Z');

export interface PdfBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SamplePdfOptions {
  width?: number;
  height?: number;
  rotateDeg?: 0 | 90 | 180 | 270;
  cropBox?: PdfBox;
  title?: string;
  seed?: string;
}

export interface FakePdfDocOptions {
  pageWidth?: number;
  pageHeight?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  autoCrop?: NormalizedRect;
  returnNullFromGetCachedPage?: boolean;
  pageDimensionsByPage?: Record<number, PageDimensions>;
}

export type FakePdfScoreDocument = Pick<
  PdfScoreDocument,
  | 'pageCount'
  | 'getCachedPage'
  | 'getCachedAutoCrop'
  | 'getPageDimensions'
  | 'renderPage'
  | 'getAutoCrop'
  | 'prefetchAround'
  | 'pinPage'
  | 'unpinPage'
  | 'setPinnedPages'
  | 'pinKey'
  | 'unpinKey'
  | 'clearCache'
  | 'destroy'
>;

export function sha256HexSync(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return sha256HexSync(bytes);
}

export async function createSamplePdfBytes(
  pageCount = 1,
  options: SamplePdfOptions = {},
): Promise<Uint8Array> {
  const safeCount = Math.max(1, Math.floor(pageCount));
  const width = options.width ?? 595;
  const height = options.height ?? 842;

  const doc = await PDFDocument.create();
  doc.setCreationDate(FIXED_PDF_DATE);
  doc.setModificationDate(FIXED_PDF_DATE);
  doc.setProducer('Notlasare-E2E');
  doc.setCreator('Notlasare-E2E');
  if (options.title !== undefined) {
    doc.setTitle(options.title);
  }
  if (options.seed !== undefined) {
    doc.setSubject(options.seed);
  }

  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < safeCount; i += 1) {
    const page = doc.addPage([width, height]);
    if (options.rotateDeg !== undefined && options.rotateDeg !== 0) {
      page.setRotation(degrees(options.rotateDeg));
    }
    if (options.cropBox) {
      const { x, y, width: cropW, height: cropH } = options.cropBox;
      page.setCropBox(x, y, cropW, cropH);
    }
    const label = options.seed
      ? `Page ${i + 1} - ${options.seed}`
      : `Page ${i + 1}`;
    page.drawText(label, {
      x: 48,
      y: Math.max(48, height - 72),
      size: 14,
      font,
      color: rgb(0.1, 0.1, 0.1),
    });
  }

  return doc.save({ useObjectStreams: false });
}

export async function createSinglePagePdf(
  options: SamplePdfOptions = {},
): Promise<Uint8Array> {
  return createSamplePdfBytes(1, options);
}

export async function createMultiPagePdf(
  pageCount: number,
  options: SamplePdfOptions = {},
): Promise<Uint8Array> {
  return createSamplePdfBytes(pageCount, options);
}

export async function createRotatedPdf(
  rotateDeg: 90 | 180 | 270 = 90,
  pageCount = 1,
  options: SamplePdfOptions = {},
): Promise<Uint8Array> {
  return createSamplePdfBytes(pageCount, { ...options, rotateDeg });
}

export async function createCroppedPdf(
  cropBox: PdfBox = { x: 36, y: 48, width: 520, height: 740 },
  pageCount = 1,
  options: SamplePdfOptions = {},
): Promise<Uint8Array> {
  return createSamplePdfBytes(pageCount, { ...options, cropBox });
}

export function makeFakePdfDoc(
  pageCount = 2,
  options: FakePdfDocOptions = {},
): FakePdfScoreDocument {
  const safeCount = Math.max(1, Math.floor(pageCount));
  const defaultWidth = options.pageWidth ?? 595;
  const defaultHeight = options.pageHeight ?? 842;
  const pixelWidth = options.pixelWidth ?? 600;
  const pixelHeight = options.pixelHeight ?? 850;
  const autoCrop: NormalizedRect = options.autoCrop ?? {
    x: 0.05,
    y: 0.05,
    width: 0.9,
    height: 0.9,
  };

  const getDimsForPage = (pageNum: number): PageDimensions => {
    const clamped = Math.max(1, Math.min(safeCount, Math.round(pageNum)));
    const override = options.pageDimensionsByPage?.[clamped];
    if (override) {
      return { ...override };
    }
    return {
      width: defaultWidth,
      height: defaultHeight,
      aspectRatio: defaultHeight > 0 ? defaultWidth / defaultHeight : 0.707,
    };
  };

  const makeRendered = (
    pageNum: number,
    desiredPixelWidth = 960,
  ): RenderedPage => {
    const clamped = Math.max(1, Math.min(safeCount, Math.round(pageNum)));
    const dims = getDimsForPage(clamped);
    const canvas = document.createElement('canvas');
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    return {
      pageNum: clamped,
      targetPixelWidth: desiredPixelWidth,
      canvas,
      pixelWidth,
      pixelHeight,
      pageWidth: dims.width,
      pageHeight: dims.height,
      autoCrop: { ...autoCrop },
    };
  };

  return {
    pageCount: safeCount,
    getCachedPage: vi.fn((pageNum: number, desiredPixelWidth?: number) => {
      if (options.returnNullFromGetCachedPage) {
        return null;
      }
      if (pageNum < 1 || pageNum > safeCount) {
        return null;
      }
      return makeRendered(pageNum, desiredPixelWidth);
    }),
    getCachedAutoCrop: vi.fn((pageNum: number) => {
      if (pageNum < 1 || pageNum > safeCount) {
        return null;
      }
      return { ...autoCrop };
    }),
    getPageDimensions: vi.fn(async (pageNum: number) => getDimsForPage(pageNum)),
    renderPage: vi.fn(async (pageNum: number, desiredPixelWidth?: number) =>
      makeRendered(pageNum, desiredPixelWidth),
    ),
    getAutoCrop: vi.fn(async () => ({ ...autoCrop })),
    prefetchAround: vi.fn(),
    pinPage: vi.fn(),
    unpinPage: vi.fn(),
    setPinnedPages: vi.fn(),
    pinKey: vi.fn(),
    unpinKey: vi.fn(),
    clearCache: vi.fn(),
    destroy: vi.fn(async () => {}),
  };
}
