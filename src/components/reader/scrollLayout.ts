import type { NormalizedRect } from '../../types';

export const SCROLL_PAGE_GAP_PX = 14;

export interface FittedPageLayout {
  frameW: number;
  frameH: number;
  fullW: number;
  fullH: number;
  offsetX: number;
  offsetY: number;
}

export interface ScrollPageDimension {
  pageNum: number;
  frameW: number;
  frameH: number;
}

export interface ScrollPageBox {
  pageNum: number;
  start: number;
  end: number;
  size: number;
}

export interface VisibleAndPinnedWindow {
  visiblePages: number[];
  renderWindowPages: number[];
  pinnedPages: number[];
}

export function computeFittedLayout(
  viewportW: number,
  viewportH: number,
  pageW: number,
  pageH: number,
  cropRect: NormalizedRect,
  zoomScale = 1,
): FittedPageLayout {
  const safeVw = Math.max(100, viewportW);
  const safeVh = Math.max(100, viewportH);
  const safePw = Math.max(1, pageW);
  const safePh = Math.max(1, pageH);
  const cw = Math.max(0.05, Math.min(1, cropRect.width));
  const ch = Math.max(0.05, Math.min(1, cropRect.height));
  const safeZoom = Number.isFinite(zoomScale) && zoomScale > 0 ? Math.max(1, zoomScale) : 1;

  const croppedPdfW = cw * safePw;
  const croppedPdfH = ch * safePh;
  const scale = Math.min(safeVw / croppedPdfW, safeVh / croppedPdfH) * safeZoom;

  const frameW = Math.round(croppedPdfW * scale);
  const frameH = Math.round(croppedPdfH * scale);
  const fullW = frameW / cw;
  const fullH = frameH / ch;
  const offsetX = -cropRect.x * fullW;
  const offsetY = -cropRect.y * fullH;

  return { frameW, frameH, fullW, fullH, offsetX, offsetY };
}

export function computeScrollPageBoxes(
  layouts: ScrollPageDimension[],
  axis: 'vertical' | 'horizontal',
  gapPx = SCROLL_PAGE_GAP_PX,
): { boxes: ScrollPageBox[]; totalExtent: number } {
  const boxes: ScrollPageBox[] = [];
  let cursor = 0;

  for (let i = 0; i < layouts.length; i += 1) {
    const item = layouts[i];
    const size = axis === 'horizontal' ? item.frameW : item.frameH;
    const start = cursor;
    const end = start + size;
    boxes.push({
      pageNum: item.pageNum,
      start,
      end,
      size,
    });
    cursor = end + (i < layouts.length - 1 ? gapPx : 0);
  }

  return { boxes, totalExtent: cursor };
}

export function findActiveScrollPage(
  boxes: ScrollPageBox[],
  scrollPos: number,
  viewportExtent: number,
): number {
  if (boxes.length === 0) return 1;

  const safeViewport = Math.max(1, viewportExtent);
  const viewStart = Math.max(0, scrollPos);
  const viewEnd = viewStart + safeViewport;
  const viewCenter = viewStart + safeViewport / 2;

  let bestPage = boxes[0].pageNum;
  let bestOverlap = -1;
  let bestCenterDist = Number.POSITIVE_INFINITY;

  for (const box of boxes) {
    const overlap = Math.max(
      0,
      Math.min(box.end, viewEnd) - Math.max(box.start, viewStart),
    );
    const boxCenter = (box.start + box.end) / 2;
    const centerDist = Math.abs(boxCenter - viewCenter);

    if (
      overlap > bestOverlap + 0.5 ||
      (Math.abs(overlap - bestOverlap) <= 0.5 && centerDist < bestCenterDist)
    ) {
      bestOverlap = overlap;
      bestCenterDist = centerDist;
      bestPage = box.pageNum;
    }
  }

  return Math.max(1, Math.min(boxes[boxes.length - 1].pageNum, bestPage));
}

export function computeVisibleAndPinnedWindow(
  boxes: ScrollPageBox[],
  scrollPos: number,
  viewportExtent: number,
  maxPinned = 6,
): VisibleAndPinnedWindow {
  if (boxes.length === 0) {
    return {
      visiblePages: [1],
      renderWindowPages: [1],
      pinnedPages: [1],
    };
  }

  const total = boxes.length;
  const safeViewport = Math.max(1, viewportExtent);
  const viewStart = Math.max(0, scrollPos);
  const viewEnd = viewStart + safeViewport;

  const visiblePages: number[] = [];
  for (const box of boxes) {
    if (box.end > viewStart && box.start < viewEnd) {
      visiblePages.push(box.pageNum);
    }
  }

  if (visiblePages.length === 0) {
    visiblePages.push(findActiveScrollPage(boxes, viewStart, safeViewport));
  }

  const firstVisible = visiblePages[0];
  const lastVisible = visiblePages[visiblePages.length - 1];

  const renderStart = Math.max(1, firstVisible - 2);
  const renderEnd = Math.min(total, lastVisible + 2);
  const renderWindowPages: number[] = [];
  for (let p = renderStart; p <= renderEnd; p += 1) {
    renderWindowPages.push(p);
  }

  const pinnedSet = new Set<number>();
  const safeMaxPinned = Math.max(1, maxPinned);
  for (const p of visiblePages) {
    if (pinnedSet.size < safeMaxPinned) {
      pinnedSet.add(p);
    }
  }

  const expansionOrder: number[] = [];
  for (let offset = 1; offset <= 2; offset += 1) {
    if (lastVisible + offset <= total) expansionOrder.push(lastVisible + offset);
    if (firstVisible - offset >= 1) expansionOrder.push(firstVisible - offset);
  }

  for (const p of expansionOrder) {
    if (pinnedSet.size >= safeMaxPinned) break;
    pinnedSet.add(p);
  }

  return {
    visiblePages,
    renderWindowPages,
    pinnedPages: Array.from(pinnedSet).sort((a, b) => a - b),
  };
}

export function computeAnchoredScrollOffset(
  prevOffset: number,
  anchorInViewport: number,
  prevScale: number,
  nextScale: number,
): number {
  if (
    !Number.isFinite(prevScale) ||
    !Number.isFinite(nextScale) ||
    prevScale <= 0 ||
    nextScale <= 0
  ) {
    return Math.max(0, prevOffset);
  }
  return Math.max(
    0,
    (prevOffset + anchorInViewport) * (nextScale / prevScale) - anchorInViewport,
  );
}
