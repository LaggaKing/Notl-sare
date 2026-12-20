import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '../../types';
import { I18nProvider } from '../../i18n';
import * as tauriApi from '../../services/tauriApi';
import { SettingsModal } from './index';

describe('SettingsModal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('switches language, steps A4 pitch, toggles paper tint/wake lock, and handles backup/restore', async () => {
    const onUpdateSettings = vi.fn();
    const onClose = vi.fn();
    const onBackupRestored = vi.fn();

    vi.spyOn(tauriApi, 'exportBackupJson').mockResolvedValue('{"version":1}');
    vi.spyOn(tauriApi, 'saveTextFileWithDialog').mockResolvedValue(true);
    vi.spyOn(tauriApi, 'openTextFileWithDialog').mockResolvedValue('{"version":1}');
    vi.spyOn(tauriApi, 'importBackupJson').mockResolvedValue({
      scoresUpdated: 2,
      annotationsRestored: 4,
    });

    render(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={DEFAULT_APP_SETTINGS}
          onUpdateSettings={onUpdateSettings}
          onClose={onClose}
          onBackupRestored={onBackupRestored}
        />
      </I18nProvider>,
    );

    expect(screen.getByText('Inställningar')).toBeTruthy();

    // Language switch
    fireEvent.click(screen.getByText('Engelska'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ language: 'en' });

    // Reference pitch +1 Hz
    fireEvent.click(screen.getByLabelText('Höj referenston'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ referencePitchHz: 441 });

    // Night paper tint
    fireEvent.click(screen.getByText('Nattläge'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ paperTint: 'night' });

    // Wake lock toggle
    fireEvent.click(screen.getByText('Skärmlås (håll vaken)'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ wakeLockEnabled: false });

    // Backup export & restore
    await act(async () => {
      fireEvent.click(screen.getByText('Säkerhetskopiera anteckningar'));
    });
    expect(screen.getByText('Säkerhetskopia sparad.')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByText('Återställ anteckningar'));
    });
    expect(onBackupRestored).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('Återställde 2 stycken och 4 anteckningssidor.'),
    ).toBeTruthy();

    // Close modal via close button, backdrop, and Escape
    fireEvent.click(screen.getByLabelText('Stäng'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('shows localized error message when backup import fails validation', async () => {
    vi.spyOn(tauriApi, 'openTextFileWithDialog').mockResolvedValue('{"invalid":true}');
    vi.spyOn(tauriApi, 'importBackupJson').mockRejectedValue(new Error('Invalid backup'));

    render(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={DEFAULT_APP_SETTINGS}
          onUpdateSettings={vi.fn()}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    await act(async () => {
      fireEvent.click(screen.getByText('Återställ anteckningar'));
    });
    expect(screen.getByText('Kunde inte slutföra säkerhetskopieringen.')).toBeTruthy();
  });

  it('renders reading mode segmented control and 2-finger gestures toggle in Swedish and English', () => {
    const onUpdateSettings = vi.fn();

    const { rerender } = render(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={DEFAULT_APP_SETTINGS}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    const pageBtn = screen.getByRole('button', { name: 'Sida för sida' });
    const verticalBtn = screen.getByRole('button', { name: 'Vertikal skroll' });
    const horizontalBtn = screen.getByRole('button', { name: 'Horisontell skroll' });
    expect(pageBtn.getAttribute('aria-pressed')).toBe('true');
    expect(verticalBtn.getAttribute('aria-pressed')).toBe('false');
    expect(horizontalBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(verticalBtn);
    expect(onUpdateSettings).toHaveBeenCalledWith({ readingMode: 'vertical' });

    fireEvent.click(horizontalBtn);
    expect(onUpdateSettings).toHaveBeenCalledWith({ readingMode: 'horizontal' });

    const gestureSwitch = screen.getByRole('switch', { name: /2-fingersgester/ });
    expect(gestureSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(gestureSwitch);
    expect(onUpdateSettings).toHaveBeenCalledWith({ twoFingerGesturesEnabled: false });

    // English localization
    rerender(
      <I18nProvider language="en">
        <SettingsModal
          open={true}
          settings={{
            ...DEFAULT_APP_SETTINGS,
            language: 'en',
            readingMode: 'horizontal',
            twoFingerGesturesEnabled: false,
          }}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText('Reading mode')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Page by page' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(
      screen.getByRole('button', { name: 'Vertical scroll' }).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(
      screen.getByRole('button', { name: 'Horizontal scroll' }).getAttribute('aria-pressed'),
    ).toBe('true');

    const enGestureSwitch = screen.getByRole('switch', { name: /2-finger gestures/ });
    expect(enGestureSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(enGestureSwitch);
    expect(onUpdateSettings).toHaveBeenCalledWith({ twoFingerGesturesEnabled: true });

    // Unnormalized undefined checked prop still emits explicit aria-checked="false"
    rerender(
      <I18nProvider language="en">
        <SettingsModal
          open={true}
          settings={{
            ...DEFAULT_APP_SETTINGS,
            language: 'en',
            twoFingerGesturesEnabled: undefined as unknown as boolean,
          }}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole('switch', { name: /2-finger gestures/ }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('shows hover descriptions on settings and icon-only buttons without native title attributes', () => {
    render(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={DEFAULT_APP_SETTINGS}
          onUpdateSettings={vi.fn()}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    // Hints remain visible on wake lock and 2-finger gestures
    expect(
      screen.getByText('Hindrar skärmen från att slockna när du läser noter.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Dubbeltryck med två fingrar för Penna, trippeltryck för Stämmarkering.',
      ),
    ).toBeTruthy();

    // Hovering non-toggle setting groups & backup controls shows descriptions
    const hoverTargets: Array<[HTMLElement, string]> = [
      [
        screen.getByText('Språk').closest('.nl-tooltip-anchor') as HTMLElement,
        'Välj språk för appens menyer, knappar och etiketter.',
      ],
      [
        screen.getByText('Tonnamn').closest('.nl-tooltip-anchor') as HTMLElement,
        'Bestämmer om tonnamn visas enligt svensk (H/B) eller engelsk (B/B♭) standard.',
      ],
      [
        screen.getByText('Referenston (A4)').closest('.nl-tooltip-anchor') as HTMLElement,
        'Justerar stämtonen för A4 (438–444 Hz) i pianot och starttoner.',
      ],
      [
        screen.getByRole('slider', { name: 'Referenston (A4)' }).closest(
          '.nl-tooltip-anchor',
        ) as HTMLElement,
        'Justerar stämtonen för A4 (438–444 Hz) i pianot och starttoner.',
      ],
      [
        screen.getByText('Tema').closest('.nl-tooltip-anchor') as HTMLElement,
        'Växlar mellan mörkt scenläge och ljust gränssnitt.',
      ],
      [
        screen.getByText('Papperston').closest('.nl-tooltip-anchor') as HTMLElement,
        'Lägger på ett färgfilter på notbladen för bekvämare läsning i olika ljus.',
      ],
      [
        screen.getByText('Läsläge').closest('.nl-tooltip-anchor') as HTMLElement,
        'Styr hur sidor visas och bläddras: en sida i taget eller kontinuerlig skroll.',
      ],
      [
        screen.getByText('Säkerhetskopiera anteckningar').closest('.nl-tooltip-anchor') as HTMLElement,
        'Sparar en JSON-fil med alla anteckningar, bokmärken, spellistor och inställningar.',
      ],
      [
        screen.getByText('Återställ anteckningar').closest('.nl-tooltip-anchor') as HTMLElement,
        'Läser in anteckningar och metadata från en tidigare sparad säkerhetskopia.',
      ],
      [
        screen.getByRole('switch', { name: /Automatisk beskärning som standard/ }).closest(
          '.nl-tooltip-anchor',
        ) as HTMLElement,
        'Beskär automatiskt vita marginaler på nya noter för större notbild.',
      ],
    ];

    for (const [anchor, expectedText] of hoverTargets) {
      expect(anchor).toBeTruthy();
      fireEvent.mouseEnter(anchor);
      expect(screen.getByRole('tooltip').textContent).toContain(expectedText);
      fireEvent.mouseLeave(anchor);
      expect(screen.queryByRole('tooltip')).toBeNull();
    }

    // Icon-only buttons use Tooltip instead of native title attribute
    const iconButtons: Array<[string, string]> = [
      ['Stäng', 'Stäng'],
      ['Sänk referenston', 'Sänk referenston'],
      ['Höj referenston', 'Höj referenston'],
    ];

    for (const [ariaLabel, expectedTooltip] of iconButtons) {
      const btn = screen.getByRole('button', { name: ariaLabel });
      expect(btn.hasAttribute('title')).toBe(false);
      const anchor = btn.closest('.nl-tooltip-anchor') as HTMLElement;
      expect(anchor).toBeTruthy();
      fireEvent.mouseEnter(anchor);
      expect(screen.getByRole('tooltip').textContent).toBe(expectedTooltip);
      fireEvent.mouseLeave(anchor);
      expect(screen.queryByRole('tooltip')).toBeNull();
    }
  });

  it('disables scroll-incompatible settings in vertical and horizontal modes, explains why in tooltip, and preserves saved booleans when returning to page mode', () => {
    const onUpdateSettings = vi.fn();

    const savedPageSettings = {
      ...DEFAULT_APP_SETTINGS,
      swipeEnabled: true,
      tapZonesEnabled: false,
      halfPageModeDefault: true,
    };

    const { rerender } = render(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={{ ...savedPageSettings, readingMode: 'vertical' }}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    const incompatibleRows = [
      {
        name: /Svep för att bläddra/,
        expectedChecked: 'true',
        description: 'Bläddra mellan sidor genom att svepa vänster eller höger på notbladet.',
      },
      {
        name: /Tryckzoner/,
        expectedChecked: 'false',
        description:
          'Tryck på vänster eller höger kant för att bläddra, och i mitten för att visa verktyg.',
      },
      {
        name: /Halvsidesskift som standard/,
        expectedChecked: 'true',
        description: 'Aktiverar halvsidesskift som standard när ett nytt stycke öppnas.',
      },
    ];

    for (const item of incompatibleRows) {
      const row = screen.getByRole('switch', { name: item.name }) as HTMLButtonElement;
      expect(row.disabled).toBe(true);
      expect(row.classList.contains('is-disabled')).toBe(true);
      expect(row.getAttribute('aria-checked')).toBe(item.expectedChecked);

      fireEvent.click(row);
      expect(onUpdateSettings).not.toHaveBeenCalled();

      const anchor = row.closest('.nl-tooltip-anchor') as HTMLElement;
      expect(anchor.classList.contains('nl-tooltip-anchor--disabled')).toBe(true);
      fireEvent.mouseEnter(anchor);
      const tooltips = screen.getAllByRole('tooltip');
      expect(tooltips).toHaveLength(1);
      expect(tooltips[0].textContent).toContain(item.description);
      expect(tooltips[0].textContent).toContain(
        'Inaktiverad eftersom Läsläge är inställt på "Vertikal skroll". Byt till "Sida för sida" för att använda den här inställningen.',
      );
      fireEvent.mouseLeave(anchor);
    }

    // Horizontal scroll mode
    rerender(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={{ ...savedPageSettings, readingMode: 'horizontal' }}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    for (const item of incompatibleRows) {
      const row = screen.getByRole('switch', { name: item.name }) as HTMLButtonElement;
      expect(row.disabled).toBe(true);
      expect(row.classList.contains('is-disabled')).toBe(true);

      const anchor = row.closest('.nl-tooltip-anchor') as HTMLElement;
      fireEvent.mouseEnter(anchor);
      const tooltips = screen.getAllByRole('tooltip');
      expect(tooltips).toHaveLength(1);
      expect(tooltips[0].textContent).toContain(item.description);
      expect(tooltips[0].textContent).toContain(
        'Inaktiverad eftersom Läsläge är inställt på "Horisontell skroll". Byt till "Sida för sida" för att använda den här inställningen.',
      );
      fireEvent.mouseLeave(anchor);
    }

    // Switching back to Page by page only patches readingMode and re-enables with preserved booleans
    fireEvent.click(screen.getByRole('button', { name: 'Sida för sida' }));
    expect(onUpdateSettings).toHaveBeenCalledTimes(1);
    expect(onUpdateSettings).toHaveBeenCalledWith({ readingMode: 'page' });

    rerender(
      <I18nProvider language="sv">
        <SettingsModal
          open={true}
          settings={{ ...savedPageSettings, readingMode: 'page' }}
          onUpdateSettings={onUpdateSettings}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    for (const item of incompatibleRows) {
      const row = screen.getByRole('switch', { name: item.name }) as HTMLButtonElement;
      expect(row.disabled).toBe(false);
      expect(row.classList.contains('is-disabled')).toBe(false);
      expect(row.getAttribute('aria-checked')).toBe(item.expectedChecked);

      const anchor = row.closest('.nl-tooltip-anchor') as HTMLElement;
      fireEvent.mouseEnter(anchor);
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip.textContent).toContain(item.description);
      expect(tooltip.textContent).not.toContain('Inaktiverad eftersom');
      fireEvent.mouseLeave(anchor);
    }
  });
});
