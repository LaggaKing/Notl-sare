export type TwoFingerGestureType = 'double' | 'triple';

export interface TwoFingerPointerInput {
  pointerId: number;
  pointerType?: string;
  clientX: number;
  clientY: number;
}

export type GestureTimerId = ReturnType<typeof setTimeout>;

export interface TwoFingerGestureOptions {
  enabled?: boolean;
  onGesture: (gesture: TwoFingerGestureType) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => GestureTimerId;
  clearTimer?: (id: GestureTimerId) => void;
}

export interface TwoFingerGestureRecognizer {
  onPointerDown: (pointer: TwoFingerPointerInput) => void;
  onPointerMove: (pointer: TwoFingerPointerInput) => void;
  onPointerUp: (pointer: TwoFingerPointerInput) => void;
  onPointerCancel: (pointer: TwoFingerPointerInput) => void;
  setEnabled: (enabled: boolean) => void;
  reset: () => void;
  destroy: () => void;
}

export const MAX_SIMULTANEOUS_STAGGER_MS = 120;
export const MAX_TAP_DURATION_MS = 350;
export const MAX_TAP_TRAVEL_PX = 20;
export const MAX_SPREAD_DELTA_PX = 22;
export const MAX_INTER_TAP_MS = 320;
export const DOUBLE_TAP_DISAMBIGUATION_MS = 260;

interface TrackedPointer {
  startX: number;
  startY: number;
  x: number;
  y: number;
}

interface ActiveContact {
  startTime: number;
  secondDownTime: number | null;
  initialSpreadDist: number | null;
  invalidated: boolean;
  pointers: Map<number, TrackedPointer>;
  distinctPointerIds: Set<number>;
}

function defaultNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function defaultSetTimer(fn: () => void, ms: number): GestureTimerId {
  return globalThis.setTimeout(fn, ms);
}

function defaultClearTimer(id: GestureTimerId): void {
  globalThis.clearTimeout(id);
}

function computeSpread(pointers: Map<number, TrackedPointer>): number | null {
  if (pointers.size !== 2) return null;
  const iter = pointers.values();
  const a = iter.next().value;
  const b = iter.next().value;
  if (!a || !b) return null;
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function isTouchLikePointer(pointer: TwoFingerPointerInput): boolean {
  return pointer.pointerType !== 'mouse';
}

export function createTwoFingerGestureRecognizer(
  options: TwoFingerGestureOptions,
): TwoFingerGestureRecognizer {
  let enabled = options.enabled ?? true;
  const onGesture = options.onGesture;
  const now = options.now ?? defaultNow;
  const setTimer = options.setTimer ?? defaultSetTimer;
  const clearTimer = options.clearTimer ?? defaultClearTimer;

  let currentContact: ActiveContact | null = null;
  let tapCount = 0;
  let lastTapEndTime: number | null = null;
  let disambiguationTimer: GestureTimerId | null = null;

  function clearPendingTimer() {
    if (disambiguationTimer !== null) {
      clearTimer(disambiguationTimer);
      disambiguationTimer = null;
    }
  }

  function resetSequence() {
    clearPendingTimer();
    tapCount = 0;
    lastTapEndTime = null;
  }

  function reset() {
    resetSequence();
    currentContact = null;
  }

  function setEnabled(next: boolean) {
    if (enabled === next) return;
    enabled = next;
    reset();
  }

  function onPointerDown(pointer: TwoFingerPointerInput) {
    if (!enabled || !isTouchLikePointer(pointer)) return;
    const t = now();

    clearPendingTimer();

    if (!currentContact) {
      if (lastTapEndTime !== null && t - lastTapEndTime > MAX_INTER_TAP_MS) {
        tapCount = 0;
        lastTapEndTime = null;
      }
      currentContact = {
        startTime: t,
        secondDownTime: null,
        initialSpreadDist: null,
        invalidated: false,
        pointers: new Map(),
        distinctPointerIds: new Set(),
      };
    }

    currentContact.distinctPointerIds.add(pointer.pointerId);
    currentContact.pointers.set(pointer.pointerId, {
      startX: pointer.clientX,
      startY: pointer.clientY,
      x: pointer.clientX,
      y: pointer.clientY,
    });

    if (currentContact.distinctPointerIds.size > 2 || currentContact.pointers.size >= 3) {
      currentContact.invalidated = true;
      return;
    }

    if (
      currentContact.pointers.size === 2 &&
      currentContact.secondDownTime === null
    ) {
      currentContact.secondDownTime = t;
      if (t - currentContact.startTime > MAX_SIMULTANEOUS_STAGGER_MS) {
        currentContact.invalidated = true;
      } else {
        currentContact.initialSpreadDist = computeSpread(currentContact.pointers);
      }
    }
  }

  function onPointerMove(pointer: TwoFingerPointerInput) {
    if (!enabled || !isTouchLikePointer(pointer) || !currentContact) return;
    const tracked = currentContact.pointers.get(pointer.pointerId);
    if (!tracked) return;

    tracked.x = pointer.clientX;
    tracked.y = pointer.clientY;

    if (currentContact.invalidated) return;

    const travel = Math.hypot(
      tracked.x - tracked.startX,
      tracked.y - tracked.startY,
    );
    if (travel > MAX_TAP_TRAVEL_PX) {
      currentContact.invalidated = true;
      return;
    }

    if (now() - currentContact.startTime > MAX_TAP_DURATION_MS) {
      currentContact.invalidated = true;
      return;
    }

    if (
      currentContact.pointers.size === 2 &&
      currentContact.initialSpreadDist !== null
    ) {
      const spread = computeSpread(currentContact.pointers);
      if (
        spread !== null &&
        Math.abs(spread - currentContact.initialSpreadDist) > MAX_SPREAD_DELTA_PX
      ) {
        currentContact.invalidated = true;
      }
    }
  }

  function onPointerUp(pointer: TwoFingerPointerInput) {
    if (!isTouchLikePointer(pointer) || !currentContact) return;
    const tracked = currentContact.pointers.get(pointer.pointerId);
    if (!tracked) return;

    const t = now();
    const travel = Math.hypot(
      pointer.clientX - tracked.startX,
      pointer.clientY - tracked.startY,
    );
    if (travel > MAX_TAP_TRAVEL_PX) {
      currentContact.invalidated = true;
    }

    currentContact.pointers.delete(pointer.pointerId);

    if (currentContact.pointers.size > 0) {
      return;
    }

    const finished = currentContact;
    currentContact = null;

    const isValidTap =
      enabled &&
      !finished.invalidated &&
      finished.distinctPointerIds.size === 2 &&
      finished.secondDownTime !== null &&
      finished.secondDownTime - finished.startTime <= MAX_SIMULTANEOUS_STAGGER_MS &&
      t - finished.startTime <= MAX_TAP_DURATION_MS;

    if (!isValidTap) {
      resetSequence();
      return;
    }

    tapCount += 1;
    lastTapEndTime = t;

    if (tapCount === 2) {
      disambiguationTimer = setTimer(() => {
        disambiguationTimer = null;
        tapCount = 0;
        lastTapEndTime = null;
        if (enabled) {
          onGesture('double');
        }
      }, DOUBLE_TAP_DISAMBIGUATION_MS);
    } else if (tapCount >= 3) {
      resetSequence();
      onGesture('triple');
    }
  }

  function onPointerCancel(pointer: TwoFingerPointerInput) {
    if (!isTouchLikePointer(pointer)) return;
    resetSequence();
    if (!currentContact) return;
    currentContact.invalidated = true;
    currentContact.pointers.delete(pointer.pointerId);
    if (currentContact.pointers.size === 0) {
      currentContact = null;
    }
  }

  function destroy() {
    reset();
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    setEnabled,
    reset,
    destroy,
  };
}
