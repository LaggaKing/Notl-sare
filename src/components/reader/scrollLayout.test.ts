import { describe, expect, it } from 'vitest';
import { FULL_PAGE_RECT } from '../../pdf';
import {
  SCROLL_PAGE_GAP_PX,
  buildScrollFrameMetricsFromBoxes,
  captureScrollFocalAnchorFromFrames,
  computeAnchoredScrollOffset,
  computeFittedLayout,
  computeScrollPageBoxes,
  computeVisibleAndPinnedWindow,
  findActiveScrollPage,
  resolveScrollTargetFromFocalAnchor,
} from './scrollLayout';

describe('scrollLayout pure helpers', () => {
  it('computes identical fitted layout at zoomScale=1 and scales proportionally at zoomScale=2', () => {
    const base = computeFittedLayout(780, 1160, 595, 842, FULL_PAGE_RECT, 1);
    const zoomed = computeFittedLayout(780, 1160, 595, 842, FULL_PAGE_RECT, 2);

    expect(base.frameW).toBe(780);
    expect(base.frameH).toBe(1104);
    expect(Math.abs(zoomed.frameW - base.frameW * 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(zoomed.frameH - base.frameH * 2)).toBeLessThanOrEqual(1);
    expect(zoomed.fullW).toBe(zoomed.frameW);
    expect(zoomed.fullH).toBe(zoomed.frameH);
  });

  it('computes vertical & horizontal page boxes with gap and selects active page accurately', () => {
    const dims = [
      { pageNum: 1, frameW: 780, frameH: 1104 },
      { pageNum: 2, frameW: 780, frameH: 1104 },
      { pageNum: 3, frameW: 780, frameH: 1104 },
    ];
    const { boxes, totalExtent } = computeScrollPageBoxes(dims, 'vertical', SCROLL_PAGE_GAP_PX);
    expect(boxes).toHaveLength(3);
    expect(boxes[0]).toEqual({ pageNum: 1, start: 0, end: 1104, size: 1104 });
    expect(boxes[1]).toEqual({
      pageNum: 2,
      start: 1104 + SCROLL_PAGE_GAP_PX,
      end: 2208 + SCROLL_PAGE_GAP_PX,
      size: 1104,
    });
    expect(totalExtent).toBe(3 * 1104 + 2 * SCROLL_PAGE_GAP_PX);

    expect(findActiveScrollPage(boxes, 0, 1160)).toBe(1);
    expect(findActiveScrollPage(boxes, 1104 + SCROLL_PAGE_GAP_PX + 100, 1160)).toBe(2);
    expect(findActiveScrollPage(boxes, totalExtent - 1160, 1160)).toBe(3);

    // Single-page document
    const single = computeScrollPageBoxes([dims[0]], 'horizontal', SCROLL_PAGE_GAP_PX);
    expect(findActiveScrollPage(single.boxes, 0, 780)).toBe(1);
    expect(findActiveScrollPage(single.boxes, 400, 780)).toBe(1);
  });

  it('caps pinned pages at maxPinned=6 even for 50-page documents', () => {
    const dims = Array.from({ length: 50 }, (_, idx) => ({
      pageNum: idx + 1,
      frameW: 780,
      frameH: 1104,
    }));
    const { boxes } = computeScrollPageBoxes(dims, 'vertical', SCROLL_PAGE_GAP_PX);

    const atStart = computeVisibleAndPinnedWindow(boxes, 0, 1160, 6);
    expect(atStart.visiblePages).toEqual([1, 2]);
    expect(atStart.pinnedPages.length).toBeLessThanOrEqual(6);
    expect(atStart.renderWindowPages).toEqual([1, 2, 3, 4]);

    const midScroll = 24 * (1104 + SCROLL_PAGE_GAP_PX);
    const atMid = computeVisibleAndPinnedWindow(boxes, midScroll, 1160, 6);
    expect(atMid.visiblePages).toContain(25);
    expect(atMid.pinnedPages.length).toBeLessThanOrEqual(6);
    expect(atMid.renderWindowPages[0]).toBeGreaterThanOrEqual(23);
    expect(atMid.renderWindowPages[atMid.renderWindowPages.length - 1]).toBeLessThanOrEqual(28);
  });

  it('anchors scroll offset around focal point when zooming in and out', () => {
    // At scroll=500 with anchor at 400 in viewport, doc point is 900.
    // Zooming 1x -> 2x puts doc point at 1800, so scroll becomes 1800 - 400 = 1400.
    expect(computeAnchoredScrollOffset(500, 400, 1, 2)).toBe(1400);
    // Zooming back 2x -> 1x returns scroll to 500.
    expect(computeAnchoredScrollOffset(1400, 400, 2, 1)).toBe(500);
    // Clamped at >= 0
    expect(computeAnchoredScrollOffset(0, 400, 2, 1)).toBe(0);
  });

  it('preserves page-relative ScrollFocalAnchor on page 8 across non-scaling 14px page gaps and lateral centering', () => {
    const pageCount = 12;
    const vw = 780;
    const vh = 1160;
    const buildFrames = (scale: number) => {
      const layouts = Array.from({ length: pageCount }, (_, i) => ({
        pageNum: i + 1,
        layout: computeFittedLayout(vw, vh, 595, 842, FULL_PAGE_RECT, scale),
      }));
      const { boxes, totalExtent } = computeScrollPageBoxes(
        layouts.map((l) => ({
          pageNum: l.pageNum,
          frameW: l.layout.frameW,
          frameH: l.layout.frameH,
        })),
        'vertical',
        SCROLL_PAGE_GAP_PX,
      );
      const frames = buildScrollFrameMetricsFromBoxes(
        boxes,
        layouts,
        'vertical',
        vw,
        vh,
      );
      return { frames, totalExtent, layouts };
    };

    const at1x = buildFrames(1);
    const page8_1x = at1x.frames[7];
    // Position viewport near middle of page 8
    const scrollTop1x = page8_1x.contentTop + 120;
    const focalViewX = 460;
    const focalViewY = 480;

    const anchor = captureScrollFocalAnchorFromFrames(
      at1x.frames,
      'vertical',
      0,
      scrollTop1x,
      vw,
      vh,
      focalViewX,
      focalViewY,
      1,
      2,
    );
    expect(anchor).not.toBeNull();
    expect(anchor!.pageNum).toBe(8);
    expect(anchor!.relY).toBeCloseTo((120 + focalViewY) / page8_1x.height, 4);

    // Zoom 1x -> 2x: page 8 point at (relX, relY) lands at exact (focalViewX, focalViewY) with zero 14px gap drift
    const at2x = buildFrames(2);
    const page8_2x = at2x.frames[7];
    const scrollW2x = Math.max(vw, page8_2x.width);
    const target2x = resolveScrollTargetFromFocalAnchor(
      anchor!,
      page8_2x,
      scrollW2x,
      at2x.totalExtent,
      vw,
      vh,
    );

    const renderedPointY = page8_2x.contentTop + anchor!.relY * page8_2x.height - target2x.top;
    const renderedPointX = page8_2x.contentLeft + anchor!.relX * page8_2x.width - target2x.left;
    expect(Math.abs(renderedPointY - focalViewY)).toBeLessThanOrEqual(1);
    expect(Math.abs(renderedPointX - focalViewX)).toBeLessThanOrEqual(1);

    // Zoom back 2x -> 1x centered around viewport center
    const backAnchor = captureScrollFocalAnchorFromFrames(
      at2x.frames,
      'vertical',
      target2x.left,
      target2x.top,
      vw,
      vh,
      vw / 2,
      vh / 2,
      2,
      1,
    );
    expect(backAnchor!.pageNum).toBe(8);
    const backTarget = resolveScrollTargetFromFocalAnchor(
      backAnchor!,
      page8_1x,
      vw,
      at1x.totalExtent,
      vw,
      vh,
    );
    // Lateral scroll resets to 0 when frameW <= vw
    expect(backTarget.left).toBe(0);
    // Page 8 center point stays centered in viewport
    const backCenterY = page8_1x.contentTop + backAnchor!.relY * page8_1x.height - backTarget.top;
    expect(Math.abs(backCenterY - vh / 2)).toBeLessThanOrEqual(1);
  });

  it('captures nearest page when focal point sits inside a 14px horizontal gap and clamps relX/relY', () => {
    const layouts = [1, 2, 3].map((pageNum) => ({
      pageNum,
      layout: computeFittedLayout(780, 1160, 595, 842, FULL_PAGE_RECT, 1.5),
    }));
    const { boxes, totalExtent } = computeScrollPageBoxes(
      layouts.map((l) => ({
        pageNum: l.pageNum,
        frameW: l.layout.frameW,
        frameH: l.layout.frameH,
      })),
      'horizontal',
      SCROLL_PAGE_GAP_PX,
    );
    const frames = buildScrollFrameMetricsFromBoxes(
      boxes,
      layouts,
      'horizontal',
      780,
      1160,
    );

    // Focal point inside the 14px gap 2px past page 1 end
    const scrollLeft = frames[0].contentLeft + frames[0].width - 200;
    const anchor = captureScrollFocalAnchorFromFrames(
      frames,
      'horizontal',
      scrollLeft,
      0,
      780,
      1160,
      202,
      580,
      1.5,
      2,
    );
    expect(anchor!.pageNum).toBe(1);
    expect(anchor!.relX).toBe(1);

    const resolved = resolveScrollTargetFromFocalAnchor(
      anchor!,
      frames[0],
      totalExtent,
      1160,
      780,
      1160,
    );
    expect(resolved.left).toBeGreaterThanOrEqual(0);
    expect(resolved.left).toBeLessThanOrEqual(totalExtent - 780);
  });
});
