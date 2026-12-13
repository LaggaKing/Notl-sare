import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { createElement } from 'react';
import { act, render, screen, waitFor, type RenderResult } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { App } from '../../../src/App';
import { pianoEngine } from '../../../src/audio';
import * as pdfModule from '../../../src/pdf';
import * as tauriApi from '../../../src/services/tauriApi';
import type { ScoreMetadataPatch, ScoreRecord } from '../../../src/types';
import {
  createSamplePdfBytes,
  makeFakePdfDoc,
  type FakePdfDocOptions,
  type FakePdfScoreDocument,
} from './pdfFixtures';

export interface ElementRectInit {
  left?: number;
  top?: number;
  width: number;
  height: number;
}

export interface RegisterBrowserScoreOptions extends ScoreMetadataPatch {
  filename: string;
  bytes?: Uint8Array;
  pageCount?: number;
}

export interface RenderAppReadyOptions {
  pageCount?: number;
  pdfDoc?: FakePdfScoreDocument;
  pdfDocOptions?: FakePdfDocOptions;
  skipLoadPdfMock?: boolean;
  mockPiano?: boolean;
  waitForText?: string | RegExp;
}

export interface RenderAppReadyResult extends RenderResult {
  pdfDoc: FakePdfScoreDocument;
  loadPdfSpy: ReturnType<typeof vi.spyOn> | null;
  getContextSpy: ReturnType<typeof vi.spyOn>;
  playChordSpy: ReturnType<typeof vi.spyOn> | null;
}

export function mockCanvasGetContext(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    (() =>
      ({
        drawImage: vi.fn(),
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        translate: vi.fn(),
        getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
          width: w,
          height: h,
        })),
        fillStyle: '#ffffff',
      }) as unknown as CanvasRenderingContext2D) as HTMLCanvasElement['getContext'],
  );
}

export function mockElementRect(el: Element, rect: ElementRectInit): DOMRect {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  const width = rect.width;
  const height = rect.height;
  const domRect: DOMRect = {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    }),
  };

  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => domRect,
  });

  return domRect;
}

export async function registerBrowserScore(
  options: RegisterBrowserScoreOptions,
): Promise<ScoreRecord> {
  const api = window.__NOTL_SARE_TEST_API__;
  if (!api) {
    throw new Error(
      'window.__NOTL_SARE_TEST_API__ is unavailable (ensure isTauriEnv() is false and MODE === "test").',
    );
  }

  const bytes =
    options.bytes ??
    (await createSamplePdfBytes(options.pageCount ?? 2, {
      title: options.title ?? options.filename,
      seed: options.filename,
    }));

  const created = await api.registerMockPdf(options.filename, bytes);

  const patch: ScoreMetadataPatch = {};
  if (options.title !== undefined) patch.title = options.title;
  if (options.pageCount !== undefined) patch.pageCount = options.pageCount;
  if (options.lastPage !== undefined) patch.lastPage = options.lastPage;
  if (options.lastOpenedAt !== undefined) patch.lastOpenedAt = options.lastOpenedAt;
  if (options.favorite !== undefined) patch.favorite = options.favorite;
  if (options.tags !== undefined) patch.tags = options.tags;
  if (options.crop !== undefined) patch.crop = options.crop;
  if (options.savedBpm !== undefined) patch.savedBpm = options.savedBpm;
  if (options.savedTimeSignature !== undefined) {
    patch.savedTimeSignature = options.savedTimeSignature;
  }
  if (options.savedPitch !== undefined) patch.savedPitch = options.savedPitch;

  if (Object.keys(patch).length > 0) {
    return tauriApi.updateScoreMetadata(created.id, patch);
  }

  return created;
}

export async function renderAppReady(
  options: RenderAppReadyOptions = {},
): Promise<RenderAppReadyResult> {
  const getContextSpy = mockCanvasGetContext();
  const pdfDoc =
    options.pdfDoc ??
    makeFakePdfDoc(options.pageCount ?? 3, options.pdfDocOptions);

  const loadPdfSpy = options.skipLoadPdfMock
    ? null
    : vi
        .spyOn(pdfModule, 'loadPdfDocument')
        .mockResolvedValue(pdfDoc as unknown as pdfModule.PdfScoreDocument);

  const playChordSpy =
    options.mockPiano === false
      ? null
      : vi.spyOn(pianoEngine, 'playChord').mockResolvedValue(undefined);

  const rendered = render(createElement(App));

  await waitFor(() => {
    expect(rendered.container.querySelector('.library-header')).not.toBeNull();
  });

  if (options.waitForText !== undefined) {
    await waitFor(() => {
      expect(screen.getAllByText(options.waitForText!).length).toBeGreaterThan(0);
    });
  } else if (!(typeof vi.isFakeTimers === 'function' && vi.isFakeTimers())) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  return {
    ...rendered,
    pdfDoc,
    loadPdfSpy,
    getContextSpy,
    playChordSpy,
  };
}

const REPO_ROOT = path.resolve(__dirname, '../../..');

export function readProjectStylesheet(relativePath: string): string {
  const fullPath = path.resolve(REPO_ROOT, relativePath);
  return readFileSync(fullPath, 'utf8');
}

export function readAppStylesheets(): {
  libraryCss: string;
  globalCss: string;
  readerCss: string;
} {
  return {
    libraryCss: readProjectStylesheet('src/components/library/library.css'),
    globalCss: readProjectStylesheet('src/styles/global.css'),
    readerCss: readProjectStylesheet('src/components/reader/reader.css'),
  };
}

/**
 * Extracts CSS declaration bodies for rules matching the exact selector string
 * (after stripping CSS comments), useful for verifying layout regression rules in jsdom.
 */
export function extractCssRuleBodies(cssText: string, selector: string): string[] {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const bodies: string[] = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(stripped)) !== null) {
    const rawSelectors = match[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawSelectors.includes(selector.trim())) {
      bodies.push(match[2].trim());
    }
  }
  return bodies;
}
