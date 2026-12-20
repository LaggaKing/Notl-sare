import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Tooltip } from './index';

describe('Tooltip', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows on hover and hides on mouse leave', () => {
    render(
      <Tooltip content="Half-page turn">
        <button type="button">Toggle</button>
      </Tooltip>,
    );

    const button = screen.getByRole('button', { name: 'Toggle' });
    const anchor = button.closest('.nl-tooltip-anchor');
    expect(anchor).toBeTruthy();
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(anchor!);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toContain('Half-page turn');
    expect(tooltip.parentElement).toBe(document.body);

    fireEvent.mouseLeave(anchor!);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows on focus and hides on blur', () => {
    render(
      <Tooltip content="Open settings">
        <button type="button">Settings</button>
      </Tooltip>,
    );

    const button = screen.getByRole('button', { name: 'Settings' });
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip').textContent).toContain('Open settings');

    fireEvent.blur(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('renders disabledReason inside the same tooltip box', () => {
    render(
      <Tooltip
        content="Half-page turn"
        disabledReason='Disabled because Reading mode is set to "Vertical scroll".'
      >
        <button type="button" disabled>
          Half-page
        </button>
      </Tooltip>,
    );

    const button = screen.getByRole('button', { name: 'Half-page' });
    const anchor = button.closest('.nl-tooltip-anchor');
    expect(anchor?.getAttribute('data-tooltip')).toBe('Half-page turn');
    expect(anchor?.getAttribute('data-tooltip-disabled-reason')).toBe(
      'Disabled because Reading mode is set to "Vertical scroll".',
    );

    fireEvent.mouseEnter(anchor!);
    const tooltips = screen.getAllByRole('tooltip');
    expect(tooltips).toHaveLength(1);
    expect(tooltips[0].textContent).toContain('Half-page turn');
    expect(tooltips[0].textContent).toContain(
      'Disabled because Reading mode is set to "Vertical scroll".',
    );
  });

  it('shows tooltip when hovering a disabled button child', () => {
    render(
      <Tooltip
        content="Tap zones"
        disabledReason="Only available in Page by page mode"
      >
        <button type="button" disabled>
          Tap zones
        </button>
      </Tooltip>,
    );

    const button = screen.getByRole('button', { name: 'Tap zones' });
    const anchor = button.closest('.nl-tooltip-anchor');
    expect(anchor?.classList.contains('nl-tooltip-anchor--disabled')).toBe(true);

    // Hovering the anchor (how browsers route pointer events when button:disabled has pointer-events: none)
    fireEvent.mouseEnter(anchor!);
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Only available in Page by page mode',
    );

    fireEvent.mouseLeave(anchor!);
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Direct mouseEnter on child element also works in jsdom
    fireEvent.mouseEnter(button);
    expect(screen.getByRole('tooltip').textContent).toContain('Tap zones');
  });

  it('dismisses on Escape key and on scroll/resize', () => {
    render(
      <Tooltip content="Metronome">
        <button type="button">Metronome</button>
      </Tooltip>,
    );

    const anchor = screen
      .getByRole('button', { name: 'Metronome' })
      .closest('.nl-tooltip-anchor')!;

    fireEvent.mouseEnter(anchor);
    expect(screen.getByRole('tooltip')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(anchor);
    expect(screen.getByRole('tooltip')).toBeTruthy();

    fireEvent.scroll(window);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('suppresses focus-open immediately after a touch pointerdown', () => {
    render(
      <Tooltip content="Touch target">
        <button type="button">Action</button>
      </Tooltip>,
    );

    const button = screen.getByRole('button', { name: 'Action' });
    const anchor = button.closest('.nl-tooltip-anchor')!;

    // Simulate a touch pointerdown (jsdom lacks PointerEvent constructor, so set pointerType on Event)
    const touchPointerDown = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(touchPointerDown, 'pointerType', { value: 'touch' });
    fireEvent(anchor, touchPointerDown);
    fireEvent.focus(button);
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Also verify touchStart suppression
    fireEvent.touchStart(anchor);
    fireEvent.focus(button);
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Subsequent keyboard focus should open normally
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip').textContent).toContain('Touch target');
  });

  it('passes children through without wrapper when content is empty or whitespace', () => {
    const { container } = render(
      <Tooltip content="   ">
        <button type="button">Plain</button>
      </Tooltip>,
    );

    expect(container.querySelector('.nl-tooltip-anchor')).toBeNull();
    expect(screen.getByRole('button', { name: 'Plain' })).toBeTruthy();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('applies fullWidth class when fullWidth is true', () => {
    const { container } = render(
      <Tooltip content="Full row" fullWidth>
        <div>Row</div>
      </Tooltip>,
    );

    const anchor = container.querySelector('.nl-tooltip-anchor');
    expect(anchor?.classList.contains('nl-tooltip-anchor--full')).toBe(true);
  });
});
