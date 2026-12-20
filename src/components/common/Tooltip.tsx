import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import './tooltip.css';

export interface TooltipProps {
  content: string;
  disabledReason?: string | null;
  placement?: 'top' | 'bottom' | 'auto';
  fullWidth?: boolean;
  className?: string;
  children: React.ReactNode;
}

interface TooltipPosition {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 8;

function hasDisabledChild(children: React.ReactNode): boolean {
  if (!React.isValidElement<{ disabled?: unknown }>(children)) {
    return false;
  }
  return children.props.disabled === true;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

export function Tooltip({
  content,
  disabledReason,
  placement = 'auto',
  fullWidth = false,
  className,
  children,
}: TooltipProps) {
  const trimmedContent = content.trim();
  const hasContent = trimmedContent.length > 0;
  const trimmedReason = disabledReason?.trim() ?? '';
  const hasReason = trimmedReason.length > 0;

  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const suppressNextFocusRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const tooltipId = useId();

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TooltipPosition>({
    top: VIEWPORT_MARGIN,
    left: VIEWPORT_MARGIN,
    placement: placement === 'bottom' ? 'bottom' : 'top',
  });

  const clearSuppressTimer = useCallback(() => {
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearSuppressTimer();
    };
  }, [clearSuppressTimer]);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open || !hasContent) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    const handleViewportChange = () => {
      setOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [open, hasContent]);

  useLayoutEffect(() => {
    if (!open || !hasContent) {
      return;
    }
    const anchorEl = anchorRef.current;
    const bubbleEl = bubbleRef.current;
    if (!anchorEl || !bubbleEl) {
      return;
    }

    const anchorRect = anchorEl.getBoundingClientRect();
    const bubbleRect = bubbleEl.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh = window.innerHeight || document.documentElement.clientHeight || 768;

    const idealLeft = anchorRect.left + anchorRect.width / 2 - bubbleRect.width / 2;
    const left = clamp(
      idealLeft,
      VIEWPORT_MARGIN,
      vw - bubbleRect.width - VIEWPORT_MARGIN,
    );

    const topCandidate = anchorRect.top - bubbleRect.height - ANCHOR_GAP;
    const bottomCandidate = anchorRect.bottom + ANCHOR_GAP;

    let resolvedPlacement: 'top' | 'bottom';
    let rawTop: number;

    if (placement === 'top') {
      resolvedPlacement = 'top';
      rawTop = topCandidate;
    } else if (placement === 'bottom') {
      resolvedPlacement = 'bottom';
      rawTop = bottomCandidate;
    } else {
      const fitsTop = topCandidate >= VIEWPORT_MARGIN;
      const fitsBottom = bottomCandidate + bubbleRect.height <= vh - VIEWPORT_MARGIN;
      const moreRoomBelow = vh - anchorRect.bottom > anchorRect.top;

      if (fitsTop) {
        resolvedPlacement = 'top';
        rawTop = topCandidate;
      } else if (fitsBottom || moreRoomBelow) {
        resolvedPlacement = 'bottom';
        rawTop = bottomCandidate;
      } else {
        resolvedPlacement = 'top';
        rawTop = topCandidate;
      }
    }

    const top = clamp(
      rawTop,
      VIEWPORT_MARGIN,
      vh - bubbleRect.height - VIEWPORT_MARGIN,
    );

    setPosition({ top, left, placement: resolvedPlacement });
  }, [open, hasContent, trimmedContent, trimmedReason, placement]);

  if (!hasContent) {
    return <>{children}</>;
  }

  const isDisabledChild = hasDisabledChild(children);
  const anchorClassName = [
    'nl-tooltip-anchor',
    fullWidth ? 'nl-tooltip-anchor--full' : '',
    isDisabledChild ? 'nl-tooltip-anchor--disabled' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const markTouchFocusSuppress = useCallback(() => {
    suppressNextFocusRef.current = true;
    clearSuppressTimer();
    suppressTimerRef.current = window.setTimeout(() => {
      suppressNextFocusRef.current = false;
      suppressTimerRef.current = null;
    }, 400);
  }, [clearSuppressTimer]);

  const handlePointerDown = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (event.pointerType === 'touch') {
      markTouchFocusSuppress();
    }
    setOpen(false);
  };

  const handleTouchStart = () => {
    markTouchFocusSuppress();
    setOpen(false);
  };

  const handleFocusCapture = () => {
    if (suppressNextFocusRef.current) {
      suppressNextFocusRef.current = false;
      clearSuppressTimer();
      return;
    }
    setOpen(true);
  };

  const handleBlurCapture = (event: React.FocusEvent<HTMLSpanElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      close();
    }
  };

  return (
    <>
      <span
        ref={anchorRef}
        className={anchorClassName}
        data-tooltip={content}
        data-tooltip-disabled-reason={disabledReason || undefined}
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={close}
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
        onPointerDown={handlePointerDown}
        onTouchStart={handleTouchStart}
      >
        {children}
      </span>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={bubbleRef}
              id={tooltipId}
              role="tooltip"
              className={`nl-tooltip-bubble nl-tooltip-bubble--${position.placement}`}
              style={{
                top: `${position.top}px`,
                left: `${position.left}px`,
              }}
            >
              <div className="nl-tooltip-content">{content}</div>
              {hasReason && (
                <div className="nl-tooltip-disabled-reason">{disabledReason}</div>
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
