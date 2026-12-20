import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetronomeEngine, PianoEngine } from '../../audio';
import { buildKeyboardKeys, MetronomeOverlay, PianoOverlay } from './index';

describe('MetronomeOverlay & PianoOverlay UI', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders MetronomeOverlay in Swedish with visual-only default and saves BPM', async () => {
    const onSaveTempo = vi.fn();
    const engine = new MetronomeEngine();

    render(
      <MetronomeOverlay
        language="sv"
        initialBpm={96}
        initialTimeSignature="6/8"
        onSaveTempo={onSaveTempo}
        engine={engine}
      />,
    );

    expect(screen.getByText('Visuell puls')).toBeTruthy();
    expect(screen.getByText('96')).toBeTruthy();
    expect(screen.getByLabelText('Slag 1 av 6')).toBeTruthy();
    expect(screen.getByLabelText('Slag 6 av 6')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByText('Spara tempo'));
    });

    expect(onSaveTempo).toHaveBeenCalledWith(96, '6/8');
    engine.dispose();
  });

  it('renders MetronomeOverlay in English and toggles sound click', () => {
    const engine = new MetronomeEngine();

    render(<MetronomeOverlay language="en" engine={engine} />);

    expect(screen.getByText('Visual pulse')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Toggle sound'));
    expect(screen.getByText('Sound on')).toBeTruthy();
    expect(screen.getByLabelText('Volume')).toBeTruthy();

    engine.dispose();
  });

  it('renders Bass-default PianoOverlay with Swedish H/B and saves played multi-touch chord', async () => {
    const layout = buildKeyboardKeys(36, 12);
    expect(layout.whiteKeys).toHaveLength(12);
    expect(layout.firstMidi).toBe(36);
    expect(layout.lastMidi).toBe(55);

    const onSavePitch = vi.fn();
    const engine = new PianoEngine();

    render(
      <PianoOverlay
        language="sv"
        noteNaming="auto"
        referencePitchHz={440}
        onSavePitch={onSavePitch}
        engine={engine}
      />,
    );

    expect(screen.getByText('C2 – G3')).toBeTruthy();
    expect(screen.getByLabelText('H2')).toBeTruthy();
    expect(screen.getByLabelText('B2')).toBeTruthy();

    const c2Key = screen.getByLabelText('C2');
    const e2Key = screen.getByLabelText('E2');
    fireEvent.pointerDown(c2Key, { pointerId: 1 });
    fireEvent.pointerDown(e2Key, { pointerId: 2 });
    fireEvent.pointerUp(c2Key, { pointerId: 1 });
    fireEvent.pointerUp(e2Key, { pointerId: 2 });

    await act(async () => {
      fireEvent.click(screen.getByText('Spara startton'));
    });

    expect(onSavePitch).toHaveBeenCalledWith({
      midiNotes: [36, 40],
      label: 'C2 · E2',
    });

    engine.dispose();
  });

  it('supports English note naming (Bb/B) and octave shifts in PianoOverlay', () => {
    const engine = new PianoEngine();

    render(
      <PianoOverlay
        language="en"
        noteNaming="en"
        referencePitchHz={442}
        engine={engine}
      />,
    );

    expect(screen.getByLabelText('B♭2')).toBeTruthy();
    expect(screen.getByLabelText('B2')).toBeTruthy();
    expect(screen.getByText('A4 442 Hz')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Octave up'));
    expect(screen.getByText('C3 – G4')).toBeTruthy();

    engine.dispose();
  });

  it('formats saved pitch label dynamically from midiNotes on language switch and supports Enter/Space on keys and tap tempo', () => {
    const pianoEngine = new PianoEngine();
    const { rerender } = render(
      <PianoOverlay
        language="sv"
        noteNaming="auto"
        savedPitch={{ midiNotes: [47, 50], label: 'H2 · D3' }}
        engine={pianoEngine}
      />,
    );

    expect(screen.getByLabelText('Spela sparad startton').textContent).toContain('H2 · D3');

    // Switching language to English updates saved pitch button even though savedPitch.label is stale Swedish
    rerender(
      <PianoOverlay
        language="en"
        noteNaming="auto"
        savedPitch={{ midiNotes: [47, 50], label: 'H2 · D3' }}
        engine={pianoEngine}
      />,
    );
    expect(screen.getByLabelText('Play saved pitch').textContent).toContain('B2 · D3');
    expect(screen.queryByText('H2 · D3')).toBeNull();

    // Enter/Space activates piano key
    const c2Key = screen.getByLabelText('C2');
    fireEvent.keyDown(c2Key, { key: 'Enter' });
    expect(c2Key.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyUp(c2Key, { key: 'Enter' });
    expect(c2Key.getAttribute('aria-pressed')).toBe('false');

    pianoEngine.dispose();

    // Enter/Space activates Metronome Tap Tempo
    const metroEngine = new MetronomeEngine();
    render(<MetronomeOverlay language="en" engine={metroEngine} />);
    const tapBtn = screen.getByText('Tap tempo');
    fireEvent.keyDown(tapBtn, { key: ' ' });
    expect(tapBtn.className).toContain('is-tapped');
    metroEngine.dispose();
  });

  it('renders unified [role="tooltip"] without native title attributes on MetronomeOverlay and PianoOverlay', () => {
    const metroEngine = new MetronomeEngine();
    const pEngine = new PianoEngine();

    const { container } = render(
      <div>
        <MetronomeOverlay language="sv" onClose={() => {}} engine={metroEngine} />
        <PianoOverlay
          language="sv"
          noteNaming="auto"
          savedPitch={{ midiNotes: [47], label: 'H2' }}
          onClose={() => {}}
          engine={pEngine}
        />
      </div>,
    );

    expect(container.querySelectorAll('[title]')).toHaveLength(0);

    const decBpmBtn = screen.getByLabelText('Minska tempo');
    fireEvent.mouseEnter(decBpmBtn.parentElement!);
    expect(screen.getByRole('tooltip').textContent).toBe('Minska tempo');
    fireEvent.mouseLeave(decBpmBtn.parentElement!);

    const pitchPill = container.querySelector('.nl-pitch-readout-pill')!;
    fireEvent.mouseEnter(pitchPill.parentElement!);
    expect(screen.getByRole('tooltip').textContent).toBe('Vald ton');
    fireEvent.mouseLeave(pitchPill.parentElement!);

    metroEngine.dispose();
    pEngine.dispose();
  });

  it('hydrates MetronomeOverlay preferences fallback when score BPM/sig are null and persists changes without clobbering audible', () => {
    const engine = new MetronomeEngine();
    const onPrefsChange = vi.fn();

    const { rerender } = render(
      <MetronomeOverlay
        language="sv"
        initialBpm={null}
        initialTimeSignature={null}
        isOpen={true}
        engine={engine}
        preferences={{
          bpm: 132,
          timeSignature: '3/4',
          audible: true,
          volume: 0.45,
          collapsed: false,
        }}
        onPreferencesChange={onPrefsChange}
      />,
    );

    expect(screen.getByText('132')).toBeTruthy();
    expect(screen.getByText('Ljud på')).toBeTruthy();
    expect(screen.getByRole('button', { name: '3/4' }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText('Volym') as HTMLInputElement).value).toBe('0.45');
    // Hydration must not emit spurious preference updates
    expect(onPrefsChange).not.toHaveBeenCalled();

    // Switching to a score WITH savedBpm/savedTimeSignature overrides fallback cleanly
    rerender(
      <MetronomeOverlay
        language="sv"
        initialBpm={76}
        initialTimeSignature="6/8"
        isOpen={true}
        engine={engine}
        preferences={{
          bpm: 132,
          timeSignature: '3/4',
          audible: true,
          volume: 0.45,
          collapsed: false,
        }}
        onPreferencesChange={onPrefsChange}
      />,
    );
    expect(screen.getByText('76')).toBeTruthy();
    expect(screen.getByRole('button', { name: '6/8' }).getAttribute('aria-pressed')).toBe('true');
    expect(onPrefsChange).not.toHaveBeenCalled();

    // Closing overlay stops engine without clobbering audible
    rerender(
      <MetronomeOverlay
        language="sv"
        initialBpm={76}
        initialTimeSignature="6/8"
        isOpen={false}
        engine={engine}
        preferences={{
          bpm: 132,
          timeSignature: '3/4',
          audible: true,
          volume: 0.45,
          collapsed: false,
        }}
        onPreferencesChange={onPrefsChange}
      />,
    );
    expect(engine.getSnapshot().audible).toBe(true);
    expect(onPrefsChange).not.toHaveBeenCalled();

    // Reopening on a score without BPM restores fallback and audible=true
    rerender(
      <MetronomeOverlay
        language="sv"
        initialBpm={null}
        initialTimeSignature={null}
        isOpen={true}
        engine={engine}
        preferences={{
          bpm: 132,
          timeSignature: '3/4',
          audible: true,
          volume: 0.45,
          collapsed: false,
        }}
        onPreferencesChange={onPrefsChange}
      />,
    );
    expect(screen.getByText('132')).toBeTruthy();
    expect(screen.getByText('Ljud på')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Öka tempo'));
    expect(onPrefsChange).toHaveBeenCalledWith({ bpm: 133 });
    fireEvent.click(screen.getByLabelText('Minimera'));
    expect(onPrefsChange).toHaveBeenCalledWith({ collapsed: true });

    engine.dispose();
  });

  it('hydrates PianoOverlay preferences and stops notes on close/unmount without clobbering persisted hold', () => {
    const engine = new PianoEngine();
    const onPrefsChange = vi.fn();

    const { rerender, unmount } = render(
      <PianoOverlay
        language="sv"
        noteNaming="auto"
        isOpen={true}
        engine={engine}
        preferences={{
          startMidi: 48,
          volume: 0.4,
          hold: true,
          collapsed: false,
        }}
        onPreferencesChange={onPrefsChange}
      />,
    );

    expect(screen.getByText('C3 – G4')).toBeTruthy();
    expect(screen.getByText('Håll ton / Ackord').closest('button')!.getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText('Volym') as HTMLInputElement).value).toBe('0.4');
    expect(onPrefsChange).not.toHaveBeenCalled();

    // Play a held key, then close overlay -> active notes silenced, hold stays true!
    const c3Key = screen.getByLabelText('C3');
    fireEvent.pointerDown(c3Key, { pointerId: 1 });
    fireEvent.pointerUp(c3Key, { pointerId: 1 });
    expect(engine.getActiveNotes()).toEqual([48]);

    rerender(
      <PianoOverlay
        language="sv"
        noteNaming="auto"
        isOpen={false}
        engine={engine}
        preferences={{
          startMidi: 48,
          volume: 0.4,
          hold: true,
          collapsed: false,
        }}
        onPreferencesChange={onPrefsChange}
      />,
    );
    expect(engine.getActiveNotes()).toEqual([]);
    expect(engine.getHold()).toBe(true);
    expect(onPrefsChange).not.toHaveBeenCalled();

    unmount();
    expect(engine.getHold()).toBe(true);
    expect(onPrefsChange).not.toHaveBeenCalled();

    engine.dispose();
  });
});
