import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTwoFingerGestureRecognizer,
  DOUBLE_TAP_DISAMBIGUATION_MS,
  MAX_INTER_TAP_MS,
  MAX_SIMULTANEOUS_STAGGER_MS,
  MAX_SPREAD_DELTA_PX,
  MAX_TAP_DURATION_MS,
  MAX_TAP_TRAVEL_PX,
} from './twoFingerGesture';

function performTwoFingerTap(
  rec: ReturnType<typeof createTwoFingerGestureRecognizer>,
  advance: (ms: number) => void,
  opts: {
    staggerMs?: number;
    holdMs?: number;
    p1?: { x: number; y: number };
    p2?: { x: number; y: number };
    move1?: { x: number; y: number };
    move2?: { x: number; y: number };
    pointerType?: string;
    pointerIds?: [number, number];
  } = {},
) {
  const [id1, id2] = opts.pointerIds ?? [1, 2];
  const p1 = opts.p1 ?? { x: 180, y: 260 };
  const p2 = opts.p2 ?? { x: 240, y: 260 };
  const pointerType = opts.pointerType ?? 'touch';

  rec.onPointerDown({ pointerId: id1, pointerType, clientX: p1.x, clientY: p1.y });
  if (opts.staggerMs) advance(opts.staggerMs);
  rec.onPointerDown({ pointerId: id2, pointerType, clientX: p2.x, clientY: p2.y });

  if (opts.move1) {
    rec.onPointerMove({ pointerId: id1, pointerType, clientX: opts.move1.x, clientY: opts.move1.y });
  }
  if (opts.move2) {
    rec.onPointerMove({ pointerId: id2, pointerType, clientX: opts.move2.x, clientY: opts.move2.y });
  }

  if (opts.holdMs) advance(opts.holdMs);

  const up1 = opts.move1 ?? p1;
  const up2 = opts.move2 ?? p2;
  rec.onPointerUp({ pointerId: id1, pointerType, clientX: up1.x, clientY: up1.y });
  rec.onPointerUp({ pointerId: id2, pointerType, clientX: up2.x, clientY: up2.y });
}

describe('twoFingerGesture recognizer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits double-tap only after disambiguation window and never before', () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    const onGesture = vi.fn();
    const rec = createTwoFingerGestureRecognizer({
      enabled: true,
      onGesture,
      now: () => nowMs,
    });
    const advance = (ms: number) => {
      nowMs += ms;
      vi.advanceTimersByTime(ms);
    };

    performTwoFingerTap(rec, advance, { staggerMs: 15, holdMs: 30 });
    advance(100);
    performTwoFingerTap(rec, advance, { staggerMs: 15, holdMs: 30 });

    expect(onGesture).not.toHaveBeenCalled();
    advance(DOUBLE_TAP_DISAMBIGUATION_MS - 1);
    expect(onGesture).not.toHaveBeenCalled();

    advance(1);
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(onGesture).toHaveBeenCalledWith('double');
    rec.destroy();
  });

  it('emits triple-tap immediately on 3rd tap without emitting double-tap first', () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    const onGesture = vi.fn();
    const rec = createTwoFingerGestureRecognizer({
      enabled: true,
      onGesture,
      now: () => nowMs,
    });
    const advance = (ms: number) => {
      nowMs += ms;
      vi.advanceTimersByTime(ms);
    };

    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 25 });
    advance(95);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 25 });
    expect(onGesture).not.toHaveBeenCalled();

    advance(95);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 25 });
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(onGesture).toHaveBeenCalledWith('triple');

    // Advancing past disambiguation window must not double-fire
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 100);
    expect(onGesture).toHaveBeenCalledTimes(1);
    rec.destroy();
  });

  it('rejects disabled recognizer, mouse pointers, 1-finger taps, and 3-finger touches', () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const onGesture = vi.fn();
    const rec = createTwoFingerGestureRecognizer({
      enabled: false,
      onGesture,
      now: () => nowMs,
    });
    const advance = (ms: number) => {
      nowMs += ms;
      vi.advanceTimersByTime(ms);
    };

    // Disabled
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(100);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();

    rec.setEnabled(true);

    // Mouse pointerType ignored
    performTwoFingerTap(rec, advance, { pointerType: 'mouse', staggerMs: 10, holdMs: 20 });
    advance(100);
    performTwoFingerTap(rec, advance, { pointerType: 'mouse', staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();

    // 1-finger triple-tap rejected
    for (let i = 0; i < 3; i += 1) {
      rec.onPointerDown({ pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 200 });
      advance(20);
      rec.onPointerUp({ pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 200 });
      advance(80);
    }
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();

    // 3-finger double-tap rejected
    for (let i = 0; i < 2; i += 1) {
      rec.onPointerDown({ pointerId: 1, pointerType: 'touch', clientX: 160, clientY: 200 });
      rec.onPointerDown({ pointerId: 2, pointerType: 'touch', clientX: 220, clientY: 200 });
      rec.onPointerDown({ pointerId: 3, pointerType: 'touch', clientX: 280, clientY: 200 });
      advance(25);
      rec.onPointerUp({ pointerId: 1, pointerType: 'touch', clientX: 160, clientY: 200 });
      rec.onPointerUp({ pointerId: 2, pointerType: 'touch', clientX: 220, clientY: 200 });
      rec.onPointerUp({ pointerId: 3, pointerType: 'touch', clientX: 280, clientY: 200 });
      advance(90);
    }
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();
    rec.destroy();
  });

  it('rejects excessive stagger, hold duration, pointer travel, pinch spread delta, inter-tap gap, and pointercancel', () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const onGesture = vi.fn();
    const rec = createTwoFingerGestureRecognizer({
      enabled: true,
      onGesture,
      now: () => nowMs,
    });
    const advance = (ms: number) => {
      nowMs += ms;
      vi.advanceTimersByTime(ms);
    };

    // 1. Stagger > MAX_SIMULTANEOUS_STAGGER_MS
    performTwoFingerTap(rec, advance, { staggerMs: MAX_SIMULTANEOUS_STAGGER_MS + 20, holdMs: 20 });
    advance(90);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();
    rec.reset();

    // 2. Hold > MAX_TAP_DURATION_MS
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: MAX_TAP_DURATION_MS + 50 });
    advance(90);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();
    rec.reset();

    // 3. Travel > MAX_TAP_TRAVEL_PX
    performTwoFingerTap(rec, advance, {
      p1: { x: 180, y: 260 },
      move1: { x: 180 + MAX_TAP_TRAVEL_PX + 10, y: 260 },
      staggerMs: 10,
      holdMs: 20,
    });
    advance(90);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();
    rec.reset();

    // 4. Spread delta > MAX_SPREAD_DELTA_PX (pinch within small per-finger travel)
    performTwoFingerTap(rec, advance, {
      p1: { x: 200, y: 260 },
      p2: { x: 260, y: 260 },
      move1: { x: 200 - (MAX_SPREAD_DELTA_PX / 2 + 4), y: 260 },
      move2: { x: 260 + (MAX_SPREAD_DELTA_PX / 2 + 4), y: 260 },
      staggerMs: 10,
      holdMs: 20,
    });
    advance(90);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();
    rec.reset();

    // 5. Inter-tap gap > MAX_INTER_TAP_MS
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(MAX_INTER_TAP_MS + 30);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();
    rec.reset();

    // 6. pointercancel aborts sequence and recovers cleanly on next valid double-tap
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(90);
    rec.onPointerDown({ pointerId: 1, pointerType: 'touch', clientX: 180, clientY: 260 });
    rec.onPointerDown({ pointerId: 2, pointerType: 'touch', clientX: 240, clientY: 260 });
    rec.onPointerCancel({ pointerId: 1, pointerType: 'touch', clientX: 180, clientY: 260 });
    rec.onPointerUp({ pointerId: 2, pointerType: 'touch', clientX: 240, clientY: 260 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS + 50);
    expect(onGesture).not.toHaveBeenCalled();

    // Next valid 2-finger double-tap succeeds
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(90);
    performTwoFingerTap(rec, advance, { staggerMs: 10, holdMs: 20 });
    advance(DOUBLE_TAP_DISAMBIGUATION_MS);
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(onGesture).toHaveBeenCalledWith('double');
    rec.destroy();
  });
});
