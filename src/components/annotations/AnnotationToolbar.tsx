import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './annotations.css';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Highlighter,
  Layers,
  MousePointer2,
  Pen,
  Pencil,
  Plus,
  Redo2,
  Shapes,
  Stamp,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import type { AnnotationLayer, AppLanguage, ShapeType } from '../../types';
import { Tooltip, computeViewportPopoverPosition } from '../common';
import {
  HIGHLIGHTER_COLOR_PRESETS,
  PEN_COLOR_PRESETS,
  STAMP_COLOR_PRESETS,
  clampToolOpacity,
  type AnnotationToolState,
} from './geometry';
import {
  getAnnotationTranslations,
  type AnnotationTool,
  type StrokeSizePreset,
} from './i18n';
import { StampGlyph } from './StampPalette';

export interface AnnotationToolbarProps {
  language: AppLanguage;
  toolState: AnnotationToolState;
  onToolStateChange: (next: AnnotationToolState) => void;
  layers: AnnotationLayer[];
  activeLayerId: string;
  onSelectLayer: (layerId: string) => void;
  onAddLayer: (name?: string) => void;
  onToggleLayerVisibility: (layerId: string) => void;
  onRenameLayer?: (layerId: string, name: string) => void;
  onDeleteLayer?: (layerId: string) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  showAllAnnotations: boolean;
  onToggleShowAllAnnotations: () => void;
  onClearPage?: () => void;
  onOpenStampPalette: () => void;
  onExportPdf?: () => void;
  isExportingPdf?: boolean;
  onDone: () => void;
  dockPosition?: 'top' | 'bottom';
  onDockPositionChange?: (pos: 'top' | 'bottom') => void;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

const SIZE_PRESETS: readonly StrokeSizePreset[] = ['s', 'm', 'l'] as const;
const SHAPE_TYPES: readonly ShapeType[] = [
  'line',
  'bracket',
  'circle',
  'oval',
  'slur',
] as const;

const ShapePreviewIcon: React.FC<{ shapeType: ShapeType }> = ({ shapeType }) => {
  switch (shapeType) {
    case 'line':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <line
            x1="4"
            y1="19"
            x2="20"
            y2="5"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'bracket':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M 15 4 L 8 4 L 8 20 L 15 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'circle':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <circle
            cx="12"
            cy="12"
            r="7.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
          />
        </svg>
      );
    case 'oval':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <ellipse
            cx="12"
            cy="12"
            rx="9"
            ry="5.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
          />
        </svg>
      );
    case 'slur':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M 3 16 Q 12 4 21 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );
  }
};

export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  language,
  toolState,
  onToolStateChange,
  layers,
  activeLayerId,
  onSelectLayer,
  onAddLayer,
  onToggleLayerVisibility,
  onRenameLayer,
  onDeleteLayer,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  showAllAnnotations,
  onToggleShowAllAnnotations,
  onClearPage,
  onOpenStampPalette,
  onExportPdf,
  isExportingPdf = false,
  onDone,
  dockPosition: controlledDockPosition,
  onDockPositionChange,
  collapsed: controlledCollapsed,
  onCollapsedChange,
}) => {
  const t = getAnnotationTranslations(language);
  const [internalDock, setInternalDock] = useState<'top' | 'bottom'>('top');
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const setCollapsed = (next: boolean) => {
    if (controlledCollapsed === undefined) {
      setInternalCollapsed(next);
    }
    onCollapsedChange?.(next);
  };
  const [layersOpen, setLayersOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null);
  const [editingLayerName, setEditingLayerName] = useState('');
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const layersButtonRef = useRef<HTMLButtonElement | null>(null);
  const layersPopoverRef = useRef<HTMLDivElement | null>(null);
  const [layersPos, setLayersPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    maxWidth: number;
    maxHeight: number;
  } | null>(null);

  const dockPosition = controlledDockPosition ?? internalDock;
  const setDockPosition = (pos: 'top' | 'bottom') => {
    setInternalDock(pos);
    onDockPositionChange?.(pos);
  };

  useEffect(() => {
    if (toolState.tool !== 'eraser') {
      setConfirmClear(false);
    }
  }, [toolState.tool]);

  useLayoutEffect(() => {
    if (!layersOpen) {
      setLayersPos(null);
      return;
    }

    const updatePosition = () => {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
      const vh = window.innerHeight || document.documentElement.clientHeight || 768;
      const margin = 12;

      const toolbarRect = toolbarRef.current?.getBoundingClientRect();
      const btnRect = layersButtonRef.current?.getBoundingClientRect();
      const popRect = layersPopoverRef.current?.getBoundingClientRect();

      const popW =
        popRect && popRect.width > 0 ? popRect.width : Math.min(360, vw - margin * 2);
      const popH = popRect && popRect.height > 0 ? popRect.height : 240;

      const anchorRect =
        btnRect && (btnRect.width > 0 || btnRect.height > 0)
          ? btnRect
          : {
              top: 0,
              left: vw / 2,
              right: vw / 2,
              bottom: 0,
              width: 0,
              height: 0,
            };

      const horizontal = computeViewportPopoverPosition(
        anchorRect,
        { width: popW, height: popH },
        { width: vw, height: vh },
        {
          margin,
          gap: 8,
          preferredAlign: 'center',
          preferredVertical: dockPosition === 'top' ? 'bottom' : 'top',
          maxHeightCap: Math.max(140, vh - margin * 2),
        },
      );

      if (dockPosition === 'top') {
        const anchorBottom =
          toolbarRect && toolbarRect.height > 0 ? toolbarRect.bottom : 140;
        const viewportCap = Math.max(100, Math.round(vh - margin * 2));
        let top = Math.max(margin, Math.round(anchorBottom + 8));
        let maxHeight = Math.round(vh - top - margin);
        if (maxHeight < 140) {
          maxHeight = Math.min(viewportCap, 140);
          top = Math.max(margin, Math.round(vh - maxHeight - margin));
        }
        setLayersPos({
          left: horizontal.left,
          top,
          maxWidth: horizontal.maxWidth,
          maxHeight,
        });
      } else {
        const anchorTop =
          toolbarRect && toolbarRect.height > 0 ? toolbarRect.top : vh - 140;
        const maxAllowedBottom = Math.max(margin, Math.round(vh - 120 - margin));
        const bottom = Math.min(
          maxAllowedBottom,
          Math.max(margin, Math.round(vh - anchorTop + 8)),
        );
        const maxHeight = Math.max(
          120,
          Math.min(
            Math.max(140, Math.round(anchorTop - 20)),
            Math.round(vh - bottom - margin),
          ),
        );
        setLayersPos({
          left: horizontal.left,
          bottom,
          maxWidth: horizontal.maxWidth,
          maxHeight,
        });
      }
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && toolbarRef.current) {
      observer = new ResizeObserver(updatePosition);
      observer.observe(toolbarRef.current);
    }

    return () => {
      window.removeEventListener('resize', updatePosition);
      observer?.disconnect();
    };
  }, [layersOpen, dockPosition, toolState.tool]);

  useEffect(() => {
    if (!layersOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !layersPopoverRef.current?.contains(target) &&
        !layersButtonRef.current?.contains(target)
      ) {
        setLayersOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingLayerId !== null) return;
        e.preventDefault();
        e.stopPropagation();
        setLayersOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [layersOpen, editingLayerId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (canUndo) {
          e.preventDefault();
          onUndo();
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (canRedo) {
          e.preventDefault();
          onRedo();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canUndo, canRedo, onUndo, onRedo]);

  const selectTool = (tool: AnnotationTool) => {
    onToolStateChange({ ...toolState, tool });
    if (collapsed) {
      setCollapsed(false);
    }
  };

  const renderSizeButtons = (
    activeSize: StrokeSizePreset,
    onSelect: (size: StrokeSizePreset) => void
  ) => (
    <div className="notl-sare-ann-group">
      {SIZE_PRESETS.map((sz) => (
        <button
          key={sz}
          type="button"
          className={`notl-sare-size-btn ${activeSize === sz ? 'notl-sare-size-btn--active' : ''}`}
          onClick={() => onSelect(sz)}
          aria-pressed={activeSize === sz}
          aria-label={t.sizes[sz]}
        >
          {t.sizes[sz]}
        </button>
      ))}
    </div>
  );

  const renderColorSwatches = (
    presets: ReadonlyArray<{ id: string; color: string }>,
    labels: Record<string, string>,
    activeColor: string,
    onSelect: (color: string) => void
  ) => (
    <div className="notl-sare-ann-group">
      {presets.map((preset) => {
        const isActive = activeColor.toLowerCase() === preset.color.toLowerCase();
        const label = labels[preset.id] ?? preset.color;
        return (
          <Tooltip key={preset.id} content={label}>
            <button
              type="button"
              className={`notl-sare-swatch-btn ${isActive ? 'notl-sare-swatch-btn--active' : ''}`}
              onClick={() => onSelect(preset.color)}
              aria-pressed={isActive}
              aria-label={label}
            >
              <span
                className="notl-sare-swatch-dot"
                style={{ backgroundColor: preset.color }}
              />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );

  const renderOpacityControl = (
    toolKey: 'highlighter' | 'pen' | 'shape' | 'stamp' | 'text',
    opacityValue: number | undefined,
    fallbackOpacity: number,
    onChangeOpacity: (nextOpacity: number) => void
  ) => {
    const clamped = clampToolOpacity(opacityValue, fallbackOpacity);
    const percent = Math.round(clamped * 100);
    const sliderId = `notl-sare-opacity-${toolKey}`;
    return (
      <div className="notl-sare-ann-group notl-sare-opacity-control">
        <label htmlFor={sliderId} className="notl-sare-opacity-label">
          {t.opacity.label}
        </label>
        <input
          id={sliderId}
          type="range"
          className="notl-sare-opacity-slider"
          min={10}
          max={100}
          step={1}
          value={percent}
          aria-label={`${t.opacity.label}: ${t.tools[toolKey]}`}
          aria-valuetext={`${percent}%`}
          onChange={(e) =>
            onChangeOpacity(
              clampToolOpacity(Number(e.target.value) / 100, fallbackOpacity)
            )
          }
        />
        <span className="notl-sare-opacity-value">{percent}%</span>
      </div>
    );
  };

  const renderSubRow = () => {
    switch (toolState.tool) {
      case 'highlighter':
        return (
          <div className="notl-sare-ann-subrow">
            {renderColorSwatches(
              HIGHLIGHTER_COLOR_PRESETS,
              t.highlighterColors,
              toolState.highlighterColor,
              (color) =>
                onToolStateChange({ ...toolState, highlighterColor: color })
            )}
            <div className="notl-sare-ann-divider" />
            {renderSizeButtons(toolState.highlighterSize, (sz) =>
              onToolStateChange({ ...toolState, highlighterSize: sz })
            )}
            <div className="notl-sare-ann-divider" />
            {renderOpacityControl(
              'highlighter',
              toolState.highlighterOpacity,
              0.48,
              (opacity) =>
                onToolStateChange({ ...toolState, highlighterOpacity: opacity })
            )}
          </div>
        );

      case 'pen':
        return (
          <div className="notl-sare-ann-subrow">
            {renderColorSwatches(
              PEN_COLOR_PRESETS,
              t.penColors,
              toolState.penColor,
              (color) => onToolStateChange({ ...toolState, penColor: color })
            )}
            <div className="notl-sare-ann-divider" />
            {renderSizeButtons(toolState.penSize, (sz) =>
              onToolStateChange({ ...toolState, penSize: sz })
            )}
            <div className="notl-sare-ann-divider" />
            {renderOpacityControl('pen', toolState.penOpacity, 1, (opacity) =>
              onToolStateChange({ ...toolState, penOpacity: opacity })
            )}
          </div>
        );

      case 'shape':
        return (
          <div className="notl-sare-ann-subrow">
            <div className="notl-sare-ann-group">
              {SHAPE_TYPES.map((st) => {
                const isActive = toolState.shapeType === st;
                return (
                  <Tooltip key={st} content={t.shapes[st]}>
                    <button
                      type="button"
                      className={`notl-sare-tool-btn ${isActive ? 'notl-sare-tool-btn--active' : ''}`}
                      onClick={() =>
                        onToolStateChange({ ...toolState, shapeType: st })
                      }
                      aria-pressed={isActive}
                      aria-label={t.shapes[st]}
                    >
                      <ShapePreviewIcon shapeType={st} />
                      <span className="notl-sare-tool-label">{t.shapes[st]}</span>
                    </button>
                  </Tooltip>
                );
              })}
            </div>
            <div className="notl-sare-ann-divider" />
            {renderColorSwatches(
              PEN_COLOR_PRESETS,
              t.penColors,
              toolState.shapeColor,
              (color) => onToolStateChange({ ...toolState, shapeColor: color })
            )}
            <div className="notl-sare-ann-divider" />
            {renderSizeButtons(toolState.shapeSize, (sz) =>
              onToolStateChange({ ...toolState, shapeSize: sz })
            )}
            <div className="notl-sare-ann-divider" />
            {renderOpacityControl('shape', toolState.shapeOpacity, 1, (opacity) =>
              onToolStateChange({ ...toolState, shapeOpacity: opacity })
            )}
          </div>
        );

      case 'stamp':
        return (
          <div className="notl-sare-ann-subrow">
            <button
              type="button"
              className="notl-sare-tool-btn notl-sare-tool-btn--subtle"
              onClick={onOpenStampPalette}
              aria-label={t.actions.chooseStamp}
            >
              <span style={{ width: 22, height: 22, display: 'inline-flex' }}>
                <StampGlyph stampType={toolState.stampType} />
              </span>
              <span>{t.stamps[toolState.stampType]}</span>
            </button>
            <div className="notl-sare-ann-divider" />
            {renderColorSwatches(
              STAMP_COLOR_PRESETS,
              t.stampColors,
              toolState.stampColor,
              (color) => onToolStateChange({ ...toolState, stampColor: color })
            )}
            <div className="notl-sare-ann-divider" />
            {renderSizeButtons(toolState.stampSize, (sz) =>
              onToolStateChange({ ...toolState, stampSize: sz })
            )}
            <div className="notl-sare-ann-divider" />
            {renderOpacityControl('stamp', toolState.stampOpacity, 1, (opacity) =>
              onToolStateChange({ ...toolState, stampOpacity: opacity })
            )}
          </div>
        );

      case 'text':
        return (
          <div className="notl-sare-ann-subrow">
            <span className="notl-sare-ann-hint">{t.hints.text}</span>
            <div className="notl-sare-ann-group">
              {renderColorSwatches(
                PEN_COLOR_PRESETS,
                t.penColors,
                toolState.textColor,
                (color) => onToolStateChange({ ...toolState, textColor: color })
              )}
              <div className="notl-sare-ann-divider" />
              {renderSizeButtons(toolState.textSize, (sz) =>
                onToolStateChange({ ...toolState, textSize: sz })
              )}
              <div className="notl-sare-ann-divider" />
              {renderOpacityControl('text', toolState.textOpacity, 1, (opacity) =>
                onToolStateChange({ ...toolState, textOpacity: opacity })
              )}
            </div>
          </div>
        );

      case 'eraser':
        return (
          <div className="notl-sare-ann-subrow">
            <span className="notl-sare-ann-hint">{t.hints.eraser}</span>
            {onClearPage && (
              <div className="notl-sare-ann-group">
                {!confirmClear ? (
                  <button
                    type="button"
                    className="notl-sare-btn-danger"
                    onClick={() => setConfirmClear(true)}
                  >
                    <Trash2 size={18} />
                    <span>{t.actions.clearPage}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="notl-sare-btn-danger"
                      onClick={() => {
                        setConfirmClear(false);
                        onClearPage();
                      }}
                    >
                      <Check size={18} />
                      <span>{t.actions.confirmClearPage}</span>
                    </button>
                    <Tooltip content={t.actions.cancel}>
                      <button
                        type="button"
                        className="notl-sare-btn-secondary"
                        onClick={() => setConfirmClear(false)}
                        aria-label={t.actions.cancel}
                      >
                        <X size={18} />
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
            )}
          </div>
        );

      case 'select':
        return (
          <div className="notl-sare-ann-subrow">
            <span className="notl-sare-ann-hint">{t.hints.select}</span>
          </div>
        );
    }
  };

  if (collapsed) {
    return (
      <div
        className={`notl-sare-ann-toolbar notl-sare-ann-toolbar--${dockPosition} notl-sare-ann-toolbar--collapsed`}
        role="toolbar"
        aria-label={t.tools[toolState.tool]}
      >
        <div className="notl-sare-ann-row">
          <Tooltip content={t.actions.expandToolbar}>
            <button
              type="button"
              className="notl-sare-tool-btn notl-sare-tool-btn--active"
              onClick={() => setCollapsed(false)}
              aria-label={t.actions.expandToolbar}
            >
              {dockPosition === 'top' ? (
                <ChevronDown size={20} />
              ) : (
                <ChevronUp size={20} />
              )}
              <span>{t.tools[toolState.tool]}</span>
            </button>
          </Tooltip>
          <Tooltip content={t.actions.undo}>
            <button
              type="button"
              className="notl-sare-tool-btn"
              disabled={!canUndo}
              onClick={onUndo}
              aria-label={t.actions.undo}
            >
              <Undo2 size={20} />
            </button>
          </Tooltip>
          <button
            type="button"
            className="notl-sare-tool-btn notl-sare-tool-btn--accent"
            onClick={onDone}
          >
            <Check size={18} />
            <span>{t.actions.done}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div
        ref={toolbarRef}
        className={`notl-sare-ann-toolbar notl-sare-ann-toolbar--${dockPosition}`}
        role="toolbar"
        aria-label={t.layers.defaultName}
      >
        <div className="notl-sare-ann-row">
          <div className="notl-sare-ann-group">
            <Tooltip content={t.tools.select}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'select' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => selectTool('select')}
                aria-pressed={toolState.tool === 'select'}
                aria-label={t.tools.select}
              >
                <MousePointer2 size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.tools.highlighter}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'highlighter' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => selectTool('highlighter')}
                aria-pressed={toolState.tool === 'highlighter'}
                aria-label={t.tools.highlighter}
              >
                <Highlighter size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.tools.pen}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'pen' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => selectTool('pen')}
                aria-pressed={toolState.tool === 'pen'}
                aria-label={t.tools.pen}
              >
                <Pen size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.tools.eraser}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'eraser' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => selectTool('eraser')}
                aria-pressed={toolState.tool === 'eraser'}
                aria-label={t.tools.eraser}
              >
                <Eraser size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.tools.shape}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'shape' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => selectTool('shape')}
                aria-pressed={toolState.tool === 'shape'}
                aria-label={t.tools.shape}
              >
                <Shapes size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.tools.stamp}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'stamp' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => {
                  if (toolState.tool === 'stamp') {
                    onOpenStampPalette();
                  } else {
                    selectTool('stamp');
                    onOpenStampPalette();
                  }
                }}
                aria-pressed={toolState.tool === 'stamp'}
                aria-label={t.tools.stamp}
              >
                <Stamp size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.tools.text}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${toolState.tool === 'text' ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => selectTool('text')}
                aria-pressed={toolState.tool === 'text'}
                aria-label={t.tools.text}
              >
                <Type size={20} />
              </button>
            </Tooltip>
          </div>

          <div className="notl-sare-ann-divider" />

          <div className="notl-sare-ann-group">
            <Tooltip content={t.actions.undo}>
              <button
                type="button"
                className="notl-sare-tool-btn"
                disabled={!canUndo}
                onClick={onUndo}
                aria-label={t.actions.undo}
              >
                <Undo2 size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.actions.redo}>
              <button
                type="button"
                className="notl-sare-tool-btn"
                disabled={!canRedo}
                onClick={onRedo}
                aria-label={t.actions.redo}
              >
                <Redo2 size={20} />
              </button>
            </Tooltip>
            <Tooltip content={t.actions.layers}>
              <button
                ref={layersButtonRef}
                type="button"
                className={`notl-sare-tool-btn ${layersOpen ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={() => setLayersOpen((prev) => !prev)}
                aria-expanded={layersOpen}
                aria-label={t.actions.layers}
              >
                <Layers size={20} />
              </button>
            </Tooltip>
            <Tooltip content={showAllAnnotations ? t.actions.hideAll : t.actions.showAll}>
              <button
                type="button"
                className={`notl-sare-tool-btn ${!showAllAnnotations ? 'notl-sare-tool-btn--active' : ''}`}
                onClick={onToggleShowAllAnnotations}
                aria-pressed={showAllAnnotations}
                aria-label={
                  showAllAnnotations ? t.actions.hideAll : t.actions.showAll
                }
              >
                {showAllAnnotations ? <Eye size={20} /> : <EyeOff size={20} />}
              </button>
            </Tooltip>
            {onExportPdf && (
              <Tooltip content={isExportingPdf ? t.actions.exportingPdf : t.actions.exportPdf}>
                <button
                  type="button"
                  className="notl-sare-tool-btn"
                  disabled={isExportingPdf}
                  onClick={onExportPdf}
                  aria-label={
                    isExportingPdf ? t.actions.exportingPdf : t.actions.exportPdf
                  }
                >
                  <Download size={20} />
                </button>
              </Tooltip>
            )}
            <Tooltip content={dockPosition === 'top' ? t.actions.dockBottom : t.actions.dockTop}>
              <button
                type="button"
                className="notl-sare-tool-btn"
                onClick={() =>
                  setDockPosition(dockPosition === 'top' ? 'bottom' : 'top')
                }
                aria-label={
                  dockPosition === 'top' ? t.actions.dockBottom : t.actions.dockTop
                }
              >
                {dockPosition === 'top' ? (
                  <ArrowDownToLine size={18} />
                ) : (
                  <ArrowUpToLine size={18} />
                )}
              </button>
            </Tooltip>
            <Tooltip content={t.actions.collapseToolbar}>
              <button
                type="button"
                className="notl-sare-tool-btn"
                onClick={() => {
                  setLayersOpen(false);
                  setCollapsed(true);
                }}
                aria-label={t.actions.collapseToolbar}
              >
                {dockPosition === 'top' ? (
                  <ChevronUp size={18} />
                ) : (
                  <ChevronDown size={18} />
                )}
              </button>
            </Tooltip>
          </div>

          <button
            type="button"
            className="notl-sare-tool-btn notl-sare-tool-btn--accent"
            onClick={() => {
              setLayersOpen(false);
              onDone();
            }}
          >
            <Check size={18} />
            <span>{t.actions.done}</span>
          </button>
        </div>

        {renderSubRow()}
      </div>

      {layersOpen && (
        <div
          ref={layersPopoverRef}
          className={`notl-sare-layers-popover notl-sare-layers-popover--${dockPosition}`}
          role="dialog"
          aria-label={t.layers.title}
          style={
            layersPos
              ? {
                  left: `${layersPos.left}px`,
                  top: layersPos.top !== undefined ? `${layersPos.top}px` : 'auto',
                  bottom: layersPos.bottom !== undefined ? `${layersPos.bottom}px` : 'auto',
                  transform: 'none',
                  maxWidth: `${layersPos.maxWidth}px`,
                  maxHeight: `${layersPos.maxHeight}px`,
                }
              : undefined
          }
        >
          <div className="notl-sare-layers-header">
            <h3 className="notl-sare-layers-title">{t.layers.title}</h3>
            <Tooltip content={t.actions.close}>
              <button
                type="button"
                className="notl-sare-tool-btn"
                onClick={() => setLayersOpen(false)}
                aria-label={t.actions.close}
              >
                <X size={18} />
              </button>
            </Tooltip>
          </div>

          {layers.map((layer) => {
            const isActive = layer.id === activeLayerId;
            const isEditing = editingLayerId === layer.id;
            return (
              <div
                key={layer.id}
                className={`notl-sare-layer-row ${isActive ? 'notl-sare-layer-row--active' : ''}`}
              >
                {isEditing ? (
                  <input
                    type="text"
                    value={editingLayerName}
                    onChange={(e) => setEditingLayerName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const trimmed = editingLayerName.trim();
                        if (trimmed && onRenameLayer) {
                          onRenameLayer(layer.id, trimmed);
                        }
                        setEditingLayerId(null);
                      } else if (e.key === 'Escape') {
                        setEditingLayerId(null);
                      }
                    }}
                    onBlur={() => {
                      const trimmed = editingLayerName.trim();
                      if (trimmed && onRenameLayer) {
                        onRenameLayer(layer.id, trimmed);
                      }
                      setEditingLayerId(null);
                    }}
                    autoFocus
                    aria-label={t.layers.renameLayer}
                    style={{ flex: 1, minWidth: 0 }}
                  />
                ) : (
                  <button
                    type="button"
                    className="notl-sare-layer-select-btn"
                    onClick={() => onSelectLayer(layer.id)}
                  >
                    <span>{layer.name}</span>
                    {isActive && (
                      <span className="notl-sare-layer-active-tag">
                        {t.layers.activeBadge}
                      </span>
                    )}
                  </button>
                )}

                <Tooltip content={layer.visible ? t.layers.hideLayer : t.layers.showLayer}>
                  <button
                    type="button"
                    className="notl-sare-tool-btn"
                    onClick={() => onToggleLayerVisibility(layer.id)}
                    aria-label={
                      layer.visible ? t.layers.hideLayer : t.layers.showLayer
                    }
                  >
                    {layer.visible ? <Eye size={18} /> : <EyeOff size={18} />}
                  </button>
                </Tooltip>

                {onRenameLayer && !isEditing && (
                  <Tooltip content={t.layers.renameLayer}>
                    <button
                      type="button"
                      className="notl-sare-tool-btn"
                      onClick={() => {
                        setEditingLayerId(layer.id);
                        setEditingLayerName(layer.name);
                      }}
                      aria-label={t.layers.renameLayer}
                    >
                      <Pencil size={16} />
                    </button>
                  </Tooltip>
                )}

                {onDeleteLayer && layers.length > 1 && layer.id !== 'default' && (
                  <Tooltip content={t.layers.deleteLayer}>
                    <button
                      type="button"
                      className="notl-sare-tool-btn"
                      onClick={() => onDeleteLayer(layer.id)}
                      aria-label={t.layers.deleteLayer}
                    >
                      <Trash2 size={16} />
                    </button>
                  </Tooltip>
                )}
              </div>
            );
          })}

          <button
            type="button"
            className="notl-sare-btn-primary"
            onClick={() => onAddLayer()}
          >
            <Plus size={18} />
            <span>{t.layers.addLayer.replace(/^\+\s*/, '')}</span>
          </button>
        </div>
      )}
    </>
  );
};
