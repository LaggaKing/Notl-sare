import { describe, expect, it } from 'vitest';
import { FULL_PAGE_RECT } from '../../pdf';
import {
  SCROLL_PAGE_GAP_PX,
  computeAnchoredScrollOffset,
  computeFittedLayout,
  computeScrollPageBoxes,
  computeVisibleAndPinnedWindow,
  findActiveScrollPage,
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
});
