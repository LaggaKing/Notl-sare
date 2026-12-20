import { describe, expect, it } from 'vitest';
import { computeViewportPopoverPosition } from './index';

describe('computeViewportPopoverPosition', () => {
  it('aligns flush to right edge of a right-edge button in a 1280px desktop viewport', () => {
    // e.g. "Filtrera" button near right edge at x=1220..1262
    const result = computeViewportPopoverPosition(
      { top: 120, left: 1220, right: 1262, bottom: 164, width: 42, height: 44 },
      { width: 260, height: 240 },
      { width: 1280, height: 800 },
    );

    expect(result.placement).toBe('bottom');
    expect(result.top).toBe(170); // 164 + 6 gap
    // Right-aligned to anchorRect.right (1262 - 260 = 1002)
    expect(result.left).toBe(1002);
    expect(result.left + 260).toBe(1262);
    expect(result.maxWidth).toBe(1256);
    expect(result.maxHeight).toBe(360);
  });

  it('flips to top when near the bottom edge of a desktop viewport', () => {
    const result = computeViewportPopoverPosition(
      { top: 680, left: 100, right: 200, bottom: 724, width: 100, height: 44 },
      { width: 240, height: 220 },
      { width: 1280, height: 800 },
    );

    expect(result.placement).toBe('top');
    expect(result.top).toBe(680 - 6 - 220);
    expect(result.left).toBe(100);
    expect(result.top).toBeGreaterThanOrEqual(12);
  });

  it('clamps width and position inside narrow tablet portrait viewports (420px and 768px)', () => {
    const narrow420 = computeViewportPopoverPosition(
      { top: 80, left: 260, right: 390, bottom: 124, width: 130, height: 44 },
      { width: 440, height: 260 },
      { width: 420, height: 740 },
    );

    expect(narrow420.maxWidth).toBe(396); // 420 - 24
    expect(narrow420.left).toBe(12);

    const tablet768 = computeViewportPopoverPosition(
      { top: 90, left: 660, right: 750, bottom: 134, width: 90, height: 44 },
      { width: 260, height: 240 },
      { width: 768, height: 1024 },
    );

    expect(tablet768.maxWidth).toBe(744);
    expect(tablet768.left).toBe(490); // 750 - 260
    expect(tablet768.left + 260).toBeLessThanOrEqual(768 - 12);
  });

  it('clamps top-edge popovers so top is never less than viewport margin', () => {
    const result = computeViewportPopoverPosition(
      { top: 20, left: 40, right: 140, bottom: 64, width: 100, height: 44 },
      { width: 220, height: 200 },
      { width: 1024, height: 768 },
      { preferredVertical: 'top' },
    );

    // Space above is too small (20 - 6 - 12 = 2), space below is huge, so flips to bottom
    expect(result.placement).toBe('bottom');
    expect(result.top).toBe(70);

    // Even in a constrained viewport where top is kept, top is clamped >= margin
    const forcedTopTight = computeViewportPopoverPosition(
      { top: 10, left: 40, right: 140, bottom: 300, width: 100, height: 290 },
      { width: 220, height: 180 },
      { width: 600, height: 320 },
      { preferredVertical: 'top' },
    );

    expect(forcedTopTight.top).toBeGreaterThanOrEqual(12);
    expect(forcedTopTight.maxHeight).toBeLessThanOrEqual(320 - 24);
  });

  it('supports end and center horizontal alignment with viewport fallback', () => {
    // 'end' alignment when it fits on the left
    const endFit = computeViewportPopoverPosition(
      { top: 100, left: 400, right: 480, bottom: 144, width: 80, height: 44 },
      { width: 200, height: 180 },
      { width: 1024, height: 768 },
      { preferredAlign: 'end' },
    );
    expect(endFit.left).toBe(280); // 480 - 200

    // 'end' alignment falls back to anchorRect.left when it would overflow left margin
    const endFallback = computeViewportPopoverPosition(
      { top: 100, left: 20, right: 100, bottom: 144, width: 80, height: 44 },
      { width: 200, height: 180 },
      { width: 1024, height: 768 },
      { preferredAlign: 'end' },
    );
    expect(endFallback.left).toBe(20);

    // 'center' alignment centers under anchor
    const centered = computeViewportPopoverPosition(
      { top: 100, left: 300, right: 400, bottom: 144, width: 100, height: 44 },
      { width: 200, height: 180 },
      { width: 1024, height: 768 },
      { preferredAlign: 'center' },
    );
    expect(centered.left).toBe(250); // 350 - 100
  });
});
