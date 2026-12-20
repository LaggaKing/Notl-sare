import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Filter,
  RotateCcw,
} from 'lucide-react';
import type { SortDirection } from '../../types';
import { useI18n } from '../../i18n';
import {
  computeViewportPopoverPosition,
  Tooltip,
  type ComputedPopoverPosition,
} from '../common';

export interface SortOption<TField extends string> {
  field: TField;
  label: string;
  defaultDir?: SortDirection;
}

export interface FilterToggleItem {
  kind: 'toggle';
  id: string;
  label: string;
  checked: boolean;
  onToggle: () => void;
}

export interface FilterRadioItem {
  kind: 'radio';
  id: string;
  label: string;
  selected: boolean;
  onSelect: () => void;
}

export type FilterMenuItem = FilterToggleItem | FilterRadioItem;

export interface FilterSection {
  id: string;
  title: string;
  items: FilterMenuItem[];
}

export interface SortFilterControlsProps<TField extends string> {
  sortField: TField;
  sortDir: SortDirection;
  sortOptions: SortOption<TField>[];
  onSortChange: (next: { field: TField; dir: SortDirection }) => void;
  filterSections: FilterSection[];
  activeFilterCount: number;
  onClearFilters: () => void;
  compact?: boolean;
  className?: string;
}

/**
 * Compares two nullable numbers so null/undefined/NaN values ALWAYS sort last,
 * regardless of ascending or descending direction.
 */
export function compareNullableNumber(
  a: number | null | undefined,
  b: number | null | undefined,
  dir: SortDirection,
): number {
  const aValid = typeof a === 'number' && Number.isFinite(a) ? a : null;
  const bValid = typeof b === 'number' && Number.isFinite(b) ? b : null;
  if (aValid === null && bValid === null) return 0;
  if (aValid === null) return 1;
  if (bValid === null) return -1;
  return dir === 'asc' ? aValid - bValid : bValid - aValid;
}

export function parseNullableTimestamp(
  iso: string | null | undefined,
): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : null;
}

export function SortFilterControls<TField extends string>({
  sortField,
  sortDir,
  sortOptions,
  onSortChange,
  filterSections,
  activeFilterCount,
  onClearFilters,
  compact = false,
  className,
}: SortFilterControlsProps<TField>) {
  const { t } = useI18n();
  const [openMenu, setOpenMenu] = useState<'sort' | 'filter' | null>(null);
  const [menuPos, setMenuPos] = useState<ComputedPopoverPosition | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sortTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const sortMenuId = useId();
  const filterMenuId = useId();

  const updateMenuPosition = useCallback(() => {
    if (!openMenu) return;
    const triggerEl =
      openMenu === 'sort' ? sortTriggerRef.current : filterTriggerRef.current;
    const menuEl = menuRef.current;
    if (!triggerEl || !menuEl) return;

    const vw =
      window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh =
      window.innerHeight || document.documentElement.clientHeight || 768;
    const triggerRect = triggerEl.getBoundingClientRect();

    if (
      triggerRect.height > 0 &&
      (triggerRect.bottom < 0 || triggerRect.top > vh)
    ) {
      setOpenMenu(null);
      return;
    }

    const menuRect = menuEl.getBoundingClientRect();
    const pos = computeViewportPopoverPosition(
      triggerRect,
      { width: menuRect.width, height: menuRect.height },
      { width: vw, height: vh },
      {
        margin: 12,
        gap: 6,
        preferredAlign: 'start',
        preferredVertical: 'bottom',
        maxHeightCap: 360,
      },
    );
    setMenuPos(pos);
  }, [openMenu]);

  useLayoutEffect(() => {
    if (!openMenu) {
      setMenuPos(null);
      return;
    }
    updateMenuPosition();
  }, [openMenu, filterSections, sortOptions, updateMenuPosition]);

  useEffect(() => {
    if (!openMenu) return;

    const handlePointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !containerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpenMenu(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        // Only stop propagation while a dropdown is open so modal Escape handlers still work.
        event.stopPropagation();
        setOpenMenu(null);
      }
    };

    const handleResize = () => {
      updateMenuPosition();
    };

    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      updateMenuPosition();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [openMenu, updateMenuPosition]);

  const renderMenuPortal = (menuNode: ReactNode) =>
    typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode;

  const menuStyle = menuPos
    ? {
        top: `${menuPos.top}px`,
        left: `${menuPos.left}px`,
        maxWidth: `${menuPos.maxWidth}px`,
        maxHeight: `${menuPos.maxHeight}px`,
      }
    : undefined;

  const currentSortOption = sortOptions.find((opt) => opt.field === sortField);
  const visibleSections = filterSections.filter((s) => s.items.length > 0);
  const directionLabel =
    sortDir === 'asc'
      ? t.library.sortFilter.sortAsc
      : t.library.sortFilter.sortDesc;

  const rootClassName = [
    'sort-filter-controls',
    compact ? 'sort-filter-controls--compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={containerRef} className={rootClassName}>
      <div className="sort-filter-dropdown-wrap">
        <div className="sort-filter-split-group">
          <button
            ref={sortTriggerRef}
            type="button"
            className={`lib-btn sort-filter-btn ${openMenu === 'sort' ? 'is-open' : ''}`}
            aria-expanded={openMenu === 'sort'}
            aria-haspopup="menu"
            aria-controls={sortMenuId}
            onClick={() =>
              setOpenMenu((prev) => (prev === 'sort' ? null : 'sort'))
            }
          >
            <ArrowUpDown size={16} aria-hidden="true" />
            <span>{t.library.sortFilter.sortLabel}</span>
            {currentSortOption && (
              <span className="sort-filter-current">
                {currentSortOption.label}
              </span>
            )}
          </button>

          <Tooltip content={directionLabel}>
            <button
              type="button"
              className="lib-btn lib-btn-icon sort-filter-dir-btn"
              aria-label={directionLabel}
              onClick={() =>
                onSortChange({
                  field: sortField,
                  dir: sortDir === 'asc' ? 'desc' : 'asc',
                })
              }
            >
              {sortDir === 'asc' ? (
                <ArrowUp size={16} aria-hidden="true" />
              ) : (
                <ArrowDown size={16} aria-hidden="true" />
              )}
            </button>
          </Tooltip>
        </div>

        {openMenu === 'sort' &&
          renderMenuPortal(
            <div
              ref={menuRef}
              id={sortMenuId}
              className="sort-filter-menu"
              role="menu"
              aria-label={t.library.sortFilter.sortLabel}
              style={menuStyle}
            >
              <div className="sort-filter-menu-section">
                <div className="sort-filter-dir-row">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortDir === 'asc'}
                    className={`sort-filter-dir-pill ${sortDir === 'asc' ? 'is-selected' : ''}`}
                    onClick={() => onSortChange({ field: sortField, dir: 'asc' })}
                  >
                    <ArrowUp size={14} aria-hidden="true" />
                    <span>{t.library.sortFilter.sortAsc}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortDir === 'desc'}
                    className={`sort-filter-dir-pill ${sortDir === 'desc' ? 'is-selected' : ''}`}
                    onClick={() => onSortChange({ field: sortField, dir: 'desc' })}
                  >
                    <ArrowDown size={14} aria-hidden="true" />
                    <span>{t.library.sortFilter.sortDesc}</span>
                  </button>
                </div>
              </div>

              <div className="sort-filter-menu-scroll scroll-area">
                {sortOptions.map((option) => {
                  const isSelected = option.field === sortField;
                  return (
                    <button
                      key={option.field}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      className={`sort-filter-menu-item ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => {
                        if (isSelected) {
                          onSortChange({
                            field: option.field,
                            dir: sortDir === 'asc' ? 'desc' : 'asc',
                          });
                        } else {
                          onSortChange({
                            field: option.field,
                            dir: option.defaultDir ?? 'asc',
                          });
                        }
                        setOpenMenu(null);
                      }}
                    >
                      <span className="sort-filter-item-check" aria-hidden="true">
                        {isSelected && <Check size={15} />}
                      </span>
                      <span className="sort-filter-item-label">{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>,
          )}
      </div>

      <div className="sort-filter-dropdown-wrap">
        <button
          ref={filterTriggerRef}
          type="button"
          className={`lib-btn sort-filter-btn ${openMenu === 'filter' ? 'is-open' : ''} ${activeFilterCount > 0 ? 'has-active' : ''}`}
          aria-expanded={openMenu === 'filter'}
          aria-haspopup="menu"
          aria-controls={filterMenuId}
          onClick={() =>
            setOpenMenu((prev) => (prev === 'filter' ? null : 'filter'))
          }
        >
          <Filter size={16} aria-hidden="true" />
          <span>{t.library.sortFilter.filterLabel}</span>
          {activeFilterCount > 0 && (
            <span className="sort-filter-badge">{activeFilterCount}</span>
          )}
        </button>

        {openMenu === 'filter' &&
          renderMenuPortal(
            <div
              ref={menuRef}
              id={filterMenuId}
              className="sort-filter-menu sort-filter-menu--filter"
              role="menu"
              aria-label={t.library.sortFilter.filterLabel}
              style={menuStyle}
            >
              <div className="sort-filter-menu-scroll scroll-area">
                {visibleSections.map((section) => (
                  <div
                    key={section.id}
                    className="sort-filter-menu-section"
                    role="group"
                    aria-label={section.title}
                  >
                    <div className="sort-filter-section-title">{section.title}</div>
                    {section.items.map((item) => {
                      const isChecked =
                        item.kind === 'toggle' ? item.checked : item.selected;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role={
                            item.kind === 'toggle'
                              ? 'menuitemcheckbox'
                              : 'menuitemradio'
                          }
                          aria-checked={isChecked}
                          className={`sort-filter-menu-item ${isChecked ? 'is-selected' : ''}`}
                          onClick={() => {
                            if (item.kind === 'toggle') {
                              item.onToggle();
                            } else {
                              item.onSelect();
                            }
                          }}
                        >
                          <span
                            className={`sort-filter-item-indicator ${item.kind === 'radio' ? 'is-radio' : ''} ${isChecked ? 'is-checked' : ''}`}
                            aria-hidden="true"
                          >
                            {isChecked && <Check size={13} />}
                          </span>
                          <span className="sort-filter-item-label">
                            {item.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>,
          )}
      </div>

      {activeFilterCount > 0 && (
        <button
          type="button"
          className="lib-btn sort-filter-clear-btn"
          onClick={() => {
            onClearFilters();
            setOpenMenu(null);
          }}
        >
          <RotateCcw size={15} aria-hidden="true" />
          <span>{t.library.sortFilter.clearFilters}</span>
        </button>
      )}
    </div>
  );
}
