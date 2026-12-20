import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultLibraryNavigationState,
  DEFAULT_APP_SETTINGS,
  type LibraryFolder,
  type LibraryNavigationState,
  type ScoreRecord,
  type Setlist,
} from '../../types';
import { I18nProvider } from '../../i18n';
import * as tauriApi from '../../services/tauriApi';
import { LibraryView, SetlistView } from './index';
import { getScoreRelativeFolder } from './LibraryView';

function makeScore(overrides: Partial<ScoreRecord> = {}): ScoreRecord {
  return {
    id: overrides.id ?? 'score-1',
    filePath: overrides.filePath ?? 'idb://pdf/score-1.pdf',
    sha256: overrides.sha256 ?? 'abc',
    title: overrides.title ?? 'Vårvindar friska',
    filename: overrides.filename ?? 'varvindar.pdf',
    pageCount: overrides.pageCount ?? 6,
    lastPage: overrides.lastPage ?? 2,
    lastOpenedAt: overrides.lastOpenedAt ?? null,
    favorite: overrides.favorite ?? false,
    tags: overrides.tags ?? [],
    crop: overrides.crop ?? null,
    savedBpm: overrides.savedBpm ?? null,
    savedTimeSignature: overrides.savedTimeSignature ?? null,
    savedPitch: overrides.savedPitch ?? null,
  };
}

describe('LibraryView & SetlistView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('renders resume card, filters by search/favorites/tags, edits tags, and toggles favorite', async () => {
    const scores: ScoreRecord[] = [
      makeScore({
        id: 's1',
        title: 'Uti vår hage',
        lastOpenedAt: '2026-11-22T10:00:00Z',
        lastPage: 3,
        pageCount: 8,
        favorite: true,
        tags: ['Bas', 'Kör'],
        savedBpm: 92,
        savedPitch: { midiNotes: [46] }, // B2 in Swedish
      }),
      makeScore({
        id: 's2',
        title: 'Gläns över sjö och strand',
        lastOpenedAt: null,
        favorite: false,
        tags: ['Jul'],
      }),
    ];

    const onOpenScore = vi.fn();
    const onUpdateScore = vi.fn();

    render(
      <I18nProvider language="sv">
        <LibraryView
          scores={scores}
          folders={[]}
          setlists={[]}
          settings={DEFAULT_APP_SETTINGS}
          onOpenScore={onOpenScore}
          onOpenSetlist={vi.fn()}
          onAddFolder={vi.fn()}
          onRemoveFolder={vi.fn()}
          onScanLibrary={vi.fn()}
          onOpenPdfFiles={vi.fn()}
          onUpdateScore={onUpdateScore}
          onDeleteScore={vi.fn()}
          onSetlistsChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    // Resume card visible with Swedish pitch B2
    expect(screen.getAllByText('Fortsätt läsa').length).toBeGreaterThan(0);
    expect(screen.getAllByText('B2').length).toBeGreaterThan(0);

    // Search filters down to matching score
    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');
    fireEvent.change(searchInput, { target: { value: 'Gläns' } });
    expect(screen.getByText('Gläns över sjö och strand')).toBeTruthy();
    expect(screen.queryByText('Uti vår hage', { selector: '.score-card-title' })).toBeNull();

    // Clear search and test favorites filter via Filter dropdown
    fireEvent.click(screen.getByLabelText('Rensa sökning'));
    fireEvent.click(screen.getByRole('button', { name: /Filtrera/i }));
    fireEvent.click(screen.getByText('Favoriter'));
    expect(screen.queryByText('Gläns över sjö och strand')).toBeNull();

    // Favorite toggle calls onUpdateScore
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Ta bort favoritmarkering'));
    });
    expect(onUpdateScore).toHaveBeenCalledWith('s1', { favorite: false });

    // Edit tags modal adds a new tag and saves
    fireEvent.click(screen.getByLabelText('Redigera titel & etiketter'));
    fireEvent.change(screen.getByPlaceholderText('Ny etikett (t.ex. Bas, Jul)...'), {
      target: { value: 'Vår' },
    });
    fireEvent.click(screen.getByText('Lägg till'));
    await act(async () => {
      fireEvent.click(screen.getByText('Spara'));
    });
    expect(onUpdateScore).toHaveBeenCalledWith('s1', {
      title: 'Uti vår hage',
      tags: ['Bas', 'Kör', 'Vår'],
    });
  });

  it('reorders items in SetlistView with touch Up/Down buttons and launches reader', async () => {
    const scores = [
      makeScore({ id: 's1', title: 'Stycke A' }),
      makeScore({ id: 's2', title: 'Stycke B' }),
    ];
    const setlist: Setlist = {
      id: 'sl-1',
      name: 'Julkonsert',
      createdAt: '2026-11-22T10:00:00Z',
      items: [
        { scoreId: 's1', position: 0 },
        { scoreId: 's2', position: 1 },
      ],
    };

    const setItemsSpy = vi
      .spyOn(tauriApi, 'setSetlistItems')
      .mockImplementation(async (setlistId, items) => ({
        ...setlist,
        id: setlistId,
        items,
      }));

    const onSetlistsChange = vi.fn();
    const onOpenSetlist = vi.fn();

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[setlist]}
          scores={scores}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={onSetlistsChange}
          onOpenSetlist={onOpenSetlist}
        />
      </I18nProvider>,
    );

    const moveDownButtons = screen.getAllByLabelText('Flytta ner');
    await act(async () => {
      fireEvent.click(moveDownButtons[0]);
    });
    expect(setItemsSpy).toHaveBeenCalledWith('sl-1', [
      { scoreId: 's2', position: 0 },
      { scoreId: 's1', position: 1 },
    ]);
    expect(onSetlistsChange).toHaveBeenCalled();

    fireEvent.click(screen.getByText('Öppna spellista'));
    expect(onOpenSetlist).toHaveBeenCalledWith(setlist, 0);
  });

  it('computes resolved setlist index skipping missing scores, disables missing items, and shows error on failure', async () => {
    const scores = [
      makeScore({ id: 's2', title: 'Stycke B' }),
      makeScore({ id: 's3', title: 'Stycke C' }),
    ];
    const setlist: Setlist = {
      id: 'sl-missing',
      name: 'Blandad lista',
      createdAt: '2026-11-22T10:00:00Z',
      items: [
        { scoreId: 'missing-id', position: 0 },
        { scoreId: 's2', position: 1 },
        { scoreId: 's3', position: 2 },
      ],
    };

    const onOpenSetlist = vi.fn();
    vi.spyOn(tauriApi, 'createSetlist').mockRejectedValue(new Error('DB locked'));

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[setlist]}
          scores={scores}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={vi.fn()}
          onOpenSetlist={onOpenSetlist}
        />
      </I18nProvider>,
    );

    const missingBtn = screen.getByText('missing-id').closest('button')!;
    expect(missingBtn.disabled).toBe(true);

    // Stycke B is at raw idx 1, but resolved idx 0 among non-missing scores
    fireEvent.click(screen.getByText('Stycke B'));
    expect(onOpenSetlist).toHaveBeenCalledWith(setlist, 0);

    fireEvent.click(screen.getByText('Stycke C'));
    expect(onOpenSetlist).toHaveBeenCalledWith(setlist, 1);

    // Creating setlist failure shows localized error banner instead of throwing
    fireEvent.change(screen.getByLabelText('Ny spellista'), {
      target: { value: 'Jul' },
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Skapa'));
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'Kunde inte uppdatera spellistan.',
    );
  });

  it('localizes suggested choir tags and dismisses modals on Escape', () => {
    const score = makeScore({ id: 's1', title: 'Test Score' });

    render(
      <I18nProvider language="en">
        <LibraryView
          scores={[score]}
          folders={[]}
          setlists={[]}
          settings={{ ...DEFAULT_APP_SETTINGS, language: 'en' }}
          onOpenScore={vi.fn()}
          onOpenSetlist={vi.fn()}
          onAddFolder={vi.fn()}
          onRemoveFolder={vi.fn()}
          onScanLibrary={vi.fn()}
          onOpenPdfFiles={vi.fn()}
          onUpdateScore={vi.fn()}
          onDeleteScore={vi.fn()}
          onSetlistsChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByLabelText('Edit title & tags'));
    expect(screen.getByText('Suggestions')).toBeTruthy();
    expect(screen.getByText('Bass')).toBeTruthy();
    expect(screen.getByText('Soprano')).toBeTruthy();
    expect(screen.getByText('Sacred')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function makeFolder(path: string, id = 'folder-1'): LibraryFolder {
  return {
    id,
    path,
    addedAt: '2026-12-01T10:00:00Z',
  };
}

function getCssRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : '';
}

describe('F8 library layout & CSS protection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('protects .resume-hero, .library-controls, .library-status-banner, .score-list, and .library-empty from flex shrink and button overrides', async () => {
    const fsModuleId = 'node:fs';
    const pathModuleId = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsModuleId)) as {
      readFileSync: (path: string, encoding: 'utf8') => string;
    };
    const pathMod = (await import(/* @vite-ignore */ pathModuleId)) as {
      resolve: (...segments: string[]) => string;
    };
    const libraryCssText = fs.readFileSync(
      pathMod.resolve('src/components/library/library.css'),
      'utf8',
    );
    const resumeHeroBody = getCssRuleBody(libraryCssText, '.resume-hero');
    expect(resumeHeroBody).toMatch(/flex-shrink:\s*0\s*;/);
    expect(resumeHeroBody).toMatch(/min-height:\s*auto\s*;/);
    expect(resumeHeroBody).toMatch(/justify-content:\s*flex-start\s*;/);
    expect(resumeHeroBody).toMatch(/align-items:\s*stretch\s*;/);

    const controlsBody = getCssRuleBody(libraryCssText, '.library-controls');
    expect(controlsBody).toMatch(/flex-shrink:\s*0\s*;/);

    const bannerBody = getCssRuleBody(libraryCssText, '.library-status-banner');
    expect(bannerBody).toMatch(/flex-shrink:\s*0\s*;/);

    const scoreListBody = getCssRuleBody(libraryCssText, '.score-list');
    expect(scoreListBody).toMatch(/flex-shrink:\s*0\s*;/);

    const emptyBody = getCssRuleBody(libraryCssText, '.library-empty');
    expect(emptyBody).toMatch(/flex-shrink:\s*0\s*;/);

    const folderBody = getCssRuleBody(libraryCssText, '.score-card-folder');
    expect(folderBody).toMatch(/color:\s*var\(--text-muted\)/);

    const mediaBlocks = libraryCssText.match(/@media[^{]*\{[\s\S]*?\}\s*\}/g) ?? [];
    for (const block of mediaBlocks) {
      expect(block).not.toMatch(/\.resume-hero[\s\S]*flex-shrink:\s*1/);
      expect(block).not.toMatch(/\.library-controls[\s\S]*flex-shrink:\s*1/);
    }
  });

  it('keeps .resume-hero and .library-controls rendered and interactive alongside 125 scores', () => {
    const scores: ScoreRecord[] = Array.from({ length: 125 }, (_, index) =>
      makeScore({
        id: `bulk-${index}`,
        title: `Stycke ${index + 1}`,
        filename: `stycke-${index + 1}.pdf`,
        filePath: `C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\2026-12 julkonsert\\stycke-${index + 1}.pdf`,
        lastOpenedAt: index === 0 ? '2026-12-01T12:00:00Z' : null,
        lastPage: index === 0 ? 4 : 1,
        pageCount: 8,
      }),
    );

    const onOpenScore = vi.fn();
    const { container } = render(
      <I18nProvider language="sv">
        <LibraryView
          scores={scores}
          folders={[makeFolder('C:\\Users\\Johan\\Documents\\Noter')]}
          setlists={[]}
          settings={DEFAULT_APP_SETTINGS}
          onOpenScore={onOpenScore}
          onOpenSetlist={vi.fn()}
          onAddFolder={vi.fn()}
          onRemoveFolder={vi.fn()}
          onScanLibrary={vi.fn()}
          onOpenPdfFiles={vi.fn()}
          onUpdateScore={vi.fn()}
          onDeleteScore={vi.fn()}
          onSetlistsChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const resumeHero = container.querySelector('button.resume-hero') as HTMLButtonElement | null;
    const controls = container.querySelector('.library-controls');
    expect(resumeHero).not.toBeNull();
    expect(controls).not.toBeNull();
    expect(container.querySelectorAll('.score-card')).toHaveLength(125);

    fireEvent.click(resumeHero!);
    expect(onOpenScore).toHaveBeenCalledWith(scores[0]);

    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');
    fireEvent.change(searchInput, { target: { value: 'Stycke 125' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(1);
  });
});

describe('getScoreRelativeFolder (F9)', () => {
  it('computes relative folder from linked parent folder and nested subfolders', () => {
    const parentFolders = [makeFolder('C:\\Users\\Johan\\Documents\\Noter')];
    expect(
      getScoreRelativeFolder(
        'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\2026-12 julkonsert\\Staffansvisan.pdf',
        parentFolders,
      ),
    ).toBe('Sönerna\\2026-12 julkonsert');

    const sonernaFolders = [makeFolder('C:\\Users\\Johan\\Documents\\Noter\\Sönerna')];
    expect(
      getScoreRelativeFolder(
        'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\_Dryckesvisor\\Dryckesvisor\\Helan_går!.pdf',
        sonernaFolders,
      ),
    ).toBe('_Dryckesvisor\\Dryckesvisor');
  });

  it('returns linked folder leaf name for PDFs directly inside linked folder root', () => {
    const folders = [makeFolder('C:\\Users\\Johan\\Documents\\Noter\\Sönerna')];
    expect(
      getScoreRelativeFolder(
        'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\Arrak eller död.pdf',
        folders,
      ),
    ).toBe('Sönerna');
  });

  it('handles trailing slashes, mixed separators, verbatim prefixes, and Windows case-insensitivity', () => {
    const trailingFolders = [makeFolder('C:\\Users\\Test\\Noter\\Sönerna\\\\')];
    expect(
      getScoreRelativeFolder(
        'c:/users/test/noter/sönerna/2026-12 julkonsert/Foo.pdf',
        trailingFolders,
      ),
    ).toBe('2026-12 julkonsert');

    expect(
      getScoreRelativeFolder(
        '\\\\?\\C:\\Users\\Test\\Noter\\Sönerna\\Jul\\Foo.pdf',
        trailingFolders,
      ),
    ).toBe('Jul');

    const uncFolders = [makeFolder('\\\\server\\share\\Noter')];
    expect(
      getScoreRelativeFolder(
        '\\\\?\\UNC\\SERVER\\Share\\Noter\\Jul\\Foo.pdf',
        uncFolders,
      ),
    ).toBe('Jul');
  });

  it('prefers longest matching folder prefix and enforces strict segment boundaries', () => {
    const folders = [
      makeFolder('C:\\Noter\\Arkiv', 'f1'),
      makeFolder('C:\\Noter\\Arkiv\\Sönerna\\Jul2026', 'f2'),
    ];
    expect(
      getScoreRelativeFolder(
        'C:\\Noter\\Arkiv\\Sönerna\\Jul2026\\Staffansvisan.pdf',
        folders,
      ),
    ).toBe('Jul2026');

    const boundaryFolders = [makeFolder('C:\\Noter\\Sönerna')];
    expect(
      getScoreRelativeFolder(
        'C:\\Noter\\Sönerna2\\2026-12 julkonsert\\Grannmapp.pdf',
        boundaryFolders,
      ),
    ).toBe('2026-12 julkonsert');
  });

  it('supports POSIX paths, NFD-to-NFC normalization, standalone paths, root files, and URI schemes', () => {
    const posixFolders = [makeFolder('/home/user/Noter/Sönerna')];
    expect(
      getScoreRelativeFolder('/home/user/Noter/Sönerna/2026-12/Foo.pdf', posixFolders),
    ).toBe('2026-12');

    // POSIX matching remains case-sensitive
    expect(
      getScoreRelativeFolder('/home/user/Noter/sönerna/2026-12/Foo.pdf', posixFolders),
    ).toBe('2026-12');
    expect(
      getScoreRelativeFolder('/home/user/Noter/sönerna/Foo.pdf', posixFolders),
    ).toBe('sönerna');

    // NFD decomposed path against NFC folder normalizes output to NFC
    const winFolders = [makeFolder('C:\\Noter\\Sönerna')];
    expect(
      getScoreRelativeFolder(
        'C:\\Noter\\So\u0308nerna\\2024-09 ho\u0308stprojekt med vnk\\Song.pdf',
        winFolders,
      ),
    ).toBe('2024-09 höstprojekt med vnk');

    // Standalone outside-folder path uses immediate parent folder
    expect(
      getScoreRelativeFolder('C:\\Users\\Johan\\Downloads\\Mozart.pdf', winFolders),
    ).toBe('Downloads');

    // Root-only paths and URI schemes return null when unmatched / non-filesystem
    expect(getScoreRelativeFolder('C:\\Mozart.pdf', winFolders)).toBeNull();
    expect(getScoreRelativeFolder('/Mozart.pdf', posixFolders)).toBeNull();
    expect(getScoreRelativeFolder('C:\\Mozart.pdf', [makeFolder('C:\\')])).toBe('C:\\');
    expect(
      getScoreRelativeFolder('idb://pdf/abcdef123456/Enskild.pdf', winFolders),
    ).toBeNull();
    expect(getScoreRelativeFolder('data:application/pdf;base64,AAA', winFolders)).toBeNull();
    expect(getScoreRelativeFolder('blob:https://app/123', winFolders)).toBeNull();
    expect(getScoreRelativeFolder('   ', winFolders)).toBeNull();
  });
});

describe('LibraryView F9 folder display, tooltip & search', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('renders .score-card-folder, full filePath tooltip, omits folder for idb://, and searches by folder & NFC', () => {
    const folders = [makeFolder('C:\\Users\\Johan\\Documents\\Noter\\Sönerna')];
    const scores: ScoreRecord[] = [
      makeScore({
        id: 's-jul',
        title: 'Psalm 24',
        filename: 'Psalm 24 --- Wennerberg.pdf',
        filePath:
          'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\2025-12 julkonsert\\Psalm 24 --- Wennerberg.pdf',
      }),
      makeScore({
        id: 's-dryck',
        title: 'Helan går',
        filename: 'Helan_gar.pdf',
        filePath:
          'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\_Dryckesvisor\\Dryckesvisor\\Helan_gar.pdf',
      }),
      makeScore({
        id: 's-root',
        title: 'Arrak eller död',
        filename: 'Arrak eller död.pdf',
        filePath: 'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\Arrak eller död.pdf',
      }),
      makeScore({
        id: 's-nfd',
        title: 'Brahms översättning',
        filename: 'Brahms o\u0308versa\u0308ttning.pdf',
        filePath:
          'C:\\Users\\Johan\\Documents\\Noter\\Sönerna\\2024-09 ho\u0308stprojekt med vnk\\Brahms o\u0308versa\u0308ttning.pdf',
      }),
      makeScore({
        id: 's-idb',
        title: 'Enskild uppladdning',
        filename: 'Enskild.pdf',
        filePath: 'idb://pdf/abcdef123456/Enskild.pdf',
      }),
    ];

    const { container } = render(
      <I18nProvider language="sv">
        <LibraryView
          scores={scores}
          folders={folders}
          setlists={[]}
          settings={DEFAULT_APP_SETTINGS}
          onOpenScore={vi.fn()}
          onOpenSetlist={vi.fn()}
          onAddFolder={vi.fn()}
          onRemoveFolder={vi.fn()}
          onScanLibrary={vi.fn()}
          onOpenPdfFiles={vi.fn()}
          onUpdateScore={vi.fn()}
          onDeleteScore={vi.fn()}
          onSetlistsChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const cards = Array.from(container.querySelectorAll('.score-card'));
    expect(cards).toHaveLength(5);

    const byTitle = (title: string) =>
      cards.find(
        (card) => card.querySelector('.score-card-title')?.textContent === title,
      )!;

    const julCard = byTitle('Psalm 24');
    expect(julCard.querySelector('.score-card-folder span')?.textContent).toBe(
      '2025-12 julkonsert',
    );
    expect(julCard.querySelector('.score-card-open')?.getAttribute('title')).toBeNull();
    const julTooltipAnchor = julCard.querySelector('[data-tooltip]') as HTMLElement | null;
    expect(julTooltipAnchor?.getAttribute('data-tooltip')).toBe(scores[0].filePath);
    expect(
      julCard.querySelectorAll(`[data-tooltip="${scores[0].filePath.replace(/\\/g, '\\\\')}"]`),
    ).toHaveLength(1);
    fireEvent.mouseEnter(julTooltipAnchor!);
    expect(screen.getByRole('tooltip').textContent).toContain(scores[0].filePath);
    fireEvent.mouseLeave(julTooltipAnchor!);

    const dryckCard = byTitle('Helan går');
    expect(dryckCard.querySelector('.score-card-folder span')?.textContent).toBe(
      '_Dryckesvisor\\Dryckesvisor',
    );

    const rootCard = byTitle('Arrak eller död');
    expect(rootCard.querySelector('.score-card-folder span')?.textContent).toBe('Sönerna');

    const nfdCard = byTitle('Brahms översättning');
    expect(nfdCard.querySelector('.score-card-folder span')?.textContent).toBe(
      '2024-09 höstprojekt med vnk',
    );

    const idbCard = byTitle('Enskild uppladdning');
    expect(idbCard.querySelector('.score-card-folder')).toBeNull();
    expect(idbCard.textContent).not.toContain('idb://');
    expect(idbCard.textContent).not.toContain('abcdef123456');

    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');

    // Search by subfolder name
    fireEvent.change(searchInput, { target: { value: '2025-12' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(1);
    expect(screen.getByText('Psalm 24')).toBeTruthy();

    // Search by linked folder leaf matches all 4 scores under Sönerna, excluding idb://
    fireEvent.change(searchInput, { target: { value: 'Sönerna' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(4);
    expect(screen.queryByText('Enskild uppladdning')).toBeNull();

    // Mixed / and \ separators both match nested folder
    fireEvent.change(searchInput, { target: { value: '_Dryckesvisor/Dryckesvisor' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(1);
    expect(screen.getByText('Helan går')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: '_Dryckesvisor\\Dryckesvisor' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(1);
    expect(screen.getByText('Helan går')).toBeTruthy();

    // NFC query matches NFD path and filename
    fireEvent.change(searchInput, { target: { value: 'höstprojekt' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(1);
    expect(screen.getByText('Brahms översättning')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'översättning' } });
    expect(container.querySelectorAll('.score-card')).toHaveLength(1);
    expect(screen.getByText('Brahms översättning')).toBeTruthy();

    // Clear search restores all scores
    fireEvent.click(screen.getByLabelText('Rensa sökning'));
    expect(container.querySelectorAll('.score-card')).toHaveLength(5);
  });
});

describe('SetlistView M5 folder import & sync', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('shows non-Tauri status message when clicking "Skapa från mapp" in browser mode', async () => {
    vi.spyOn(tauriApi, 'isTauriEnv').mockReturnValue(false);
    const inspectSpy = vi.spyOn(tauriApi, 'inspectPlaylistFolder');

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[]}
          scores={[]}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={vi.fn()}
          onOpenSetlist={vi.fn()}
        />
      </I18nProvider>,
    );

    await act(async () => {
      fireEvent.click(screen.getByText('Skapa från mapp'));
    });

    expect(inspectSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain(
      'Mappbaserade spellistor kräver skrivbordsappen.',
    );
  });

  it('handles cancelled folder picker and empty-PDF folder without creating setlists', async () => {
    vi.spyOn(tauriApi, 'isTauriEnv').mockReturnValue(true);
    const inspectSpy = vi
      .spyOn(tauriApi, 'inspectPlaylistFolder')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        folderPath: 'C:\\Noter\\TomMapp',
        folderName: 'TomMapp',
        hasPdfSubfolders: false,
        subfolderCount: 0,
        subfolders: [],
        rootPdfCount: 0,
        totalPdfCount: 0,
      });
    const createSpy = vi.spyOn(tauriApi, 'createSetlistsFromFolder');
    const onSetlistsChange = vi.fn();

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[]}
          scores={[]}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={onSetlistsChange}
          onOpenSetlist={vi.fn()}
        />
      </I18nProvider>,
    );

    // Cancel
    await act(async () => {
      fireEvent.click(screen.getByText('Skapa från mapp'));
    });
    expect(inspectSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(onSetlistsChange).not.toHaveBeenCalled();

    // Empty folder (0 PDFs)
    await act(async () => {
      fireEvent.click(screen.getByText('Skapa från mapp'));
    });
    expect(inspectSpy).toHaveBeenCalledTimes(2);
    expect(createSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain(
      'Inga PDF-filer hittades i den valda mappen.',
    );
    expect(onSetlistsChange).not.toHaveBeenCalled();
  });

  it('directly creates 1 playlist when hasPdfSubfolders is false and awaits onScoresRefresh before clearing busy', async () => {
    vi.spyOn(tauriApi, 'isTauriEnv').mockReturnValue(true);
    vi.spyOn(tauriApi, 'inspectPlaylistFolder').mockResolvedValue({
      folderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderName: '2026-12 julkonsert',
      hasPdfSubfolders: false,
      subfolderCount: 0,
      subfolders: [],
      rootPdfCount: 2,
      totalPdfCount: 2,
    });

    const createdSetlist: Setlist = {
      id: 'sl-jul',
      name: '2026-12 julkonsert',
      createdAt: '2026-12-07T10:00:00Z',
      sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderSyncMode: 'single',
      lastSyncedAt: '2026-12-07T10:00:00Z',
      items: [{ scoreId: 's-1', position: 0 }],
    };
    const createSpy = vi
      .spyOn(tauriApi, 'createSetlistsFromFolder')
      .mockResolvedValue([createdSetlist]);

    let resolveRefresh!: () => void;
    const refreshPromise = new Promise<void>((resolve) => {
      resolveRefresh = resolve;
    });
    const onScoresRefresh = vi.fn(() => refreshPromise);
    const onSetlistsChange = vi.fn();

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[]}
          scores={[]}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={onSetlistsChange}
          onOpenSetlist={vi.fn()}
          onScoresRefresh={onScoresRefresh}
        />
      </I18nProvider>,
    );

    const folderBtn = screen.getByText('Skapa från mapp').closest('button')!;
    await act(async () => {
      fireEvent.click(folderBtn);
      await Promise.resolve();
    });

    expect(createSpy).toHaveBeenCalledWith(
      'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      'single',
    );
    expect(onScoresRefresh).toHaveBeenCalledTimes(1);
    // Still awaiting onScoresRefresh: busy must remain true and onSetlistsChange not yet called
    expect(folderBtn.disabled).toBe(true);
    expect(onSetlistsChange).not.toHaveBeenCalled();

    await act(async () => {
      resolveRefresh();
      await refreshPromise;
    });

    expect(folderBtn.disabled).toBe(false);
    expect(onSetlistsChange).toHaveBeenCalledWith([createdSetlist]);
    expect(screen.getByRole('status').textContent).toContain(
      'Skapade 1 spellistor från mappen.',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens multi-subfolder choice modal, supports Escape/cancel, and creates per-subfolder playlists', async () => {
    vi.spyOn(tauriApi, 'isTauriEnv').mockReturnValue(true);
    vi.spyOn(tauriApi, 'inspectPlaylistFolder').mockResolvedValue({
      folderPath: 'C:\\Noter\\Sönerna',
      folderName: 'Sönerna',
      hasPdfSubfolders: true,
      subfolderCount: 2,
      subfolders: [
        { name: '_Dryckesvisor', path: 'C:\\Noter\\Sönerna\\_Dryckesvisor', pdfCount: 3 },
        { name: '2026-12 julkonsert', path: 'C:\\Noter\\Sönerna\\2026-12 julkonsert', pdfCount: 2 },
      ],
      rootPdfCount: 1,
      totalPdfCount: 6,
    });

    const createdList: Setlist[] = [
      {
        id: 'sl-dryck',
        name: '_Dryckesvisor',
        createdAt: '2026-12-07T10:00:00Z',
        sourceFolderPath: 'C:\\Noter\\Sönerna\\_Dryckesvisor',
        folderSyncMode: 'single',
        lastSyncedAt: '2026-12-07T10:00:00Z',
        items: [{ scoreId: 's-1', position: 0 }],
      },
      {
        id: 'sl-jul',
        name: '2026-12 julkonsert',
        createdAt: '2026-12-07T10:00:00Z',
        sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
        folderSyncMode: 'single',
        lastSyncedAt: '2026-12-07T10:00:00Z',
        items: [{ scoreId: 's-2', position: 0 }],
      },
    ];
    const createSpy = vi
      .spyOn(tauriApi, 'createSetlistsFromFolder')
      .mockResolvedValue(createdList);
    const onScoresRefresh = vi.fn().mockResolvedValue(undefined);
    const onSetlistsChange = vi.fn();

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[]}
          scores={[]}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={onSetlistsChange}
          onOpenSetlist={vi.fn()}
          onScoresRefresh={onScoresRefresh}
        />
      </I18nProvider>,
    );

    // Open modal and dismiss with Escape
    await act(async () => {
      fireEvent.click(screen.getByText('Skapa från mapp'));
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('En spellista för hela mappen')).toBeTruthy();
    expect(screen.getByText('En spellista per undermapp')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(createSpy).not.toHaveBeenCalled();

    // Reopen modal and choose "En spellista per undermapp"
    await act(async () => {
      fireEvent.click(screen.getByText('Skapa från mapp'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('En spellista per undermapp'));
    });

    expect(createSpy).toHaveBeenCalledWith('C:\\Noter\\Sönerna', 'per_subfolder');
    expect(onScoresRefresh).toHaveBeenCalledTimes(1);
    expect(onSetlistsChange).toHaveBeenCalledWith(createdList);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain(
      'Skapade 2 spellistor från mappen.',
    );
  });

  it('shows "Synka mapp" only for folder-linked setlists and awaits onScoresRefresh on sync', async () => {
    const manualSetlist: Setlist = {
      id: 'sl-manual',
      name: 'Manuell lista',
      createdAt: '2026-12-01T10:00:00Z',
      items: [],
    };
    const linkedSetlist: Setlist = {
      id: 'sl-linked',
      name: '2026-12 julkonsert',
      createdAt: '2026-12-01T10:00:00Z',
      sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderSyncMode: 'single',
      lastSyncedAt: '2026-12-01T10:00:00Z',
      items: [{ scoreId: 's-1', position: 0 }],
    };
    const syncedSetlist: Setlist = {
      ...linkedSetlist,
      lastSyncedAt: '2026-12-07T11:00:00Z',
      items: [
        { scoreId: 's-1', position: 0 },
        { scoreId: 's-2', position: 1 },
      ],
    };

    const syncSpy = vi
      .spyOn(tauriApi, 'syncSetlistFolder')
      .mockResolvedValue(syncedSetlist);

    let resolveRefresh!: () => void;
    const refreshPromise = new Promise<void>((resolve) => {
      resolveRefresh = resolve;
    });
    const onScoresRefresh = vi.fn(() => refreshPromise);
    const onSetlistsChange = vi.fn();

    render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[manualSetlist, linkedSetlist]}
          scores={[makeScore({ id: 's-1', title: 'Staffansvisan' })]}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={onSetlistsChange}
          onOpenSetlist={vi.fn()}
          onScoresRefresh={onScoresRefresh}
        />
      </I18nProvider>,
    );

    // Manual setlist hides "Synka mapp"
    expect(screen.queryByText('Synka mapp')).toBeNull();

    // Select folder-linked setlist
    fireEvent.click(screen.getByText('2026-12 julkonsert'));
    expect(screen.getByText('Mapp: C:\\Noter\\Sönerna\\2026-12 julkonsert')).toBeTruthy();
    const syncBtn = screen.getByText('Synka mapp').closest('button')!;
    expect(syncBtn).toBeTruthy();

    await act(async () => {
      fireEvent.click(syncBtn);
      await Promise.resolve();
    });

    expect(syncSpy).toHaveBeenCalledWith('sl-linked');
    expect(onScoresRefresh).toHaveBeenCalledTimes(1);
    expect(onSetlistsChange).not.toHaveBeenCalled();

    await act(async () => {
      resolveRefresh();
      await refreshPromise;
    });

    expect(onSetlistsChange).toHaveBeenCalledWith([manualSetlist, syncedSetlist]);
    expect(screen.getByRole('status').textContent).toContain(
      'Mappen synkad (2 stycken totalt).',
    );
  });
});

describe('LibraryView & SetlistView sort, filter, controlled state & unified tooltips', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('sorts library scores by title, recent, pages, and bpm with nulls always last, and combines multi-filters', () => {
    const folders = [makeFolder('C:\\Noter')];
    const scores: ScoreRecord[] = [
      makeScore({
        id: 's-alpha',
        title: 'Alfa',
        filePath: 'C:\\Noter\\Jul\\alfa.pdf',
        pageCount: 10,
        lastOpenedAt: '2026-12-01T10:00:00Z',
        savedBpm: 120,
        favorite: true,
        tags: ['Bas', 'Jul'],
        savedPitch: { midiNotes: [48] },
      }),
      makeScore({
        id: 's-beta',
        title: 'Beta',
        filePath: 'C:\\Noter\\Vår\\beta.pdf',
        pageCount: 4,
        lastOpenedAt: '2026-12-05T10:00:00Z',
        savedBpm: 72,
        favorite: false,
        tags: ['Tenor'],
        savedPitch: null,
      }),
      makeScore({
        id: 's-gamma',
        title: 'Gamma',
        filePath: 'C:\\Noter\\Jul\\gamma.pdf',
        pageCount: 8,
        lastOpenedAt: null,
        savedBpm: null,
        favorite: true,
        tags: ['Sopran'],
        savedPitch: { midiNotes: [60] },
      }),
    ];

    const { container } = render(
      <I18nProvider language="sv">
        <LibraryView
          scores={scores}
          folders={folders}
          setlists={[]}
          settings={DEFAULT_APP_SETTINGS}
          onOpenScore={vi.fn()}
          onOpenSetlist={vi.fn()}
          onAddFolder={vi.fn()}
          onRemoveFolder={vi.fn()}
          onScanLibrary={vi.fn()}
          onOpenPdfFiles={vi.fn()}
          onUpdateScore={vi.fn()}
          onDeleteScore={vi.fn()}
          onSetlistsChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const cardTitles = () =>
      Array.from(container.querySelectorAll('.score-card-title')).map(
        (el) => el.textContent,
      );

    // Default: title asc
    expect(cardTitles()).toEqual(['Alfa', 'Beta', 'Gamma']);

    // Title desc
    fireEvent.click(screen.getByLabelText('Stigande'));
    expect(cardTitles()).toEqual(['Gamma', 'Beta', 'Alfa']);

    // Sort by pages asc/desc
    fireEvent.click(screen.getByRole('button', { name: /Sortera/i }));
    fireEvent.click(screen.getByText('Sidantal'));
    expect(cardTitles()).toEqual(['Beta', 'Gamma', 'Alfa']);
    fireEvent.click(screen.getByLabelText('Stigande'));
    expect(cardTitles()).toEqual(['Alfa', 'Gamma', 'Beta']);

    // Sort by recent desc and asc: null lastOpenedAt (Gamma) ALWAYS at end
    fireEvent.click(screen.getByRole('button', { name: /Sortera/i }));
    fireEvent.click(screen.getByText('Senast öppnad'));
    expect(cardTitles()).toEqual(['Beta', 'Alfa', 'Gamma']);
    fireEvent.click(screen.getByLabelText('Fallande'));
    expect(cardTitles()).toEqual(['Alfa', 'Beta', 'Gamma']);

    // Sort by BPM asc and desc: null savedBpm (Gamma) ALWAYS at end
    fireEvent.click(screen.getByRole('button', { name: /Sortera/i }));
    fireEvent.click(screen.getByText('Tempo (BPM)'));
    expect(cardTitles()).toEqual(['Beta', 'Alfa', 'Gamma']);
    fireEvent.click(screen.getByLabelText('Stigande'));
    expect(cardTitles()).toEqual(['Alfa', 'Beta', 'Gamma']);

    // Multi-filter: OR within tags, AND across status/folders
    fireEvent.click(screen.getByRole('button', { name: /Filtrera/i }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Tenor' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Sopran' }));
    expect(cardTitles()).toEqual(['Beta', 'Gamma']);

    // Add Favorites (AND with tags) -> only Gamma
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Favoriter' }));
    expect(cardTitles()).toEqual(['Gamma']);

    // Badge shows 3 active filters (Tenor, Sopran, Favoriter)
    expect(container.querySelector('.sort-filter-badge')?.textContent).toBe('3');

    // Clear filters button resets everything
    fireEvent.click(screen.getByText('Rensa filter'));
    expect(cardTitles()).toEqual(['Alfa', 'Beta', 'Gamma']);
    expect(screen.queryByText('Rensa filter')).toBeNull();

    // Folder filter + Escape closes dropdown without breaking modal Escape
    fireEvent.click(screen.getByRole('button', { name: /Filtrera/i }));
    expect(screen.getByRole('menu')).toBeTruthy();
    const foldersGroup = screen.getByRole('group', { name: 'Mappar' });
    fireEvent.click(within(foldersGroup).getByRole('menuitemcheckbox', { name: 'Jul' }));
    expect(cardTitles()).toEqual(['Alfa', 'Gamma']);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();

    // Zero native title attributes anywhere in LibraryView
    expect(container.querySelectorAll('[title]')).toHaveLength(0);

    // Icon-only buttons expose unified Tooltip on hover
    const settingsBtn = screen.getByLabelText('Inställningar');
    const settingsAnchor = settingsBtn.closest('[data-tooltip]') as HTMLElement;
    expect(settingsAnchor).toBeTruthy();
    fireEvent.mouseEnter(settingsAnchor);
    expect(screen.getByRole('tooltip').textContent).toBe('Inställningar');
    fireEvent.mouseLeave(settingsAnchor);
  });

  it('supports controlled LibraryNavigationState prop updates', () => {
    const onStateSpy = vi.fn();
    let latestState: LibraryNavigationState = createDefaultLibraryNavigationState();

    function ControlledHarness() {
      const [navState, setNavState] = useState<LibraryNavigationState>(() =>
        createDefaultLibraryNavigationState(),
      );
      return (
        <I18nProvider language="sv">
          <LibraryView
            scores={[makeScore({ id: 's1', title: 'Stycke 1' })]}
            folders={[]}
            setlists={[
              {
                id: 'sl-1',
                name: 'Konsert',
                createdAt: '2026-12-01T10:00:00Z',
                items: [],
              },
            ]}
            settings={DEFAULT_APP_SETTINGS}
            navigationState={navState}
            onNavigationStateChange={(updater) => {
              setNavState((prev) => {
                const next = updater(prev);
                latestState = next;
                onStateSpy(next);
                return next;
              });
            }}
            onOpenScore={vi.fn()}
            onOpenSetlist={vi.fn()}
            onAddFolder={vi.fn()}
            onRemoveFolder={vi.fn()}
            onScanLibrary={vi.fn()}
            onOpenPdfFiles={vi.fn()}
            onUpdateScore={vi.fn()}
            onDeleteScore={vi.fn()}
            onSetlistsChange={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </I18nProvider>
      );
    }

    render(<ControlledHarness />);

    fireEvent.click(screen.getByRole('tab', { name: /Spellistor/i }));
    expect(onStateSpy).toHaveBeenCalled();
    expect(latestState.activeTab).toBe('setlists');
    expect(latestState.selectedSetlistId).toBe('sl-1');
    expect(screen.getByRole('heading', { name: 'Konsert' })).toBeTruthy();
  });

  it('sorts and filters SetlistView sidebar and detail items, preserves raw/resolved indices, and disables reorder with tooltip', async () => {
    const scores: ScoreRecord[] = [
      makeScore({
        id: 's1',
        title: 'Zebra',
        pageCount: 12,
        lastOpenedAt: '2026-12-01T10:00:00Z',
        savedBpm: 110,
        favorite: false,
        tags: ['Bas'],
      }),
      makeScore({
        id: 's2',
        title: 'Anna',
        pageCount: 3,
        lastOpenedAt: null,
        savedBpm: null,
        favorite: true,
        tags: ['Jul'],
        savedPitch: { midiNotes: [52] },
      }),
    ];

    const setlists: Setlist[] = [
      {
        id: 'sl-manual',
        name: 'Blandad konsert',
        createdAt: '2026-12-01T10:00:00Z',
        items: [
          { scoreId: 'missing-1', position: 0 },
          { scoreId: 's1', position: 1 },
          { scoreId: 's2', position: 2 },
        ],
      },
      {
        id: 'sl-folder-empty',
        name: 'Mapp tom',
        createdAt: '2026-12-05T10:00:00Z',
        sourceFolderPath: 'C:\\Noter\\Mapp',
        items: [],
      },
    ];

    const setItemsSpy = vi
      .spyOn(tauriApi, 'setSetlistItems')
      .mockResolvedValue({
        ...setlists[0],
        items: [
          { scoreId: 'missing-1', position: 0 },
          { scoreId: 's1', position: 1 },
        ],
      });
    const onOpenSetlist = vi.fn();

    const { container } = render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={setlists}
          scores={scores}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={vi.fn()}
          onOpenSetlist={onOpenSetlist}
        />
      </I18nProvider>,
    );

    // Zero native title attributes
    expect(container.querySelectorAll('[title]')).toHaveLength(0);

    // Sidebar sort by piece count desc -> Blandad konsert first
    const sidebar = container.querySelector('.setlist-sidebar')!;
    const sidebarNavNames = () =>
      Array.from(sidebar.querySelectorAll('.setlist-nav-item > span:first-child')).map(
        (el) => el.textContent,
      );
    expect(sidebarNavNames()).toEqual(['Blandad konsert', 'Mapp tom']);

    fireEvent.click(sidebar.querySelector('.sort-filter-dir-btn')!);
    expect(sidebarNavNames()).toEqual(['Mapp tom', 'Blandad konsert']);

    // Sidebar filter: folder-linked + non-empty -> shows noMatchingSetlists
    const sidebarFilterBtn = sidebar.querySelectorAll('.sort-filter-btn')[1];
    fireEvent.click(sidebarFilterBtn);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Mappkopplade' }));
    expect(sidebarNavNames()).toEqual(['Mapp tom']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Icke-tomma' }));
    expect(screen.getByText('Inga spellistor matchar filtret.')).toBeTruthy();
    fireEvent.click(screen.getByText('Rensa filter'));

    // Detail items: sort by title asc -> Anna (rawIdx 2, resolvedIdx 1) before Zebra (rawIdx 1, resolvedIdx 0)
    const detail = container.querySelector('.setlist-detail')!;
    const itemTitles = () =>
      Array.from(detail.querySelectorAll('.setlist-item-title')).map(
        (el) => el.textContent,
      );
    expect(itemTitles()).toEqual(['missing-1', 'Zebra', 'Anna']);

    const detailSortBtn = detail.querySelectorAll('.sort-filter-btn')[0];
    fireEvent.click(detailSortBtn);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Titel' }));
    expect(itemTitles()).toEqual(['Anna', 'missing-1', 'Zebra']);

    // Position badge preserves rawIdx + 1 (Anna is #3, Zebra is #2)
    const itemPositions = Array.from(
      detail.querySelectorAll('.setlist-item-pos'),
    ).map((el) => el.textContent);
    expect(itemPositions).toEqual(['3', '1', '2']);

    // MoveUp / MoveDown disabled with reorderDisabledTooltip when sorted
    const moveUpBtns = screen.getAllByLabelText('Flytta upp') as HTMLButtonElement[];
    expect(moveUpBtns.every((b) => b.disabled)).toBe(true);
    const moveUpAnchor = moveUpBtns[0].closest('[data-tooltip]') as HTMLElement;
    fireEvent.mouseEnter(moveUpAnchor);
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Ändra ordning är inaktiverat medan sortering eller filtrering är aktiv.',
    );
    fireEvent.mouseLeave(moveUpAnchor);

    // Filter items by Favoriter -> only Anna visible, clicking launches resolvedIdx 1
    const detailFilterBtn = detail.querySelectorAll('.sort-filter-btn')[1];
    fireEvent.click(detailFilterBtn);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Favoriter' }));
    expect(itemTitles()).toEqual(['Anna']);

    fireEvent.click(screen.getByText('Anna'));
    expect(onOpenSetlist).toHaveBeenCalledWith(setlists[0], 1);

    // Removing Anna while sorted/filtered removes rawIdx 2 (keeping missing-1 and s1)
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Ta bort från spellista'));
    });
    expect(setItemsSpy).toHaveBeenCalledWith('sl-manual', [
      { scoreId: 'missing-1', position: 0 },
      { scoreId: 's1', position: 1 },
    ]);

    // Filter by BPM when only Anna (null BPM) was left or filter Has pitch + Has BPM -> empty items message
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Har tempo' }));
    expect(
      screen.getByText('Inga stycken i spellistan matchar filtret.'),
    ).toBeTruthy();
  });

  it('portals SortFilterControls menu and clamps within desktop right-edge and narrow tablet portrait viewports', () => {
    const scores: ScoreRecord[] = [
      makeScore({ id: 's1', title: 'Stycke A', favorite: true, tags: ['Bas'] }),
      makeScore({ id: 's2', title: 'Stycke B', favorite: false, tags: ['Tenor'] }),
    ];

    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

    const mockViewport = (vw: number, vh: number) => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: vw,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: vh,
      });
    };

    try {
      // 1) Desktop right-edge scenario: Filtrera button near right edge of 1280x800 viewport
      mockViewport(1280, 800);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
        function (this: HTMLElement) {
          if (this.classList.contains('sort-filter-menu')) {
            return {
              x: 0,
              y: 0,
              top: 0,
              left: 0,
              right: 280,
              bottom: 300,
              width: 280,
              height: 300,
              toJSON: () => ({}),
            } as DOMRect;
          }
          if (
            this.tagName === 'BUTTON' &&
            this.textContent?.includes('Filtrera')
          ) {
            return {
              x: 1170,
              y: 80,
              top: 80,
              left: 1170,
              right: 1262,
              bottom: 124,
              width: 92,
              height: 44,
              toJSON: () => ({}),
            } as DOMRect;
          }
          return origGetBoundingClientRect.call(this);
        },
      );

      const { unmount } = render(
        <I18nProvider language="sv">
          <LibraryView
            scores={scores}
            folders={[]}
            setlists={[]}
            settings={DEFAULT_APP_SETTINGS}
            onOpenScore={vi.fn()}
            onOpenSetlist={vi.fn()}
            onAddFolder={vi.fn()}
            onRemoveFolder={vi.fn()}
            onScanLibrary={vi.fn()}
            onOpenPdfFiles={vi.fn()}
            onUpdateScore={vi.fn()}
            onDeleteScore={vi.fn()}
            onSetlistsChange={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </I18nProvider>,
      );

      fireEvent.click(screen.getByRole('button', { name: /Filtrera/i }));
      const desktopMenu = screen.getByRole('menu');
      expect(desktopMenu.parentElement).toBe(document.body);
      const desktopLeft = Number.parseInt(desktopMenu.style.left, 10);
      const desktopTop = Number.parseInt(desktopMenu.style.top, 10);
      expect(desktopLeft).toBeGreaterThanOrEqual(12);
      expect(desktopLeft + 280).toBeLessThanOrEqual(1280 - 12);
      expect(desktopTop).toBeGreaterThanOrEqual(12);

      // Pointerdown + click inside portaled menu toggles filter without premature close
      const favItem = screen.getByRole('menuitemcheckbox', {
        name: 'Favoriter',
      });
      fireEvent.pointerDown(favItem);
      fireEvent.click(favItem);
      expect(screen.getByRole('menu')).toBeTruthy();
      expect(favItem.getAttribute('aria-checked')).toBe('true');

      // Internal scroll inside menu does NOT close menu
      fireEvent.scroll(desktopMenu);
      expect(screen.getByRole('menu')).toBeTruthy();

      unmount();

      // 2) Tablet portrait narrow/bottom-edge scenario (420x740)
      mockViewport(420, 740);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
        function (this: HTMLElement) {
          if (this.classList.contains('sort-filter-menu')) {
            return {
              x: 0,
              y: 0,
              top: 0,
              left: 0,
              right: 280,
              bottom: 320,
              width: 280,
              height: 320,
              toJSON: () => ({}),
            } as DOMRect;
          }
          if (
            this.tagName === 'BUTTON' &&
            this.textContent?.includes('Filtrera')
          ) {
            return {
              x: 300,
              y: 640,
              top: 640,
              left: 300,
              right: 408,
              bottom: 684,
              width: 108,
              height: 44,
              toJSON: () => ({}),
            } as DOMRect;
          }
          return origGetBoundingClientRect.call(this);
        },
      );

      render(
        <I18nProvider language="sv">
          <LibraryView
            scores={scores}
            folders={[]}
            setlists={[]}
            settings={DEFAULT_APP_SETTINGS}
            onOpenScore={vi.fn()}
            onOpenSetlist={vi.fn()}
            onAddFolder={vi.fn()}
            onRemoveFolder={vi.fn()}
            onScanLibrary={vi.fn()}
            onOpenPdfFiles={vi.fn()}
            onUpdateScore={vi.fn()}
            onDeleteScore={vi.fn()}
            onSetlistsChange={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </I18nProvider>,
      );

      fireEvent.click(screen.getByRole('button', { name: /Filtrera/i }));
      const tabletMenu = screen.getByRole('menu');
      const tabletLeft = Number.parseInt(tabletMenu.style.left, 10);
      const tabletTop = Number.parseInt(tabletMenu.style.top, 10);
      const tabletMaxW = Number.parseInt(tabletMenu.style.maxWidth, 10);
      const tabletMaxH = Number.parseInt(tabletMenu.style.maxHeight, 10);

      expect(tabletLeft).toBeGreaterThanOrEqual(12);
      expect(tabletLeft + Math.min(280, tabletMaxW)).toBeLessThanOrEqual(420 - 12);
      expect(tabletTop).toBeGreaterThanOrEqual(12);
      expect(tabletTop).toBeLessThan(640); // flipped above trigger
      expect(tabletTop + tabletMaxH).toBeLessThanOrEqual(740 - 12);
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: origInnerWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: origInnerHeight,
      });
    }
  });

  it('clears stale selectedSetlistId only after initial load resolves with 0 setlists', () => {
    const onSelectedSetlistIdChange = vi.fn();
    const { rerender } = render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[]}
          scores={[]}
          settings={DEFAULT_APP_SETTINGS}
          hasLoadedSetlists={false}
          selectedSetlistId="stale-setlist-id"
          onSelectedSetlistIdChange={onSelectedSetlistIdChange}
          onSetlistsChange={vi.fn()}
          onOpenSetlist={vi.fn()}
        />
      </I18nProvider>,
    );

    // Must not clear persisted selectedSetlistId while initial load is pending
    expect(onSelectedSetlistIdChange).not.toHaveBeenCalled();

    rerender(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[]}
          scores={[]}
          settings={DEFAULT_APP_SETTINGS}
          hasLoadedSetlists={true}
          selectedSetlistId="stale-setlist-id"
          onSelectedSetlistIdChange={onSelectedSetlistIdChange}
          onSetlistsChange={vi.fn()}
          onOpenSetlist={vi.fn()}
        />
      </I18nProvider>,
    );

    // Once initial load resolves with 0 setlists, stale ID is cleared cleanly
    expect(onSelectedSetlistIdChange).toHaveBeenCalledWith(null);
  });
});
