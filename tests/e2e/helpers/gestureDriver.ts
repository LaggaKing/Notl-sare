import { act, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';

export interface PointerPoint {
  x: number;
  y: number;
}

export interface TwoFingerTapOptions {
  pointer1?: PointerPoint;
  pointer2?: PointerPoint;
  pointerIds?: [number, number];
  pointerType?: 'touch' | 'pen' | 'mouse';
  staggerMs?: number;
  holdMs?: number;
  interTapMs?: number;
  settleMs?: number;
}

export interface SingleFingerTapOptions {
  pointerId?: number;
  pointerType?: 'touch' | 'pen' | 'mouse';
  holdMs?: number;
}

export interface SingleFingerDrawOptions {
  pointerId?: number;
  pointerType?: 'touch' | 'pen' | 'mouse';
  stepMs?: number;
}

export interface PinchZoomOptions {
  center?: PointerPoint;
  startDistance?: number;
  endDistance?: number;
  steps?: number;
  stepMs?: number;
  pointerIds?: [number, number];
  pointerType?: 'touch' | 'pen' | 'mouse';
}

export interface ExcessiveTravelOptions {
  start1?: PointerPoint;
  start2?: PointerPoint;
  deltaX?: number;
  deltaY?: number;
  steps?: number;
  stepMs?: number;
  pointerIds?: [number, number];
  pointerType?: 'touch' | 'pen' | 'mouse';
}

export interface WheelDispatchOptions {
  deltaY?: number;
  deltaX?: number;
  deltaZ?: number;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  clientX?: number;
  clientY?: number;
}

export function advanceGestureTime(ms: number): void {
  if (ms <= 0) return;
  if (typeof vi.isFakeTimers === 'function' && vi.isFakeTimers()) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }
}

export function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: PointerEventInit = {},
): PointerEvent {
  const pointerId = init.pointerId ?? 1;
  const isUpOrCancel = type === 'pointerup' || type === 'pointercancel';
  const event = new window.PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    pointerId,
    pointerType: init.pointerType ?? 'touch',
    isPrimary: init.isPrimary ?? pointerId === 1,
    button: init.button ?? (type === 'pointermove' ? -1 : 0),
    buttons: init.buttons ?? (isUpOrCancel ? 0 : 1),
    pressure: init.pressure ?? (isUpOrCancel ? 0 : 0.5),
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    ...init,
  });
  fireEvent(target, event);
  return event;
}

function performSingleTwoFingerTapCycle(
  target: EventTarget,
  p1: PointerPoint,
  p2: PointerPoint,
  id1: number,
  id2: number,
  pointerType: 'touch' | 'pen' | 'mouse',
  staggerMs: number,
  holdMs: number,
): void {
  dispatchPointer(target, 'pointerdown', {
    pointerId: id1,
    pointerType,
    isPrimary: true,
    clientX: p1.x,
    clientY: p1.y,
  });

  if (staggerMs > 0) {
    advanceGestureTime(staggerMs);
  }

  dispatchPointer(target, 'pointerdown', {
    pointerId: id2,
    pointerType,
    isPrimary: false,
    clientX: p2.x,
    clientY: p2.y,
  });

  if (holdMs > 0) {
    advanceGestureTime(holdMs);
  }

  dispatchPointer(target, 'pointerup', {
    pointerId: id1,
    pointerType,
    isPrimary: true,
    clientX: p1.x,
    clientY: p1.y,
  });

  dispatchPointer(target, 'pointerup', {
    pointerId: id2,
    pointerType,
    isPrimary: false,
    clientX: p2.x,
    clientY: p2.y,
  });
}

export function twoFingerTap(
  target: EventTarget,
  options: TwoFingerTapOptions = {},
): void {
  const p1 = options.pointer1 ?? { x: 180, y: 260 };
  const p2 = options.pointer2 ?? { x: 240, y: 260 };
  const [id1, id2] = options.pointerIds ?? [1, 2];
  const pointerType = options.pointerType ?? 'touch';
  const staggerMs = options.staggerMs ?? 12;
  const holdMs = options.holdMs ?? 30;
  const settleMs = options.settleMs ?? 0;

  performSingleTwoFingerTapCycle(
    target,
    p1,
    p2,
    id1,
    id2,
    pointerType,
    staggerMs,
    holdMs,
  );
  if (settleMs > 0) {
    advanceGestureTime(settleMs);
  }
}

export function twoFingerDoubleTap(
  target: EventTarget,
  options: TwoFingerTapOptions = {},
): void {
  const p1 = options.pointer1 ?? { x: 180, y: 260 };
  const p2 = options.pointer2 ?? { x: 240, y: 260 };
  const [id1, id2] = options.pointerIds ?? [1, 2];
  const pointerType = options.pointerType ?? 'touch';
  const staggerMs = options.staggerMs ?? 12;
  const holdMs = options.holdMs ?? 30;
  const interTapMs = options.interTapMs ?? 110;
  const settleMs = options.settleMs ?? 350;

  performSingleTwoFingerTapCycle(
    target,
    p1,
    p2,
    id1,
    id2,
    pointerType,
    staggerMs,
    holdMs,
  );
  advanceGestureTime(interTapMs);
  performSingleTwoFingerTapCycle(
    target,
    p1,
    p2,
    id1,
    id2,
    pointerType,
    staggerMs,
    holdMs,
  );

  if (settleMs > 0) {
    advanceGestureTime(settleMs);
  }
}

export function twoFingerTripleTap(
  target: EventTarget,
  options: TwoFingerTapOptions = {},
): void {
  const p1 = options.pointer1 ?? { x: 180, y: 260 };
  const p2 = options.pointer2 ?? { x: 240, y: 260 };
  const [id1, id2] = options.pointerIds ?? [1, 2];
  const pointerType = options.pointerType ?? 'touch';
  const staggerMs = options.staggerMs ?? 12;
  const holdMs = options.holdMs ?? 30;
  const interTapMs = options.interTapMs ?? 110;
  const settleMs = options.settleMs ?? 350;

  for (let i = 0; i < 3; i += 1) {
    if (i > 0) {
      advanceGestureTime(interTapMs);
    }
    performSingleTwoFingerTapCycle(
      target,
      p1,
      p2,
      id1,
      id2,
      pointerType,
      staggerMs,
      holdMs,
    );
  }

  if (settleMs > 0) {
    advanceGestureTime(settleMs);
  }
}

export function singleFingerTap(
  target: EventTarget,
  point: PointerPoint = { x: 250, y: 350 },
  options: SingleFingerTapOptions = {},
): void {
  const pointerId = options.pointerId ?? 1;
  const pointerType = options.pointerType ?? 'touch';
  const holdMs = options.holdMs ?? 30;

  dispatchPointer(target, 'pointerdown', {
    pointerId,
    pointerType,
    isPrimary: true,
    clientX: point.x,
    clientY: point.y,
  });
  advanceGestureTime(holdMs);
  dispatchPointer(target, 'pointerup', {
    pointerId,
    pointerType,
    isPrimary: true,
    clientX: point.x,
    clientY: point.y,
  });
}

export function singleFingerDraw(
  target: EventTarget,
  points: PointerPoint[],
  options: SingleFingerDrawOptions = {},
): void {
  if (points.length === 0) return;
  const pointerId = options.pointerId ?? 1;
  const pointerType = options.pointerType ?? 'touch';
  const stepMs = options.stepMs ?? 16;

  const first = points[0];
  dispatchPointer(target, 'pointerdown', {
    pointerId,
    pointerType,
    isPrimary: true,
    clientX: first.x,
    clientY: first.y,
  });

  for (let i = 1; i < points.length; i += 1) {
    advanceGestureTime(stepMs);
    dispatchPointer(target, 'pointermove', {
      pointerId,
      pointerType,
      isPrimary: true,
      clientX: points[i].x,
      clientY: points[i].y,
    });
  }

  const last = points[points.length - 1];
  advanceGestureTime(stepMs);
  dispatchPointer(target, 'pointerup', {
    pointerId,
    pointerType,
    isPrimary: true,
    clientX: last.x,
    clientY: last.y,
  });
}

export function pinchZoom(
  target: EventTarget,
  options: PinchZoomOptions = {},
): void {
  const center = options.center ?? { x: 250, y: 350 };
  const startHalf = (options.startDistance ?? 80) / 2;
  const endHalf = (options.endDistance ?? 220) / 2;
  const steps = Math.max(2, options.steps ?? 5);
  const stepMs = options.stepMs ?? 16;
  const [id1, id2] = options.pointerIds ?? [1, 2];
  const pointerType = options.pointerType ?? 'touch';

  dispatchPointer(target, 'pointerdown', {
    pointerId: id1,
    pointerType,
    isPrimary: true,
    clientX: center.x - startHalf,
    clientY: center.y,
  });
  dispatchPointer(target, 'pointerdown', {
    pointerId: id2,
    pointerType,
    isPrimary: false,
    clientX: center.x + startHalf,
    clientY: center.y,
  });

  for (let step = 1; step <= steps; step += 1) {
    advanceGestureTime(stepMs);
    const t = step / steps;
    const half = startHalf + (endHalf - startHalf) * t;
    dispatchPointer(target, 'pointermove', {
      pointerId: id1,
      pointerType,
      isPrimary: true,
      clientX: center.x - half,
      clientY: center.y,
    });
    dispatchPointer(target, 'pointermove', {
      pointerId: id2,
      pointerType,
      isPrimary: false,
      clientX: center.x + half,
      clientY: center.y,
    });
  }

  dispatchPointer(target, 'pointerup', {
    pointerId: id1,
    pointerType,
    isPrimary: true,
    clientX: center.x - endHalf,
    clientY: center.y,
  });
  dispatchPointer(target, 'pointerup', {
    pointerId: id2,
    pointerType,
    isPrimary: false,
    clientX: center.x + endHalf,
    clientY: center.y,
  });
}

export function excessiveTravelTwoFingerTap(
  target: EventTarget,
  options: ExcessiveTravelOptions = {},
): void {
  const start1 = options.start1 ?? { x: 180, y: 260 };
  const start2 = options.start2 ?? { x: 240, y: 260 };
  const deltaX = options.deltaX ?? 45;
  const deltaY = options.deltaY ?? 45;
  const steps = Math.max(2, options.steps ?? 3);
  const stepMs = options.stepMs ?? 16;
  const [id1, id2] = options.pointerIds ?? [1, 2];
  const pointerType = options.pointerType ?? 'touch';

  dispatchPointer(target, 'pointerdown', {
    pointerId: id1,
    pointerType,
    isPrimary: true,
    clientX: start1.x,
    clientY: start1.y,
  });
  dispatchPointer(target, 'pointerdown', {
    pointerId: id2,
    pointerType,
    isPrimary: false,
    clientX: start2.x,
    clientY: start2.y,
  });

  for (let step = 1; step <= steps; step += 1) {
    advanceGestureTime(stepMs);
    const t = step / steps;
    dispatchPointer(target, 'pointermove', {
      pointerId: id1,
      pointerType,
      isPrimary: true,
      clientX: start1.x + deltaX * t,
      clientY: start1.y + deltaY * t,
    });
    dispatchPointer(target, 'pointermove', {
      pointerId: id2,
      pointerType,
      isPrimary: false,
      clientX: start2.x + deltaX * t,
      clientY: start2.y + deltaY * t,
    });
  }

  dispatchPointer(target, 'pointerup', {
    pointerId: id1,
    pointerType,
    isPrimary: true,
    clientX: start1.x + deltaX,
    clientY: start1.y + deltaY,
  });
  dispatchPointer(target, 'pointerup', {
    pointerId: id2,
    pointerType,
    isPrimary: false,
    clientX: start2.x + deltaX,
    clientY: start2.y + deltaY,
  });
}

export function dispatchPointerCancel(
  target: EventTarget,
  pointerIds: number[] = [1, 2],
  point: PointerPoint = { x: 200, y: 260 },
): void {
  for (const pointerId of pointerIds) {
    dispatchPointer(target, 'pointercancel', {
      pointerId,
      isPrimary: pointerId === pointerIds[0],
      clientX: point.x,
      clientY: point.y,
    });
  }
}

export function dispatchWheel(
  target: EventTarget,
  options: WheelDispatchOptions = {},
): WheelEvent {
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    deltaY: options.deltaY ?? 0,
    deltaX: options.deltaX ?? 0,
    deltaZ: options.deltaZ ?? 0,
    ctrlKey: options.ctrlKey ?? false,
    shiftKey: options.shiftKey ?? false,
    clientX: options.clientX ?? 250,
    clientY: options.clientY ?? 350,
  });
  fireEvent(target, event);
  return event;
}
