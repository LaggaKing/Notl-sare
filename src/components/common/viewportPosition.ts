export interface ViewportRectLike {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewportPopoverOptions {
  margin?: number;
  gap?: number;
  preferredAlign?: 'start' | 'end' | 'center';
  preferredVertical?: 'bottom' | 'top';
  maxHeightCap?: number;
  minHeight?: number;
  flipThreshold?: number;
}

export interface ComputedPopoverPosition {
  top: number;
  left: number;
  maxWidth: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

/**
 * Computes fixed viewport coordinates and bounds for a popover or dropdown
 * anchored to a trigger element, flipping vertically and aligning horizontally
 * to stay inside the viewport with margin clearance.
 */
export function computeViewportPopoverPosition(
  anchorRect: ViewportRectLike,
  menuSize: { width: number; height: number },
  viewport: { width: number; height: number },
  options?: ViewportPopoverOptions,
): ComputedPopoverPosition {
  const margin = options?.margin ?? 12;
  const gap = options?.gap ?? 6;
  const preferredAlign = options?.preferredAlign ?? 'start';
  const preferredVertical = options?.preferredVertical ?? 'bottom';
  const maxHeightCap = options?.maxHeightCap ?? 360;
  const minHeight = options?.minHeight ?? 140;
  const flipThreshold = options?.flipThreshold ?? 200;

  const maxWidth = Math.max(180, Math.floor(viewport.width - margin * 2));
  const effectiveWidth = Math.min(menuSize.width || 240, maxWidth);

  let candidateLeft: number;
  if (preferredAlign === 'end') {
    candidateLeft = anchorRect.right - effectiveWidth;
    if (candidateLeft < margin) {
      candidateLeft = anchorRect.left;
    }
  } else if (preferredAlign === 'center') {
    candidateLeft = anchorRect.left + anchorRect.width / 2 - effectiveWidth / 2;
  } else {
    candidateLeft = anchorRect.left;
    if (candidateLeft + effectiveWidth > viewport.width - margin) {
      candidateLeft = anchorRect.right - effectiveWidth;
    }
  }

  const left = clamp(
    candidateLeft,
    margin,
    Math.max(margin, viewport.width - effectiveWidth - margin),
  );

  const spaceBelow = Math.max(0, viewport.height - anchorRect.bottom - gap - margin);
  const spaceAbove = Math.max(0, anchorRect.top - gap - margin);
  const desiredHeight = Math.min(menuSize.height || 260, maxHeightCap);

  let placement: 'bottom' | 'top';
  if (preferredVertical === 'bottom') {
    placement =
      spaceBelow < Math.min(desiredHeight, flipThreshold) && spaceAbove > spaceBelow
        ? 'top'
        : 'bottom';
  } else {
    placement =
      spaceAbove < Math.min(desiredHeight, flipThreshold) && spaceBelow > spaceAbove
        ? 'bottom'
        : 'top';
  }

  const chosenSpace = placement === 'bottom' ? spaceBelow : spaceAbove;
  const viewportCap = Math.max(80, Math.floor(viewport.height - margin * 2));
  const effectiveMin = Math.min(minHeight, viewportCap);
  const maxHeight = Math.min(
    viewportCap,
    Math.max(effectiveMin, Math.min(maxHeightCap, Math.floor(chosenSpace))),
  );

  const usedHeight = Math.min(menuSize.height || maxHeight, maxHeight);
  const rawTop =
    placement === 'bottom'
      ? anchorRect.bottom + gap
      : anchorRect.top - gap - usedHeight;

  const top = clamp(
    rawTop,
    margin,
    Math.max(margin, viewport.height - usedHeight - margin),
  );

  return {
    top: Math.round(top),
    left: Math.round(left),
    maxWidth: Math.round(maxWidth),
    maxHeight: Math.round(maxHeight),
    placement,
  };
}
