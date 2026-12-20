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

export interface ScrollFocalAnchor {
  mode: 'vertical' | 'horizontal';
  pageNum: number;
  relX: number;
  relY: number;
  viewportOffsetX: number;
  viewportOffsetY: number;
  fromScale: number;
  toScale: number;
}

export interface ScrollFrameRectMetric {
  pageNum: number;
  contentLeft: number;
  contentTop: number;
  width: number;
  height: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

export function buildScrollFrameMetricsFromBoxes(
  boxes: ScrollPageBox[],
  layouts: Array<{ pageNum: number; layout: FittedPageLayout }>,
  mode: 'vertical' | 'horizontal',
  viewportWidth: number,
  viewportHeight: number,
): ScrollFrameRectMetric[] {
  const layoutByPage = new Map<number, FittedPageLayout>();
  for (const item of layouts) {
    layoutByPage.set(item.pageNum, item.layout);
  }
  const maxWidth = layouts.reduce((m, item) => Math.max(m, item.layout.frameW), 0);
  const maxHeight = layouts.reduce((m, item) => Math.max(m, item.layout.frameH), 0);
  const containerW = Math.max(viewportWidth, maxWidth);
  const containerH = Math.max(viewportHeight, maxHeight);

  return boxes.map((box) => {
    const layout = layoutByPage.get(box.pageNum);
    const frameW = layout?.frameW ?? (mode === 'horizontal' ? box.size : viewportWidth);
    const frameH = layout?.frameH ?? (mode === 'vertical' ? box.size : viewportHeight);
    if (mode === 'horizontal') {
      return {
        pageNum: box.pageNum,
        contentLeft: box.start,
        contentTop: Math.max(0, (containerH - frameH) / 2),
        width: frameW,
        height: frameH,
      };
    }
    return {
      pageNum: box.pageNum,
      contentLeft: Math.max(0, (containerW - frameW) / 2),
      contentTop: box.start,
      width: frameW,
      height: frameH,
    };
  });
}

export function captureScrollFocalAnchorFromFrames(
  frames: ScrollFrameRectMetric[],
  mode: 'vertical' | 'horizontal',
  scrollLeft: number,
  scrollTop: number,
  viewportWidth: number,
  viewportHeight: number,
  viewportOffsetX: number,
  viewportOffsetY: number,
  fromScale: number,
  toScale: number,
): ScrollFocalAnchor | null {
  if (frames.length === 0) return null;

  const safeVw = Math.max(1, viewportWidth);
  const safeVh = Math.max(1, viewportHeight);
  const clampedOffsetX = clampNumber(viewportOffsetX, 0, safeVw);
  const clampedOffsetY = clampNumber(viewportOffsetY, 0, safeVh);
  const docX = Math.max(0, scrollLeft) + clampedOffsetX;
  const docY = Math.max(0, scrollTop) + clampedOffsetY;

  let chosen = frames[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const frame of frames) {
    const right = frame.contentLeft + frame.width;
    const bottom = frame.contentTop + frame.height;
    const insideX = docX >= frame.contentLeft && docX <= right;
    const insideY = docY >= frame.contentTop && docY <= bottom;
    if (insideX && insideY) {
      chosen = frame;
      bestScore = -1;
      break;
    }

    const distPrimary =
      mode === 'horizontal'
        ? docX < frame.contentLeft
          ? frame.contentLeft - docX
          : docX > right
            ? docX - right
            : 0
        : docY < frame.contentTop
          ? frame.contentTop - docY
          : docY > bottom
            ? docY - bottom
            : 0;

    const distSecondary =
      mode === 'horizontal'
        ? docY < frame.contentTop
          ? frame.contentTop - docY
          : docY > bottom
            ? docY - bottom
            : 0
        : docX < frame.contentLeft
          ? frame.contentLeft - docX
          : docX > right
            ? docX - right
            : 0;

    const score = distPrimary * 10000 + distSecondary;
    if (score < bestScore) {
      bestScore = score;
      chosen = frame;
    }
  }

  const relX =
    chosen.width > 0
      ? clampNumber((docX - chosen.contentLeft) / chosen.width, 0, 1)
      : 0.5;
  const relY =
    chosen.height > 0
      ? clampNumber((docY - chosen.contentTop) / chosen.height, 0, 1)
      : 0.5;

  return {
    mode,
    pageNum: Math.max(1, Math.min(frames[frames.length - 1].pageNum, chosen.pageNum)),
    relX,
    relY,
    viewportOffsetX: clampedOffsetX,
    viewportOffsetY: clampedOffsetY,
    fromScale,
    toScale,
  };
}

export function resolveScrollTargetFromFocalAnchor(
  anchor: ScrollFocalAnchor,
  targetFrame: ScrollFrameRectMetric,
  scrollWidth: number,
  scrollHeight: number,
  clientWidth: number,
  clientHeight: number,
): { left: number; top: number } {
  const rawLeft =
    targetFrame.contentLeft +
    anchor.relX * targetFrame.width -
    anchor.viewportOffsetX;
  const rawTop =
    targetFrame.contentTop +
    anchor.relY * targetFrame.height -
    anchor.viewportOffsetY;

  const hasWidthClamp = scrollWidth > 0 && clientWidth > 0;
  const hasHeightClamp = scrollHeight > 0 && clientHeight > 0;
  const maxLeft = hasWidthClamp
    ? Math.max(0, scrollWidth - clientWidth)
    : Number.POSITIVE_INFINITY;
  const maxTop = hasHeightClamp
    ? Math.max(0, scrollHeight - clientHeight)
    : Number.POSITIVE_INFINITY;

  return {
    left: clampNumber(rawLeft, 0, maxLeft),
    top: clampNumber(rawTop, 0, maxTop),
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
