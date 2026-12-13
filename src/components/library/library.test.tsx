import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type LibraryFolder,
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

    // Clear search and test favorites filter
    fireEvent.click(screen.getByLabelText('Rensa sökning'));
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
    expect(julCard.querySelector('.score-card-open')?.getAttribute('title')).toBe(
      scores[0].filePath,
    );
    expect(julCard.querySelectorAll(`[title="${scores[0].filePath.replace(/\\/g, '\\\\')}"]`)).toHaveLength(1);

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
