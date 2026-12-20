import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../src/i18n';
import { LibraryView } from '../../src/components/library/LibraryView';
import { SetlistView } from '../../src/components/library/SetlistView';
import * as tauriApi from '../../src/services/tauriApi';
import {
  DEFAULT_APP_SETTINGS,
  IPC_COMMANDS,
  type LibraryFolder,
  type PageAnnotations,
  type ScoreRecord,
  type Setlist,
} from '../../src/types';
import {
  extractCssRuleBodies,
  readAppStylesheets,
  renderAppReady,
} from './helpers/appHarness';
import { createSamplePdfBytes, sha256HexSync } from './helpers/pdfFixtures';
import {
  createSonernaVirtualTree,
  installTauriIpcMock,
  naturalCompare,
  SONERNA_ROOT_PATH,
  type FolderLinkedSetlist,
  type TauriIpcMockHandle,
  type VirtualTree,
} from './helpers/sonernaTree';

let activeIpcMock: TauriIpcMockHandle | null = null;

afterEach(() => {
  if (activeIpcMock) {
    activeIpcMock.uninstall();
    activeIpcMock = null;
  }
});

function trackMock(mock: TauriIpcMockHandle): TauriIpcMockHandle {
  activeIpcMock = mock;
  return mock;
}

function makeScore(overrides: Partial<ScoreRecord> = {}): ScoreRecord {
  const id = overrides.id ?? 'score-1';
  const filename = overrides.filename ?? `${id}.pdf`;
  return {
    id,
    filePath: overrides.filePath ?? `C:\\Users\\Test\\Documents\\Noter\\Sönerna\\${filename}`,
    sha256: overrides.sha256 ?? `sha-${id}`,
    title: overrides.title ?? filename.replace(/\.pdf$/i, ''),
    filename,
    pageCount: overrides.pageCount ?? 4,
    lastPage: overrides.lastPage ?? 1,
    lastOpenedAt: overrides.lastOpenedAt ?? null,
    favorite: overrides.favorite ?? false,
    tags: overrides.tags ?? [],
    crop: overrides.crop ?? null,
    savedBpm: overrides.savedBpm ?? null,
    savedTimeSignature: overrides.savedTimeSignature ?? null,
    savedPitch: overrides.savedPitch ?? null,
  };
}

function makeBulkScores(count: number, resumedIndex = 0, longText = false): ScoreRecord[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0');
    const titleSuffix = longText
      ? ' — Lång körsats med utökad besättning för vinterkonsert och repetitioner i domkyrkan'
      : '';
    return makeScore({
      id: `bulk-${num}`,
      filename: `Stycke_${num}.pdf`,
      filePath: `C:\\Users\\Test\\Documents\\Noter\\Sönerna\\2026-12 julkonsert\\Stycke_${num}.pdf`,
      title: `Körstycke ${num}${titleSuffix}`,
      pageCount: 6,
      lastPage: idx === resumedIndex ? 3 : 1,
      lastOpenedAt: idx === resumedIndex ? '2026-12-01T18:00:00.000Z' : null,
      tags: longText ? ['Bas', 'Tenor', 'Jul', 'A cappella', 'Sakral'] : idx % 5 === 0 ? ['Jul'] : [],
      savedBpm: idx === resumedIndex ? 96 : null,
      savedPitch: idx === resumedIndex ? { midiNotes: [50, 57] } : null,
    });
  });
}

function renderLibraryOnly(options: {
  scores: ScoreRecord[];
  folders?: LibraryFolder[];
  setlists?: Setlist[];
  onOpenScore?: (score: ScoreRecord) => void;
  onOpenSetlist?: (setlist: Setlist, startIndex?: number) => void;
}) {
  const onOpenScore = options.onOpenScore ?? vi.fn();
  const onOpenSetlist = options.onOpenSetlist ?? vi.fn();
  const utils = render(
    <I18nProvider language="sv">
      <LibraryView
        scores={options.scores}
        folders={options.folders ?? []}
        setlists={options.setlists ?? []}
        settings={DEFAULT_APP_SETTINGS}
        onOpenScore={onOpenScore}
        onOpenSetlist={onOpenSetlist}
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
  return { ...utils, onOpenScore, onOpenSetlist };
}

function extractMediaRuleBodies(cssText: string, selector: string): string[] {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const bodies: string[] = [];
  const mediaRe = /@media[^{]+\{([\s\S]*?\})\s*\}/g;
  let mediaMatch: RegExpExecArray | null;
  while ((mediaMatch = mediaRe.exec(stripped)) !== null) {
    bodies.push(...extractCssRuleBodies(mediaMatch[1], selector));
  }
  return bodies;
}

function findScoreCardByTitle(container: HTMLElement, title: string): HTMLElement | null {
  const cards = Array.from(container.querySelectorAll('.score-card')) as HTMLElement[];
  return (
    cards.find((card) => {
      const titleEl = card.querySelector('.score-card-title');
      return titleEl?.textContent?.trim() === title;
    }) ?? null
  );
}

function getCardBodyNonTitleText(card: HTMLElement): string {
  const body = card.querySelector('.score-card-body');
  if (!body) return '';
  const pieces: string[] = [];
  for (const child of Array.from(body.children)) {
    if (!child.classList.contains('score-card-title')) {
      pieces.push(child.textContent ?? '');
    }
  }
  return pieces.join(' ');
}

function getCardTitles(card: HTMLElement): string[] {
  const attrs: string[] = [];
  const selfTooltip = card.getAttribute('data-tooltip') ?? card.getAttribute('title');
  if (selfTooltip) attrs.push(selfTooltip);
  for (const el of Array.from(card.querySelectorAll('[data-tooltip], [title]'))) {
    const t = el.getAttribute('data-tooltip') ?? el.getAttribute('title');
    if (t) attrs.push(t);
  }
  return attrs;
}

async function openSetlistsTab(container: HTMLElement): Promise<void> {
  const tab = screen.getByRole('tab', { name: /Spellistor/i });
  await act(async () => {
    fireEvent.click(tab);
  });
  await waitFor(() => {
    expect(container.querySelector('.setlists-layout')).not.toBeNull();
  });
}

function findFolderPlaylistButton(container: HTMLElement): HTMLButtonElement | null {
  const scope = container.querySelector('.setlists-layout') ?? container;
  const buttons = Array.from(scope.querySelectorAll('button')) as HTMLButtonElement[];
  return (
    buttons.find((btn) => {
      const tooltip = btn.getAttribute('data-tooltip') ?? btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? btn.getAttribute('title') ?? '';
      const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''} ${tooltip}`;
      return /från mapp|spellista från mapp|skapa från mapp|importera mapp|välj mapp|from folder/i.test(text) &&
        !/synka/i.test(text);
    }) ?? null
  );
}

function findSyncFolderButton(container: HTMLElement): HTMLButtonElement | null {
  const detail = container.querySelector('.setlist-detail') ?? container;
  const buttons = Array.from(detail.querySelectorAll('button')) as HTMLButtonElement[];
  return (
    buttons.find((btn) => {
      const tooltip = btn.getAttribute('data-tooltip') ?? btn.closest('[data-tooltip]')?.getAttribute('data-tooltip') ?? btn.getAttribute('title') ?? '';
      const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''} ${tooltip}`;
      return /synka mapp|sync folder/i.test(text);
    }) ?? null
  );
}

async function triggerCreatePlaylistFromFolder(
  container: HTMLElement,
  choice?: 'single' | 'per_subfolder',
): Promise<void> {
  const btn = findFolderPlaylistButton(container);
  expect(
    btn,
    'Expected a folder-playlist creation button inside SetlistView',
  ).not.toBeNull();

  await act(async () => {
    fireEvent.click(btn!);
  });

  if (choice === 'single') {
    const opt = await waitFor(() =>
      screen.getByRole('button', { name: /En spellista för hela mappen/i }),
    );
    await act(async () => {
      fireEvent.click(opt);
    });
  } else if (choice === 'per_subfolder') {
    const opt = await waitFor(() =>
      screen.getByRole('button', { name: /En spellista per undermapp/i }),
    );
    await act(async () => {
      fireEvent.click(opt);
    });
  }
}

function getSetlistSyncMeta(setlist: Setlist): {
  sourceFolderPath?: string | null;
  folderSyncMode?: string | null;
  lastSyncedAt?: string | null;
} {
  return setlist as unknown as FolderLinkedSetlist;
}

// ===========================================================================
// F8: Home/Library Clipping Fix
// ===========================================================================

describe('Tier 1 — F8: Home/Library Clipping Fix', () => {
  it('1. library.css .resume-hero rule sets flex-shrink: 0', () => {
    const { libraryCss } = readAppStylesheets();
    const bodies = extractCssRuleBodies(libraryCss, '.resume-hero');
    expect(bodies.length).toBeGreaterThan(0);
    const combined = bodies.join(';\n');
    expect(combined).toMatch(/\bflex-shrink\s*:\s*0\b/i);
  });

  it('2. library.css .library-controls rule sets flex-shrink: 0', () => {
    const { libraryCss } = readAppStylesheets();
    const bodies = extractCssRuleBodies(libraryCss, '.library-controls');
    expect(bodies.length).toBeGreaterThan(0);
    const combined = bodies.join(';\n');
    expect(combined).toMatch(/\bflex-shrink\s*:\s*0\b/i);
  });

  it('3. library.css .resume-hero explicitly overrides global.css button centering and min-height', () => {
    const { libraryCss, globalCss } = readAppStylesheets();
    expect(globalCss).toMatch(/button[\s\S]*justify-content\s*:\s*center/i);
    expect(globalCss).toMatch(/button[\s\S]*align-items\s*:\s*center/i);

    const bodies = extractCssRuleBodies(libraryCss, '.resume-hero');
    expect(bodies.length).toBeGreaterThan(0);
    const combined = bodies.join(';\n');

    expect(combined).toMatch(/\bmin-height\s*:\s*(auto|0|unset|initial)\b/i);
    expect(combined).toMatch(/\bjustify-content\s*:\s*(flex-start|normal)\b/i);
    expect(combined).toMatch(/\balign-items\s*:\s*(stretch|flex-start)\b/i);
  });

  it('4. renders .resume-hero and .library-controls intact inside .library-scroll with 120 scores', () => {
    const scores = makeBulkScores(120, 42);
    const { container } = renderLibraryOnly({ scores });

    const scroll = container.querySelector('.library-scroll');
    expect(scroll).not.toBeNull();

    const resumeHero = scroll!.querySelector('.resume-hero');
    const controls = scroll!.querySelector('.library-controls');
    const scoreCards = scroll!.querySelectorAll('.score-card');

    expect(resumeHero).not.toBeNull();
    expect(controls).not.toBeNull();
    expect(scoreCards.length).toBe(120);

    expect(resumeHero!.textContent).toMatch(/Fortsätt läsa/i);
    expect(resumeHero!.querySelector('.resume-hero-title')?.textContent).toBe(
      scores[42].title,
    );
    expect(resumeHero!.querySelector('.resume-progress-track')).not.toBeNull();
    expect(controls!.querySelector('.search-box-input')).not.toBeNull();
    const sortFilter = controls!.querySelector('.sort-filter-controls');
    expect(sortFilter).not.toBeNull();
    expect(sortFilter!.textContent).toMatch(/Sortera/i);
    expect(sortFilter!.textContent).toMatch(/Filtrera/i);
  });

  it('5. clicking .resume-hero opens the resumed score cleanly in the reader', async () => {
    const pdfBytes = await createSamplePdfBytes(3, { title: 'Resumed Anthem', seed: 'resumed' });
    const scorePath = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Resumed Anthem.pdf`;
    const scores = makeBulkScores(120, 999);
    const resumed = makeScore({
      id: 'resumed-hero-1',
      filePath: scorePath,
      sha256: sha256HexSync(pdfBytes),
      title: 'Resumed Anthem',
      filename: 'Resumed Anthem.pdf',
      pageCount: 3,
      lastPage: 2,
      lastOpenedAt: '2026-12-01T19:00:00.000Z',
    });
    scores.unshift(resumed);

    const mock = trackMock(
      installTauriIpcMock({
        initialScores: scores,
        virtualFiles: { [scorePath]: pdfBytes },
      }),
    );

    const { container } = await renderAppReady({ pageCount: 3 });

    const resumeHero = container.querySelector('.resume-hero') as HTMLButtonElement | null;
    expect(resumeHero).not.toBeNull();
    expect(resumeHero!.textContent).toContain('Resumed Anthem');

    await act(async () => {
      fireEvent.click(resumeHero!);
    });

    await waitFor(() => {
      expect(container.querySelector('.library-shell')).toBeNull();
      expect(container.querySelector('.reader-root')).not.toBeNull();
      expect(container.querySelector('.reader-stage')).not.toBeNull();
      expect(container.querySelector('.reader-page-canvas')).not.toBeNull();
    });

    const readCalls = mock.getCalls('read_pdf_bytes');
    expect(
      readCalls.some(
        (c) => (c.args as { scoreId?: string } | undefined)?.scoreId === 'resumed-hero-1',
      ),
    ).toBe(true);
  });
});

describe('Tier 2 — F8: Home/Library Clipping Fix (Boundaries)', () => {
  it('1. omits .resume-hero when no score has lastOpenedAt while keeping .library-controls intact', () => {
    const scores = makeBulkScores(25, -1);
    const { container } = renderLibraryOnly({ scores });

    const scroll = container.querySelector('.library-scroll');
    expect(scroll).not.toBeNull();
    expect(scroll!.querySelector('.resume-hero')).toBeNull();
    expect(scroll!.querySelector('.library-controls')).not.toBeNull();
    expect(scroll!.querySelectorAll('.score-card').length).toBe(25);
  });

  it('2. renders 220 scores with long titles/tags keeping .resume-hero clickable and .library-controls intact', () => {
    const scores = makeBulkScores(220, 5, true);
    const onOpenScore = vi.fn();
    const { container } = renderLibraryOnly({ scores, onOpenScore });

    const resumeHero = container.querySelector('.resume-hero') as HTMLButtonElement | null;
    const controls = container.querySelector('.library-controls');
    expect(resumeHero).not.toBeNull();
    expect(controls).not.toBeNull();
    expect(container.querySelectorAll('.score-card').length).toBe(220);

    fireEvent.click(resumeHero!);
    expect(onOpenScore).toHaveBeenCalledTimes(1);
    expect(onOpenScore).toHaveBeenCalledWith(scores[5]);
  });

  it('3. media queries in library.css never re-enable flex-shrink: 1 on .resume-hero or .library-controls', () => {
    const { libraryCss } = readAppStylesheets();
    for (const selector of ['.resume-hero', '.library-controls']) {
      const topBodies = extractCssRuleBodies(libraryCss, selector);
      const mediaBodies = extractMediaRuleBodies(libraryCss, selector);
      const allBodies = [...topBodies, ...mediaBodies].join(';\n');

      expect(allBodies).not.toMatch(/\bflex-shrink\s*:\s*1\b/i);
      expect(allBodies).not.toMatch(/\bflex\s*:\s*[^;]*\b1\s+1\b/i);
    }
  });

  it('4. filtering search to 0 matching scores keeps .resume-hero and .library-controls visible', () => {
    const scores = makeBulkScores(40, 0);
    const { container } = renderLibraryOnly({ scores });

    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');
    fireEvent.change(searchInput, { target: { value: 'zzzz-finns-inte-999' } });

    expect(screen.getByText('Inga noter matchar filtret.')).toBeTruthy();
    expect(container.querySelector('.resume-hero')).not.toBeNull();
    expect(container.querySelector('.library-controls')).not.toBeNull();
    expect(screen.getByLabelText('Rensa sökning')).toBeTruthy();
  });

  it('5. switching from Setlists tab back to Scores tab preserves .resume-hero and .library-controls', async () => {
    const scores = makeBulkScores(30, 1);
    const { container } = renderLibraryOnly({ scores });

    expect(container.querySelector('.resume-hero')).not.toBeNull();
    expect(container.querySelector('.library-controls')).not.toBeNull();

    await openSetlistsTab(container);
    expect(container.querySelector('.resume-hero')).toBeNull();

    const scoresTab = screen.getByRole('tab', { name: /Bibliotek/i });
    await act(async () => {
      fireEvent.click(scoresTab);
    });

    expect(container.querySelector('.resume-hero')).not.toBeNull();
    expect(container.querySelector('.library-controls')).not.toBeNull();
    expect(container.querySelectorAll('.score-card').length).toBe(30);
  });

  it('6. library.css enforces SetlistView responsive grid containment and tablet/mobile stacking', () => {
    const { libraryCss } = readAppStylesheets();
    const sidebarDetailBodies = [
      ...extractCssRuleBodies(libraryCss, '.setlist-sidebar'),
      ...extractCssRuleBodies(libraryCss, '.setlist-detail'),
    ].join(';\n');
    expect(sidebarDetailBodies).toMatch(/\bmin-width\s*:\s*0\b/i);

    const createInputBodies = extractCssRuleBodies(
      libraryCss,
      '.setlist-create-form input',
    ).join(';\n');
    expect(createInputBodies).toMatch(/\bmin-width\s*:\s*0\b/i);

    expect(libraryCss).toMatch(
      /@media\s*\(\s*max-width\s*:\s*900px\s*\)\s*\{[\s\S]*?\.setlists-layout\s*\{[^}]*grid-template-columns\s*:\s*(?:1fr|minmax\(0,\s*1fr\))/is,
    );
  });
});

// ===========================================================================
// F9: Relative Folder Path Display, Tooltip & Search
// ===========================================================================

describe('Tier 1 — F9: Relative Folder Path Display, Tooltip & Search', () => {
  const rootFolder: LibraryFolder = {
    id: 'f-sonerna',
    path: SONERNA_ROOT_PATH,
    addedAt: '2026-01-01T00:00:00.000Z',
  };

  it('1. displays relative folder path (without outer user root) in muted card area on .score-card', () => {
    const julPath = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Staffansvisan.pdf`;
    const dryckPath = `${SONERNA_ROOT_PATH}\\_Dryckesvisor\\Dryckesvisor\\Helan_går!.pdf`;

    const scores = [
      makeScore({ id: 's1', title: 'Staffansvisan', filename: 'Staffansvisan.pdf', filePath: julPath }),
      makeScore({ id: 's2', title: 'Helan går!', filename: 'Helan_går!.pdf', filePath: dryckPath }),
    ];

    const { container } = renderLibraryOnly({ scores, folders: [rootFolder] });

    const staffansCard = findScoreCardByTitle(container, 'Staffansvisan');
    const helanCard = findScoreCardByTitle(container, 'Helan går!');
    expect(staffansCard).not.toBeNull();
    expect(helanCard).not.toBeNull();

    const staffansMeta = getCardBodyNonTitleText(staffansCard!);
    const helanMeta = getCardBodyNonTitleText(helanCard!);

    expect(staffansMeta).toContain('2026-12 julkonsert');
    expect(staffansMeta).not.toContain('C:\\Users\\Test\\Documents\\Noter');
    expect(helanMeta).toMatch(/_Dryckesvisor[\\/]Dryckesvisor/);
    expect(helanMeta).not.toContain('C:\\Users\\Test\\Documents\\Noter');
  });

  it('2. exposes full score.filePath in title tooltip on score card or folder path element', () => {
    const fullPath = `${SONERNA_ROOT_PATH}\\2024-12 Julprojekt\\Scores\\I furuskogen - Peterson-Berger\\I furuskogen - Peterson-Berger.pdf`;
    const score = makeScore({
      id: 's-furuskogen',
      title: 'I furuskogen',
      filename: 'I furuskogen - Peterson-Berger.pdf',
      filePath: fullPath,
    });

    const { container } = renderLibraryOnly({ scores: [score], folders: [rootFolder] });
    const card = findScoreCardByTitle(container, 'I furuskogen');
    expect(card).not.toBeNull();

    expect(getCardTitles(card!)).toContain(fullPath);

    const tooltipAnchor = card!.querySelector('[data-tooltip]') as HTMLElement | null;
    expect(tooltipAnchor).not.toBeNull();
    fireEvent.mouseEnter(tooltipAnchor!);
    expect(screen.getByRole('tooltip').textContent).toContain(fullPath);
    fireEvent.mouseLeave(tooltipAnchor!);
  });

  it('3. typing a folder name into library search input filters matching scores', () => {
    const scores = [
      makeScore({
        id: 's1',
        title: 'Staffansvisan',
        filename: 'Staffansvisan.pdf',
        filePath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Staffansvisan.pdf`,
      }),
      makeScore({
        id: 's2',
        title: 'Helan går!',
        filename: 'Helan_går!.pdf',
        filePath: `${SONERNA_ROOT_PATH}\\_Dryckesvisor\\Dryckesvisor\\Helan_går!.pdf`,
      }),
      makeScore({
        id: 's3',
        title: 'Vårsånger',
        filename: 'Vårsånger.pdf',
        filePath: `${SONERNA_ROOT_PATH}\\2024-09 höstprojekt med vnk\\Vårsånger.pdf`,
      }),
    ];

    const { container } = renderLibraryOnly({ scores, folders: [rootFolder] });
    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');

    fireEvent.change(searchInput, { target: { value: 'julkonsert' } });
    expect(findScoreCardByTitle(container, 'Staffansvisan')).not.toBeNull();
    expect(findScoreCardByTitle(container, 'Helan går!')).toBeNull();
    expect(findScoreCardByTitle(container, 'Vårsånger')).toBeNull();

    fireEvent.change(searchInput, { target: { value: 'Dryckesvisor' } });
    expect(findScoreCardByTitle(container, 'Helan går!')).not.toBeNull();
    expect(findScoreCardByTitle(container, 'Staffansvisan')).toBeNull();
  });

  it('4. multiple linked folders resolve each score against its longest matching LibraryFolder.path', () => {
    const parentFolder: LibraryFolder = {
      id: 'f-parent',
      path: 'C:\\Noter\\Arkiv',
      addedAt: '2026-01-01T00:00:00.000Z',
    };
    const childFolder: LibraryFolder = {
      id: 'f-child',
      path: 'C:\\Noter\\Arkiv\\Sönerna\\Jul2026',
      addedAt: '2026-01-01T00:00:00.000Z',
    };
    const otherFolder: LibraryFolder = {
      id: 'f-other',
      path: 'D:\\Kör\\Vår',
      addedAt: '2026-01-01T00:00:00.000Z',
    };

    const scores = [
      makeScore({
        id: 's-nested',
        title: 'Staffansvisan',
        filePath: 'C:\\Noter\\Arkiv\\Sönerna\\Jul2026\\Staffansvisan.pdf',
      }),
      makeScore({
        id: 's-parent-only',
        title: 'Blandad Visa',
        filePath: 'C:\\Noter\\Arkiv\\Blandat\\Blandad Visa.pdf',
      }),
      makeScore({
        id: 's-other',
        title: 'Vårvisa',
        filePath: 'D:\\Kör\\Vår\\Vårvisa.pdf',
      }),
    ];

    const { container } = renderLibraryOnly({
      scores,
      folders: [parentFolder, childFolder, otherFolder],
    });

    const nestedText = getCardBodyNonTitleText(findScoreCardByTitle(container, 'Staffansvisan')!);
    expect(nestedText).toContain('Jul2026');
    expect(nestedText).not.toContain('Arkiv');

    const parentOnlyText = getCardBodyNonTitleText(findScoreCardByTitle(container, 'Blandad Visa')!);
    expect(parentOnlyText).toContain('Blandat');

    const otherText = getCardBodyNonTitleText(findScoreCardByTitle(container, 'Vårvisa')!);
    expect(otherText).toContain('Vår');
  });

  it('5. root PDF directly inside linked folder displays meaningful folder context and is searchable', () => {
    const rootScore = makeScore({
      id: 's-arrak',
      title: 'Arrak eller död',
      filename: 'Arrak eller död.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\Arrak eller död.pdf`,
    });
    const otherScore = makeScore({
      id: 's-other',
      title: 'Extern Not',
      filename: 'Extern.pdf',
      filePath: 'D:\\Annan\\Extern.pdf',
    });

    const { container } = renderLibraryOnly({
      scores: [rootScore, otherScore],
      folders: [
        rootFolder,
        { id: 'f-other', path: 'D:\\Annan', addedAt: '2026-01-01T00:00:00.000Z' },
      ],
    });

    const arrakCard = findScoreCardByTitle(container, 'Arrak eller död');
    expect(arrakCard).not.toBeNull();
    expect(getCardBodyNonTitleText(arrakCard!)).toContain('Sönerna');

    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');
    fireEvent.change(searchInput, { target: { value: 'Sönerna' } });
    expect(findScoreCardByTitle(container, 'Arrak eller död')).not.toBeNull();
    expect(findScoreCardByTitle(container, 'Extern Not')).toBeNull();
  });
});

describe('Tier 2 — F9: Relative Folder Path Display, Tooltip & Search (Boundaries)', () => {
  const rootFolder: LibraryFolder = {
    id: 'f-sonerna',
    path: SONERNA_ROOT_PATH,
    addedAt: '2026-01-01T00:00:00.000Z',
  };

  it('1. handles Windows case-insensitive matching and avoids false prefix match on sibling folder name', () => {
    const scores = [
      makeScore({
        id: 's-case',
        title: 'Känslig Sökväg',
        filePath: 'c:\\users\\test\\documents\\noter\\sönerna\\2026-12 julkonsert\\Staffansvisan.pdf',
      }),
      makeScore({
        id: 's-sibling',
        title: 'Grannmapp',
        filePath: 'C:\\Users\\Test\\Documents\\Noter\\Sönerna2\\2026-12 julkonsert\\Grannmapp.pdf',
      }),
    ];

    const { container } = renderLibraryOnly({ scores, folders: [rootFolder] });

    const caseCard = findScoreCardByTitle(container, 'Känslig Sökväg')!;
    const caseMeta = getCardBodyNonTitleText(caseCard);
    expect(caseMeta).toContain('2026-12 julkonsert');
    expect(caseMeta.toLowerCase()).not.toContain('c:\\users\\test\\documents\\noter');
    expect(getCardTitles(caseCard)).toContain(scores[0].filePath);

    const siblingCard = findScoreCardByTitle(container, 'Grannmapp')!;
    const siblingMeta = getCardBodyNonTitleText(siblingCard);
    expect(siblingMeta).not.toContain('2\\2026-12 julkonsert');
    expect(siblingMeta).not.toContain('2/2026-12 julkonsert');
  });

  it('2. displays and searches Unicode & NFD decomposed Swedish folder/filenames cleanly', () => {
    const nfdScore = makeScore({
      id: 's-nfd',
      title: 'Brahms Översättning',
      filename: 'Brahms o\u0308versa\u0308ttning.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2024-09 ho\u0308stprojekt med vnk\\Brahms o\u0308versa\u0308ttning.pdf`,
    });
    const otherScore = makeScore({
      id: 's-other',
      title: 'Staffansvisan',
      filePath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Staffansvisan.pdf`,
    });

    const { container } = renderLibraryOnly({
      scores: [nfdScore, otherScore],
      folders: [rootFolder],
    });

    const nfdCard = findScoreCardByTitle(container, 'Brahms Översättning')!;
    expect(getCardBodyNonTitleText(nfdCard)).toMatch(/2024-09 h(ö|o\u0308)stprojekt med vnk/i);

    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');
    fireEvent.change(searchInput, { target: { value: 'höstprojekt' } });

    expect(findScoreCardByTitle(container, 'Brahms Översättning')).not.toBeNull();
    expect(findScoreCardByTitle(container, 'Staffansvisan')).toBeNull();
  });

  it('3. standalone imported PDF outside any linked folder renders cleanly without broken relative path', () => {
    const standalone = makeScore({
      id: 's-standalone',
      title: 'Enskild Not',
      filename: 'Enskild.pdf',
      filePath: 'idb://pdf/abcdef123456/Enskild.pdf',
    });

    const { container } = renderLibraryOnly({
      scores: [standalone],
      folders: [rootFolder],
    });

    const card = findScoreCardByTitle(container, 'Enskild Not');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('Enskild Not');
    expect(card!.textContent).not.toMatch(/undefined|null|NaN/i);
    expect(card!.textContent).not.toMatch(/idb:\/\//i);
    const cardMeta = getCardBodyNonTitleText(card!);
    expect(cardMeta).not.toMatch(/idb:\/\/(?:pdf)?/i);
    expect(cardMeta).not.toContain('abcdef123456');
  });

  it('4. search query with punctuation and regex metacharacters filters safely without throwing', () => {
    const scores = [
      makeScore({
        id: 's1',
        title: 'Psalm 24 --- Wennerberg',
        filename: 'Psalm 24 --- Wennerberg.pdf',
        filePath: `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Psalm 24 --- Wennerberg.pdf`,
      }),
      makeScore({
        id: 's2',
        title: 'Helan går!',
        filename: 'Helan_går!.pdf',
        filePath: `${SONERNA_ROOT_PATH}\\_Dryckesvisor\\Dryckesvisor\\Helan_går!.pdf`,
      }),
      makeScore({
        id: 's3',
        title: 'Vårsång (Glad såsom fågeln)',
        filename: 'Vårsång (Glad såsom fågeln) --- Prins Gustaf.pdf',
        filePath: `${SONERNA_ROOT_PATH}\\2025-04 Valborgskonsert\\Vårsång (Glad såsom fågeln) --- Prins Gustaf.pdf`,
      }),
    ];

    const { container } = renderLibraryOnly({ scores, folders: [rootFolder] });
    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');

    fireEvent.change(searchInput, { target: { value: '---' } });
    expect(findScoreCardByTitle(container, 'Psalm 24 --- Wennerberg')).not.toBeNull();
    expect(findScoreCardByTitle(container, 'Helan går!')).toBeNull();

    fireEvent.change(searchInput, { target: { value: '!' } });
    expect(findScoreCardByTitle(container, 'Helan går!')).not.toBeNull();
    expect(findScoreCardByTitle(container, 'Psalm 24 --- Wennerberg')).toBeNull();

    fireEvent.change(searchInput, { target: { value: '(Glad' } });
    expect(findScoreCardByTitle(container, 'Vårsång (Glad såsom fågeln)')).not.toBeNull();

    fireEvent.change(searchInput, { target: { value: '2025-12' } });
    expect(findScoreCardByTitle(container, 'Psalm 24 --- Wennerberg')).not.toBeNull();
  });

  it('5. clearing search query restores all scores while keeping relative folder path labels intact', () => {
    const scores = [
      makeScore({
        id: 's1',
        title: 'Staffansvisan',
        filePath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Staffansvisan.pdf`,
      }),
      makeScore({
        id: 's2',
        title: 'Helan går!',
        filePath: `${SONERNA_ROOT_PATH}\\_Dryckesvisor\\Dryckesvisor\\Helan_går!.pdf`,
      }),
    ];

    const { container } = renderLibraryOnly({ scores, folders: [rootFolder] });
    const searchInput = screen.getByPlaceholderText('Sök noter eller stämma...');

    fireEvent.change(searchInput, { target: { value: 'julkonsert' } });
    expect(container.querySelectorAll('.score-card').length).toBe(1);

    fireEvent.click(screen.getByLabelText('Rensa sökning'));

    expect(container.querySelectorAll('.score-card').length).toBe(2);
    expect(
      getCardBodyNonTitleText(findScoreCardByTitle(container, 'Staffansvisan')!),
    ).toContain('2026-12 julkonsert');
    expect(
      getCardBodyNonTitleText(findScoreCardByTitle(container, 'Helan går!')!),
    ).toMatch(/_Dryckesvisor[\\/]Dryckesvisor/);
  });
});

// ===========================================================================
// F10: Recursive Folder Playlist Creation & Natural Sort
// ===========================================================================

describe('Tier 1 — F10: Recursive Folder Playlist Creation & Natural Sort', () => {
  it('1. IPC_COMMANDS exports contracted folder-playlist and sync command names', () => {
    const cmdMap = IPC_COMMANDS as Record<string, string>;
    expect(Object.values(cmdMap)).toContain('inspect_playlist_folder');
    expect(Object.values(cmdMap)).toContain('create_setlists_from_folder');
    expect(Object.values(cmdMap)).toContain('sync_setlist_folder');
  });

  it('2. offers "En spellista för hela mappen" vs "En spellista per undermapp" when hasPdfSubfolders is true', async () => {
    const tree = await createSonernaVirtualTree();
    const mock = trackMock(
      installTauriIpcMock({
        tree,
        selectedPlaylistFolderPath: SONERNA_ROOT_PATH,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    const triggerBtn = findFolderPlaylistButton(container);
    expect(triggerBtn, 'Expected folder-playlist button in SetlistView').not.toBeNull();

    await act(async () => {
      fireEvent.click(triggerBtn!);
    });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /En spellista för hela mappen/i }),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: /En spellista per undermapp/i }),
      ).toBeTruthy();
    });

    expect(mock.getCalls('inspect_playlist_folder').length).toBeGreaterThan(0);
  });

  it('3. choosing "En spellista för hela mappen" creates 1 playlist with all recursive PDFs naturally sorted', async () => {
    const tree = await createSonernaVirtualTree();
    const mock = trackMock(
      installTauriIpcMock({
        tree,
        selectedPlaylistFolderPath: SONERNA_ROOT_PATH,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    await triggerCreatePlaylistFromFolder(container, 'single');

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    const state = mock.getState();
    const created = state.setlists[0];
    // createSonernaVirtualTree() contains 20 valid PDFs (18 unique contents + 2 identical-SHA-256 copies at distinct paths)
    expect(created.items.length).toBe(20);

    const scoreById = new Map(state.scores.map((s) => [s.id, s]));
    const orderedFilenames = [...created.items]
      .sort((a, b) => a.position - b.position)
      .map((item) => scoreById.get(item.scoreId)?.filename ?? '');

    expect(orderedFilenames.some((name) => name.endsWith('.mp3') || name.endsWith('.mscz') || name.endsWith('.mscz~'))).toBe(false);

    const idx1 = orderedFilenames.indexOf('4 Songs of Love_ No. 1.pdf');
    const idx2 = orderedFilenames.indexOf('4 Songs of Love_ No. 2.pdf');
    const idx10 = orderedFilenames.indexOf('4 Songs of Love_ No. 10.pdf');
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx1).toBeLessThan(idx2);
    expect(idx2).toBeLessThan(idx10);
  });

  it('4. choosing "En spellista per undermapp" collects nested depth-3/4 PDFs and handles root PDF', async () => {
    const tree = await createSonernaVirtualTree();
    const mock = trackMock(
      installTauriIpcMock({
        tree,
        selectedPlaylistFolderPath: SONERNA_ROOT_PATH,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    await triggerCreatePlaylistFromFolder(container, 'per_subfolder');

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBeGreaterThanOrEqual(9);
    });

    const state = mock.getState();
    const scoreById = new Map(state.scores.map((s) => [s.id, s]));

    const dryck = state.setlists.find((sl) => sl.name === '_Dryckesvisor');
    expect(dryck).toBeDefined();
    expect(dryck!.items.length).toBe(3);

    const julprojekt = state.setlists.find((sl) => sl.name === '2024-12 Julprojekt');
    expect(julprojekt).toBeDefined();
    expect(julprojekt!.items.length).toBe(5);
    const julFilenames = julprojekt!.items.map((i) => scoreById.get(i.scoreId)?.filename ?? '');
    expect(julFilenames).toContain('I furuskogen - Peterson-Berger.pdf');
    expect(julFilenames).toContain('ack ack test.pdf');

    // No broken empty playlist for .mscbackup
    expect(state.setlists.some((sl) => sl.name.includes('.mscbackup'))).toBe(false);
    expect(state.setlists.every((sl) => sl.items.length > 0)).toBe(true);

    // Root PDF Arrak eller död.pdf is included in a dedicated root playlist
    const rootList = state.setlists.find((sl) =>
      sl.items.some((i) => scoreById.get(i.scoreId)?.filename === 'Arrak eller död.pdf'),
    );
    expect(rootList).toBeDefined();
  });

  it('5. creates 1 playlist immediately without prompt when hasPdfSubfolders is false and ignores non-PDFs', async () => {
    const flatFolder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const tree: VirtualTree = {
      rootPath: flatFolder,
      files: new Map<string, Uint8Array>([
        ['Ding Dong! Merrily on High.pdf', await createSamplePdfBytes(2, { seed: 'ding' })],
        ['Psalm 24 --- Wennerberg.pdf', await createSamplePdfBytes(2, { seed: 'psalm' })],
        ['Staffansvisan.pdf', await createSamplePdfBytes(1, { seed: 'staffan' })],
        ['rehearsal.mp3', new TextEncoder().encode('MP3')],
        ['score.mscz', new TextEncoder().encode('MSCZ')],
        ['.mscbackup/.backup.mscz~', new TextEncoder().encode('BACKUP')],
      ]),
    };

    const mock = trackMock(
      installTauriIpcMock({
        tree,
        selectedPlaylistFolderPath: flatFolder,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    expect(screen.queryByRole('button', { name: /En spellista för hela mappen/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /En spellista per undermapp/i })).toBeNull();

    const created = mock.getState().setlists[0];
    expect(created.name).toBe('2026-12 julkonsert');
    expect(created.items.length).toBe(3);
  });
});

describe('Tier 2 — F10: Recursive Folder Playlist Creation & Natural Sort (Boundaries)', () => {
  it('1. folder containing only non-PDF files / .mscbackup yields graceful feedback without empty playlist', async () => {
    const tree = await createSonernaVirtualTree();
    const backupFolder = `${SONERNA_ROOT_PATH}\\2024-12 Julprojekt\\Scores\\.mscbackup`;
    const mock = trackMock(
      installTauriIpcMock({
        tree,
        selectedPlaylistFolderPath: backupFolder,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    const triggerBtn = findFolderPlaylistButton(container);
    expect(triggerBtn, 'Expected folder-playlist button in SetlistView').not.toBeNull();

    await act(async () => {
      fireEvent.click(triggerBtn!);
    });

    await waitFor(() => {
      const statusOrAlert = container.querySelector('[role="status"], [role="alert"]');
      expect(statusOrAlert).not.toBeNull();
    });

    expect(mock.getState().setlists.length).toBe(0);
  });

  it('2. direct subfolder with 0 direct PDFs whose nested child has PDFs is detected as PDF-bearing', async () => {
    const fullTree = await createSonernaVirtualTree();
    const nestedOnlyFiles = new Map<string, Uint8Array>();
    for (const [relPath, bytes] of fullTree.files.entries()) {
      if (relPath.startsWith('_Dryckesvisor/')) {
        nestedOnlyFiles.set(relPath, bytes);
      }
    }
    expect(nestedOnlyFiles.size).toBe(3);

    const mock = trackMock(
      installTauriIpcMock({
        tree: { rootPath: SONERNA_ROOT_PATH, files: nestedOnlyFiles },
        selectedPlaylistFolderPath: SONERNA_ROOT_PATH,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    const triggerBtn = findFolderPlaylistButton(container);
    expect(triggerBtn, 'Expected folder-playlist button inside .setlists-layout').not.toBeNull();

    await act(async () => {
      fireEvent.click(triggerBtn!);
    });

    const perSubfolderBtn = await waitFor(() =>
      screen.getByRole('button', { name: /En spellista per undermapp/i }),
    );
    expect(perSubfolderBtn).toBeTruthy();

    await act(async () => {
      fireEvent.click(perSubfolderBtn);
    });

    await waitFor(() => {
      expect(mock.getState().setlists.some((sl) => sl.name === '_Dryckesvisor')).toBe(true);
    });
    expect(mock.getCalls('inspect_playlist_folder').length).toBeGreaterThan(0);
    expect(mock.getCalls('create_setlists_from_folder').length).toBeGreaterThan(0);

    const navBtn = await waitFor(() => {
      const sidebar = container.querySelector('.setlist-sidebar');
      expect(sidebar).not.toBeNull();
      const match = Array.from(sidebar!.querySelectorAll('.setlist-nav-item')).find((el) =>
        el.textContent?.includes('_Dryckesvisor'),
      );
      expect(match).toBeDefined();
      return match as HTMLButtonElement;
    });

    await act(async () => {
      fireEvent.click(navBtn);
    });

    await waitFor(() => {
      const detail = container.querySelector('.setlist-detail');
      expect(detail).not.toBeNull();
      expect(detail!.querySelector('.setlist-detail-title')?.textContent?.trim()).toBe('_Dryckesvisor');
      const itemTitles = Array.from(detail!.querySelectorAll('.setlist-item-title')).map((el) =>
        el.textContent?.trim(),
      );
      expect(itemTitles).toEqual([
        'Helan går!',
        'Punschen kommer',
        'Så lunka vi så småningom',
      ]);
    });
  });

  it('3. cancelled folder picker dialog leaves existing setlists untouched', async () => {
    const existing: Setlist = {
      id: 'sl-existing',
      name: 'Befintlig konsert',
      createdAt: '2026-01-01T00:00:00.000Z',
      items: [{ scoreId: 's1', position: 0 }],
    };
    const mock = trackMock(
      installTauriIpcMock({
        initialScores: [makeScore({ id: 's1', title: 'Befintligt stycke' })],
        initialSetlists: [existing],
        selectedPlaylistFolderPath: null,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    const triggerBtn = findFolderPlaylistButton(container);
    expect(triggerBtn, 'Expected folder-playlist button in SetlistView').not.toBeNull();

    await act(async () => {
      fireEvent.click(triggerBtn!);
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(mock.getState().setlists).toHaveLength(1);
    expect(mock.getState().setlists[0].name).toBe('Befintlig konsert');
    expect(mock.getState().setlists[0].items).toEqual([{ scoreId: 's1', position: 0 }]);
  });

  it('4. natural filename sorting handles multi-digit numbers (2, 10, 100) and Swedish åäö properly', async () => {
    const folderPath = 'C:\\Users\\Test\\Documents\\Noter\\Sortering';
    const filenames = [
      'Stycke 100.pdf',
      'Stycke 10.pdf',
      'Stycke 2.pdf',
      'Stycke 1.pdf',
      'Överallt.pdf',
      'Änglarna.pdf',
      'Åtta sånger.pdf',
      'Adagio.pdf',
    ];
    const files = new Map<string, Uint8Array>();
    for (const name of filenames) {
      files.set(name, await createSamplePdfBytes(1, { seed: name }));
    }

    const mock = trackMock(
      installTauriIpcMock({
        tree: { rootPath: folderPath, files },
        selectedPlaylistFolderPath: folderPath,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    const state = mock.getState();
    const scoreById = new Map(state.scores.map((s) => [s.id, s]));
    const ordered = [...state.setlists[0].items]
      .sort((a, b) => a.position - b.position)
      .map((item) => scoreById.get(item.scoreId)!.filename);

    const expected = [...filenames].sort(naturalCompare);
    expect(ordered).toEqual(expected);
    expect(ordered.indexOf('Stycke 2.pdf')).toBeLessThan(ordered.indexOf('Stycke 10.pdf'));
    expect(ordered.indexOf('Stycke 10.pdf')).toBeLessThan(ordered.indexOf('Stycke 100.pdf'));
    expect(ordered.indexOf('Adagio.pdf')).toBeLessThan(ordered.indexOf('Åtta sånger.pdf'));
  });

  it('5. root PDFs alongside subfolders are never silently dropped in "En spellista per undermapp"', async () => {
    const folderPath = 'C:\\Users\\Test\\Documents\\Noter\\Blandad';
    const files = new Map<string, Uint8Array>([
      ['Root_A.pdf', await createSamplePdfBytes(1, { seed: 'root-a' })],
      ['Root_B.pdf', await createSamplePdfBytes(1, { seed: 'root-b' })],
      ['Undermapp/Sub_1.pdf', await createSamplePdfBytes(1, { seed: 'sub-1' })],
    ]);

    const mock = trackMock(
      installTauriIpcMock({
        tree: { rootPath: folderPath, files },
        selectedPlaylistFolderPath: folderPath,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container, 'per_subfolder');

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(2);
    });

    const state = mock.getState();
    const scoreById = new Map(state.scores.map((s) => [s.id, s]));
    const allPlaylistFilenames = state.setlists.flatMap((sl) =>
      sl.items.map((item) => scoreById.get(item.scoreId)?.filename ?? ''),
    );

    expect(allPlaylistFilenames).toContain('Root_A.pdf');
    expect(allPlaylistFilenames).toContain('Root_B.pdf');
    expect(allPlaylistFilenames).toContain('Sub_1.pdf');
  });
});

// ===========================================================================
// F11: Auto-Import, Path/SHA-256 Matching & Folder Sync
// ===========================================================================

describe('Tier 1 — F11: Auto-Import, Path/SHA-256 Matching & Folder Sync', () => {
  it('1. creating playlist from folder auto-imports missing PDFs into library scores', async () => {
    const tree = await createSonernaVirtualTree();
    const targetFolder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const mock = trackMock(
      installTauriIpcMock({
        tree,
        initialScores: [],
        selectedPlaylistFolderPath: targetFolder,
      }),
    );

    const { container } = await renderAppReady();
    expect(mock.getState().scores.length).toBe(0);

    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
      expect(mock.getState().scores.length).toBe(3);
    });

    const scoresTab = screen.getByRole('tab', { name: /Bibliotek/i });
    await act(async () => {
      fireEvent.click(scoresTab);
    });

    await waitFor(() => {
      expect(container.querySelectorAll('.score-card').length).toBe(3);
    });
  });

  it('2. existing scores matched by filePath retain existing annotations, savedBpm, and savedPitch', async () => {
    const tree = await createSonernaVirtualTree();
    const targetFolder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const dingPath = `${targetFolder}\\Ding Dong! Merrily on High.pdf`;
    const dingBytes = tree.files.get('2026-12 julkonsert/Ding Dong! Merrily on High.pdf')!;

    const existingScore = makeScore({
      id: 'existing-ding',
      filePath: dingPath,
      filename: 'Ding Dong! Merrily on High.pdf',
      sha256: sha256HexSync(dingBytes),
      title: 'Ding Dong! Merrily on High',
      savedBpm: 112,
      savedTimeSignature: '3/4',
      savedPitch: { midiNotes: [60, 64, 67] },
    });

    const existingAnn: PageAnnotations = {
      scoreId: 'existing-ding',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'text',
          id: 'txt-1',
          layerId: 'default',
          position: { x: 0.2, y: 0.2 },
          text: 'Andas här',
          fontSize: 0.03,
          color: '#d64545',
        },
      ],
      updatedAt: '2026-11-01T10:00:00.000Z',
    };

    const mock = trackMock(
      installTauriIpcMock({
        tree,
        initialScores: [existingScore],
        initialAnnotations: [existingAnn],
        selectedPlaylistFolderPath: targetFolder,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    const state = mock.getState();
    const dingRecords = state.scores.filter((s) => s.filePath === dingPath);
    expect(dingRecords.length).toBe(1);
    expect(dingRecords[0].id).toBe('existing-ding');
    expect(dingRecords[0].savedBpm).toBe(112);
    expect(dingRecords[0].savedTimeSignature).toBe('3/4');
    expect(dingRecords[0].savedPitch).toEqual({ midiNotes: [60, 64, 67] });

    const restoredAnns = await tauriApi.getScoreAnnotations('existing-ding');
    expect(restoredAnns.length).toBe(1);
    expect(restoredAnns[0].items[0].id).toBe('txt-1');
  });

  it('3. moved/missing-on-disk existing score matched by SHA-256 retains annotations, savedBpm, and savedPitch', async () => {
    const tree = await createSonernaVirtualTree();
    const newFolder = `${SONERNA_ROOT_PATH}\\2025-04 Valborgskonsert`;
    const newFilename = 'Vårsång (Glad såsom fågeln) --- Prins Gustaf.pdf';
    const newBytes = tree.files.get(`2025-04 Valborgskonsert/${newFilename}`)!;
    const sharedSha = sha256HexSync(newBytes);

    const movedOldScore = makeScore({
      id: 'moved-varsang',
      filePath: 'C:\\GammalMapp\\Glad såsom fågeln_Vårsång.pdf',
      filename: 'Glad såsom fågeln_Vårsång.pdf',
      sha256: sharedSha,
      title: 'Glad såsom fågeln',
      savedBpm: 96,
      savedPitch: { midiNotes: [55, 59, 62] },
    });

    const oldAnn: PageAnnotations = {
      scoreId: 'moved-varsang',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stamp',
          id: 'st-moved-1',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.4, y: 0.5 },
          scale: 1,
          color: '#d64545',
        },
      ],
      updatedAt: '2026-10-01T10:00:00.000Z',
    };

    const mock = trackMock(
      installTauriIpcMock({
        tree,
        initialScores: [movedOldScore],
        initialAnnotations: [oldAnn],
        selectedPlaylistFolderPath: newFolder,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    const state = mock.getState();
    const linkedScore = state.scores.find((s) => s.id === 'moved-varsang');
    expect(linkedScore).toBeDefined();
    expect(linkedScore!.filePath).toBe(`${newFolder}\\${newFilename}`);
    expect(linkedScore!.savedBpm).toBe(96);
    expect(linkedScore!.savedPitch).toEqual({ midiNotes: [55, 59, 62] });
    expect(state.setlists[0].items.some((i) => i.scoreId === 'moved-varsang')).toBe(true);

    const anns = await tauriApi.getScoreAnnotations('moved-varsang');
    expect(anns.length).toBe(1);
    expect(anns[0].items[0].id).toBe('st-moved-1');
  });

  it('4. setlist persists sourceFolderPath, folderSyncMode, and lastSyncedAt across IPC and backup v1 round-trip', async () => {
    const tree = await createSonernaVirtualTree();
    const targetFolder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const mock = trackMock(
      installTauriIpcMock({
        tree,
        selectedPlaylistFolderPath: targetFolder,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    const createdMeta = getSetlistSyncMeta(mock.getState().setlists[0]);
    expect(createdMeta.sourceFolderPath).toBe(targetFolder);
    expect(createdMeta.folderSyncMode).toBe('single');
    expect(typeof createdMeta.lastSyncedAt).toBe('string');
    expect((createdMeta.lastSyncedAt ?? '').length).toBeGreaterThan(0);

    const backupJson = await tauriApi.exportBackupJson();
    const parsed = JSON.parse(backupJson) as {
      setlists: Array<{
        name: string;
        sourceFolderPath?: string | null;
        folderSyncMode?: string | null;
        lastSyncedAt?: string | null;
      }>;
    };
    expect(parsed.setlists[0].sourceFolderPath).toBe(targetFolder);
    expect(parsed.setlists[0].folderSyncMode).toBe('single');
    expect(parsed.setlists[0].lastSyncedAt).toBe(createdMeta.lastSyncedAt);

    await tauriApi.deleteSetlist(mock.getState().setlists[0].id);
    expect((await tauriApi.listSetlists()).length).toBe(0);

    await tauriApi.importBackupJson(backupJson);
    const restoredSetlists = await tauriApi.listSetlists();
    expect(restoredSetlists.length).toBe(1);

    const restoredMeta = getSetlistSyncMeta(restoredSetlists[0]);
    expect(restoredMeta.sourceFolderPath).toBe(targetFolder);
    expect(restoredMeta.folderSyncMode).toBe('single');
    expect(restoredMeta.lastSyncedAt).toBe(createdMeta.lastSyncedAt);
  });

  it('5. clicking "Synka mapp" appends only new naturally-sorted PDFs at the end and preserves custom order', async () => {
    const targetFolder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const pdfA = await createSamplePdfBytes(1, { seed: 'a' });
    const pdfB = await createSamplePdfBytes(1, { seed: 'b' });
    const pdfC = await createSamplePdfBytes(1, { seed: 'c' });

    const scoreA = makeScore({
      id: 's-a',
      filename: 'Alpha.pdf',
      title: 'Alpha',
      filePath: `${targetFolder}\\Alpha.pdf`,
      sha256: sha256HexSync(pdfA),
    });
    const scoreB = makeScore({
      id: 's-b',
      filename: 'Beta.pdf',
      title: 'Beta',
      filePath: `${targetFolder}\\Beta.pdf`,
      sha256: sha256HexSync(pdfB),
    });
    const scoreC = makeScore({
      id: 's-c',
      filename: 'Gamma.pdf',
      title: 'Gamma',
      filePath: `${targetFolder}\\Gamma.pdf`,
      sha256: sha256HexSync(pdfC),
    });

    const linkedSetlist: FolderLinkedSetlist = {
      id: 'sl-sync-1',
      name: '2026-12 julkonsert',
      createdAt: '2026-11-20T10:00:00.000Z',
      items: [
        { scoreId: 's-a', position: 0 },
        { scoreId: 's-b', position: 1 },
        { scoreId: 's-c', position: 2 },
      ],
      sourceFolderPath: targetFolder,
      folderSyncMode: 'single',
      lastSyncedAt: '2026-11-20T10:00:00.000Z',
    };

    const mock = trackMock(
      installTauriIpcMock({
        virtualFiles: {
          [scoreA.filePath]: pdfA,
          [scoreB.filePath]: pdfB,
          [scoreC.filePath]: pdfC,
        },
        initialScores: [scoreA, scoreB, scoreC],
        initialSetlists: [linkedSetlist],
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    // Manually reorder: move Gamma up twice -> [Gamma, Alpha, Beta]
    const moveUpButtons = () => screen.getAllByLabelText('Flytta upp');
    await act(async () => {
      fireEvent.click(moveUpButtons()[2]);
    });
    await act(async () => {
      fireEvent.click(moveUpButtons()[1]);
    });

    expect(mock.getState().setlists[0].items.map((i) => i.scoreId)).toEqual([
      's-c',
      's-a',
      's-b',
    ]);

    // Add 2 new PDFs to the folder on disk
    const pdfNew10 = await createSamplePdfBytes(1, { seed: 'new-10' });
    const pdfNew2 = await createSamplePdfBytes(1, { seed: 'new-2' });
    mock.addFile(`${targetFolder}\\Bonus 10.pdf`, pdfNew10);
    mock.addFile(`${targetFolder}\\Bonus 2.pdf`, pdfNew2);

    const syncBtn = findSyncFolderButton(container);
    expect(syncBtn, 'Expected "Synka mapp" button for folder-linked setlist').not.toBeNull();

    await act(async () => {
      fireEvent.click(syncBtn!);
    });

    await waitFor(() => {
      expect(mock.getState().setlists[0].items.length).toBe(5);
    });

    const state = mock.getState();
    const scoreById = new Map(state.scores.map((s) => [s.id, s]));
    const syncedNames = [...state.setlists[0].items]
      .sort((a, b) => a.position - b.position)
      .map((item) => scoreById.get(item.scoreId)!.filename);

    expect(syncedNames).toEqual([
      'Gamma.pdf',
      'Alpha.pdf',
      'Beta.pdf',
      'Bonus 2.pdf',
      'Bonus 10.pdf',
    ]);
  });
});

describe('Tier 2 — F11: Auto-Import, Path/SHA-256 Matching & Folder Sync (Boundaries)', () => {
  it('1. duplicate SHA-256 at two distinct existing disk paths does not steal annotations from the other path', async () => {
    const tree = await createSonernaVirtualTree();
    const path2025 = `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Psalm 24 --- Wennerberg.pdf`;
    const path2026 = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Psalm 24 --- Wennerberg.pdf`;
    const sharedBytes = tree.files.get('2025-12 julkonsert/Psalm 24 --- Wennerberg.pdf')!;

    const score2025 = makeScore({
      id: 'psalm-2025',
      filePath: path2025,
      filename: 'Psalm 24 --- Wennerberg.pdf',
      sha256: sha256HexSync(sharedBytes),
      title: 'Psalm 24 --- Wennerberg',
      savedBpm: 72,
    });
    const ann2025: PageAnnotations = {
      scoreId: 'psalm-2025',
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'text',
          id: 'txt-2025',
          layerId: 'default',
          position: { x: 0.3, y: 0.3 },
          text: 'Jul 2025 notering',
          fontSize: 0.03,
          color: '#d64545',
        },
      ],
      updatedAt: '2025-12-15T10:00:00.000Z',
    };

    const mock = trackMock(
      installTauriIpcMock({
        tree,
        initialScores: [score2025],
        initialAnnotations: [ann2025],
        selectedPlaylistFolderPath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`,
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);
    await triggerCreatePlaylistFromFolder(container);

    await waitFor(() => {
      expect(mock.getState().setlists.length).toBe(1);
    });

    const state = mock.getState();
    const kept2025 = state.scores.find((s) => s.id === 'psalm-2025');
    expect(kept2025).toBeDefined();
    expect(kept2025!.filePath).toBe(path2025);
    expect(kept2025!.savedBpm).toBe(72);

    const created2026 = state.scores.find((s) => s.filePath === path2026);
    expect(created2026).toBeDefined();
    expect(created2026!.id).not.toBe('psalm-2025');

    const anns2025 = await tauriApi.getScoreAnnotations('psalm-2025');
    expect(anns2025.length).toBe(1);
    expect(anns2025[0].items[0].id).toBe('txt-2025');
  });

  it('2. "Synka mapp" when no new PDFs exist preserves custom order without duplicates', async () => {
    const folder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const pdf1 = await createSamplePdfBytes(1, { seed: 'one' });
    const pdf2 = await createSamplePdfBytes(1, { seed: 'two' });

    const s1 = makeScore({
      id: 's-1',
      filename: 'Ett.pdf',
      title: 'Ett',
      filePath: `${folder}\\Ett.pdf`,
      sha256: sha256HexSync(pdf1),
    });
    const s2 = makeScore({
      id: 's-2',
      filename: 'Två.pdf',
      title: 'Två',
      filePath: `${folder}\\Två.pdf`,
      sha256: sha256HexSync(pdf2),
    });

    const linked: FolderLinkedSetlist = {
      id: 'sl-noop',
      name: '2026-12 julkonsert',
      createdAt: '2026-11-20T10:00:00.000Z',
      items: [
        { scoreId: 's-2', position: 0 },
        { scoreId: 's-1', position: 1 },
      ],
      sourceFolderPath: folder,
      folderSyncMode: 'single',
      lastSyncedAt: '2026-11-20T10:00:00.000Z',
    };

    const mock = trackMock(
      installTauriIpcMock({
        virtualFiles: {
          [s1.filePath]: pdf1,
          [s2.filePath]: pdf2,
        },
        initialScores: [s1, s2],
        initialSetlists: [linked],
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    const syncBtn = findSyncFolderButton(container);
    expect(syncBtn, 'Expected "Synka mapp" button for folder-linked setlist').not.toBeNull();

    await act(async () => {
      fireEvent.click(syncBtn!);
    });

    await waitFor(() => {
      expect(mock.getCalls('sync_setlist_folder').length).toBe(1);
    });

    const items = mock.getState().setlists[0].items;
    expect(items.map((i) => i.scoreId)).toEqual(['s-2', 's-1']);
  });

  it('3. "Synka mapp" after manual reorder AND song removal appends new songs at end without resetting order', async () => {
    const folder = `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`;
    const pdfA = await createSamplePdfBytes(1, { seed: 'ra' });
    const pdfB = await createSamplePdfBytes(1, { seed: 'rb' });
    const pdfC = await createSamplePdfBytes(1, { seed: 'rc' });
    const pdfD = await createSamplePdfBytes(1, { seed: 'rd' });

    const sA = makeScore({
      id: 's-a',
      filename: 'A_Visa.pdf',
      title: 'A Visa',
      filePath: `${folder}\\A_Visa.pdf`,
      sha256: sha256HexSync(pdfA),
    });
    const sB = makeScore({
      id: 's-b',
      filename: 'B_Visa.pdf',
      title: 'B Visa',
      filePath: `${folder}\\B_Visa.pdf`,
      sha256: sha256HexSync(pdfB),
    });
    const sC = makeScore({
      id: 's-c',
      filename: 'C_Visa.pdf',
      title: 'C Visa',
      filePath: `${folder}\\C_Visa.pdf`,
      sha256: sha256HexSync(pdfC),
    });

    const linked: FolderLinkedSetlist = {
      id: 'sl-reorder-remove',
      name: '2026-12 julkonsert',
      createdAt: '2026-11-20T10:00:00.000Z',
      items: [
        { scoreId: 's-a', position: 0 },
        { scoreId: 's-b', position: 1 },
        { scoreId: 's-c', position: 2 },
      ],
      sourceFolderPath: folder,
      folderSyncMode: 'single',
      lastSyncedAt: '2026-11-20T10:00:00.000Z',
    };

    const mock = trackMock(
      installTauriIpcMock({
        virtualFiles: {
          [sA.filePath]: pdfA,
          [sB.filePath]: pdfB,
          [sC.filePath]: pdfC,
        },
        initialScores: [sA, sB, sC],
        initialSetlists: [linked],
      }),
    );

    const { container } = await renderAppReady();
    await openSetlistsTab(container);

    // Move C up twice -> [C, A, B], then remove B -> [C, A]
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Flytta upp')[2]);
    });
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Flytta upp')[1]);
    });
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Ta bort från spellista')[2]);
    });

    expect(mock.getState().setlists[0].items.map((i) => i.scoreId)).toEqual(['s-c', 's-a']);

    mock.addFile(`${folder}\\D_Ny_Visa.pdf`, pdfD);

    const syncBtn = findSyncFolderButton(container);
    expect(syncBtn, 'Expected "Synka mapp" button for folder-linked setlist').not.toBeNull();

    await act(async () => {
      fireEvent.click(syncBtn!);
    });

    await waitFor(() => {
      expect(mock.getState().setlists[0].items.length).toBeGreaterThanOrEqual(3);
    });

    const orderedIds = [...mock.getState().setlists[0].items]
      .sort((a, b) => a.position - b.position)
      .map((i) => i.scoreId);
    const newScore = mock.getState().scores.find((s) => s.filename === 'D_Ny_Visa.pdf');
    expect(newScore).toBeDefined();

    // User's custom order [C, A] MUST remain at the front, and new song D appended after
    expect(orderedIds.slice(0, 2)).toEqual(['s-c', 's-a']);
    expect(orderedIds.slice(2)).toContain(newScore!.id);
  });

  it('4. manual legacy setlists without sourceFolderPath hide "Synka mapp" and still support edit/reorder', async () => {
    const s1 = makeScore({ id: 's1', title: 'Stycke Ett' });
    const s2 = makeScore({ id: 's2', title: 'Stycke Två' });
    const manualSetlist: Setlist = {
      id: 'sl-manual',
      name: 'Manuell lista',
      createdAt: '2026-10-01T00:00:00.000Z',
      items: [
        { scoreId: 's1', position: 0 },
        { scoreId: 's2', position: 1 },
      ],
    };

    const mock = trackMock(
      installTauriIpcMock({
        initialScores: [s1, s2],
        initialSetlists: [manualSetlist],
      }),
    );

    const { container } = render(
      <I18nProvider language="sv">
        <SetlistView
          setlists={[manualSetlist]}
          scores={[s1, s2]}
          settings={DEFAULT_APP_SETTINGS}
          onSetlistsChange={vi.fn()}
          onOpenSetlist={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(findSyncFolderButton(container)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Flytta ner')[0]);
    });

    expect(mock.getState().setlists[0].items.map((i) => i.scoreId)).toEqual(['s2', 's1']);
  });

  it('5. legacy backup v1 missing folder-link fields imports cleanly alongside folder-linked setlists', async () => {
    const pdf1 = await createSamplePdfBytes(1, { seed: 'b1' });
    const pdf2 = await createSamplePdfBytes(1, { seed: 'b2' });
    const sha1 = sha256HexSync(pdf1);
    const sha2 = sha256HexSync(pdf2);

    const s1 = makeScore({
      id: 's1',
      filename: 'Legacy.pdf',
      title: 'Legacy',
      filePath: `${SONERNA_ROOT_PATH}\\Legacy.pdf`,
      sha256: sha1,
    });
    const s2 = makeScore({
      id: 's2',
      filename: 'Linked.pdf',
      title: 'Linked',
      filePath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Linked.pdf`,
      sha256: sha2,
    });

    trackMock(
      installTauriIpcMock({
        initialScores: [s1, s2],
        initialSetlists: [],
      }),
    );

    const backupPayload = {
      version: 1,
      exportedAt: '2026-12-01T12:00:00.000Z',
      settings: DEFAULT_APP_SETTINGS,
      scores: [
        {
          sha256: sha1,
          filename: 'Legacy.pdf',
          title: 'Legacy',
          pageCount: 1,
          lastPage: 1,
          lastOpenedAt: null,
          favorite: false,
          tags: [],
          crop: null,
          savedBpm: null,
          savedTimeSignature: null,
          savedPitch: null,
          bookmarks: [],
          annotations: [],
        },
        {
          sha256: sha2,
          filename: 'Linked.pdf',
          title: 'Linked',
          pageCount: 1,
          lastPage: 1,
          lastOpenedAt: null,
          favorite: false,
          tags: [],
          crop: null,
          savedBpm: null,
          savedTimeSignature: null,
          savedPitch: null,
          bookmarks: [],
          annotations: [],
        },
      ],
      setlists: [
        {
          id: 'legacy-sl',
          name: 'Manuell Backup',
          createdAt: '2026-05-01T00:00:00.000Z',
          items: [{ sha256: sha1, filename: 'Legacy.pdf', position: 0 }],
        },
        {
          id: 'linked-sl',
          name: '2026-12 julkonsert',
          createdAt: '2026-11-25T00:00:00.000Z',
          sourceFolderPath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert`,
          folderSyncMode: 'single',
          lastSyncedAt: '2026-11-25T18:00:00.000Z',
          items: [{ sha256: sha2, filename: 'Linked.pdf', position: 0 }],
        },
      ],
    };

    await tauriApi.importBackupJson(JSON.stringify(backupPayload));

    const imported = await tauriApi.listSetlists();
    expect(imported.length).toBe(2);

    const legacyImported = imported.find((s) => s.name === 'Manuell Backup');
    const linkedImported = imported.find((s) => s.name === '2026-12 julkonsert');
    expect(legacyImported).toBeDefined();
    expect(linkedImported).toBeDefined();

    const legacyMeta = getSetlistSyncMeta(legacyImported!);
    expect(legacyMeta.sourceFolderPath ?? null).toBeNull();

    const linkedMeta = getSetlistSyncMeta(linkedImported!);
    expect(linkedMeta.sourceFolderPath).toBe(`${SONERNA_ROOT_PATH}\\2026-12 julkonsert`);
    expect(linkedMeta.folderSyncMode).toBe('single');
    expect(linkedMeta.lastSyncedAt).toBe('2026-11-25T18:00:00.000Z');
  });
});

describe('Library & Setlists Sort/Filter + Navigation Persistence E2E', () => {
  it('supports sorting and multi-filtering in Bibliotek and inside a selected setlist (disabling ↑/↓ with tooltip)', async () => {
    const pdfA = await createSamplePdfBytes(2, { title: 'Aftonbön', seed: 'afton' });
    const pdfB = await createSamplePdfBytes(6, { title: 'Bröllopsmarsch', seed: 'brollop' });
    const pdfC = await createSamplePdfBytes(4, { title: 'Choral Prelude', seed: 'choral' });

    const scoreA = makeScore({
      id: 'sf-a',
      title: 'Aftonbön',
      filename: 'Aftonbon.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Aftonbon.pdf`,
      sha256: sha256HexSync(pdfA),
      pageCount: 2,
      favorite: true,
      tags: ['Bas', 'Jul'],
      savedBpm: 72,
      savedPitch: { midiNotes: [55] },
      lastOpenedAt: '2026-12-01T10:00:00.000Z',
    });
    const scoreB = makeScore({
      id: 'sf-b',
      title: 'Bröllopsmarsch',
      filename: 'Brollopsmarsch.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2026-04 vårkonsert\\Brollopsmarsch.pdf`,
      sha256: sha256HexSync(pdfB),
      pageCount: 6,
      favorite: true,
      tags: ['Tenor'],
      savedBpm: 120,
      savedPitch: null,
      lastOpenedAt: null,
    });
    const scoreC = makeScore({
      id: 'sf-c',
      title: 'Choral Prelude',
      filename: 'Choral.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Choral.pdf`,
      sha256: sha256HexSync(pdfC),
      pageCount: 4,
      favorite: false,
      tags: ['Bas'],
      savedBpm: null,
      savedPitch: { midiNotes: [52] },
      lastOpenedAt: '2026-12-03T10:00:00.000Z',
    });

    const setlists: Setlist[] = [
      {
        id: 'sl-konsert',
        name: 'Vinterkonsert',
        createdAt: '2026-12-01T00:00:00.000Z',
        items: [
          { scoreId: scoreC.id, position: 0 },
          { scoreId: scoreA.id, position: 1 },
          { scoreId: scoreB.id, position: 2 },
        ],
      },
      {
        id: 'sl-tom',
        name: 'Tom lista',
        createdAt: '2026-12-02T00:00:00.000Z',
        items: [],
      },
    ];

    const files = new Map<string, Uint8Array>([
      ['2025-12 julkonsert/Aftonbon.pdf', pdfA],
      ['2026-04 vårkonsert/Brollopsmarsch.pdf', pdfB],
      ['2025-12 julkonsert/Choral.pdf', pdfC],
    ]);

    trackMock(
      installTauriIpcMock({
        tree: { rootPath: SONERNA_ROOT_PATH, files, nonPdfFiles: [] },
        initialScores: [scoreA, scoreB, scoreC],
        initialFolders: [
          { id: 'f-root', path: SONERNA_ROOT_PATH, addedAt: '2026-12-01T00:00:00.000Z' },
        ],
        initialSetlists: setlists,
      }),
    );

    const { container } = await renderAppReady({ pageCount: 2 });

    const libraryControls = container.querySelector('.library-controls')!;
    const cardTitles = () =>
      Array.from(container.querySelectorAll('.score-card-title')).map((el) => el.textContent);

    // Default sort is title asc
    expect(cardTitles()).toEqual(['Aftonbön', 'Bröllopsmarsch', 'Choral Prelude']);

    // Sort by pages descending
    const libSortBtn = libraryControls.querySelectorAll('.sort-filter-btn')[0];
    fireEvent.click(libSortBtn);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Sidantal' }));
    fireEvent.click(libraryControls.querySelector('.sort-filter-dir-btn')!);
    expect(cardTitles()).toEqual(['Bröllopsmarsch', 'Choral Prelude', 'Aftonbön']);

    // Multi-filter in Bibliotek: Favoriter + Har startton -> only Aftonbön matches
    const libFilterBtn = libraryControls.querySelectorAll('.sort-filter-btn')[1];
    fireEvent.click(libFilterBtn);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Favoriter' }));
    expect(cardTitles()).toEqual(['Bröllopsmarsch', 'Aftonbön']);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Har startton' }));
    expect(cardTitles()).toEqual(['Aftonbön']);

    // Clear filters restores all 3 scores
    fireEvent.click(libraryControls.querySelector('.sort-filter-clear-btn')!);
    expect(cardTitles()).toEqual(['Bröllopsmarsch', 'Choral Prelude', 'Aftonbön']);

    // Switch to Spellistor tab and verify setlist detail sort/filter + disabled ↑/↓ tooltip
    await openSetlistsTab(container);
    const detail = container.querySelector('.setlist-detail')!;
    const setlistItemTitles = () =>
      Array.from(detail.querySelectorAll('.setlist-item-title')).map((el) => el.textContent);

    expect(setlistItemTitles()).toEqual(['Choral Prelude', 'Aftonbön', 'Bröllopsmarsch']);

    // Sort setlist items by title -> Aftonbön, Bröllopsmarsch, Choral Prelude
    const detailSortBtn = detail.querySelectorAll('.sort-filter-btn')[0];
    fireEvent.click(detailSortBtn);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Titel' }));
    expect(setlistItemTitles()).toEqual(['Aftonbön', 'Bröllopsmarsch', 'Choral Prelude']);

    // Verify ↑/↓ buttons are disabled and hovering shows reorderDisabledTooltip
    const moveUpBtns = screen.getAllByLabelText('Flytta upp') as HTMLButtonElement[];
    const moveDownBtns = screen.getAllByLabelText('Flytta ner') as HTMLButtonElement[];
    expect(moveUpBtns.every((b) => b.disabled)).toBe(true);
    expect(moveDownBtns.every((b) => b.disabled)).toBe(true);

    const disabledAnchor = moveUpBtns[0].closest('[data-tooltip]') as HTMLElement;
    fireEvent.mouseEnter(disabledAnchor);
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Ändra ordning är inaktiverat medan sortering eller filtrering är aktiv.',
    );
    fireEvent.mouseLeave(disabledAnchor);

    // Filter setlist items by Favoriter + Har tempo -> Aftonbön and Bröllopsmarsch, then + tag Bas -> Aftonbön
    const detailFilterBtn = detail.querySelectorAll('.sort-filter-btn')[1];
    fireEvent.click(detailFilterBtn);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Favoriter' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Har tempo' }));
    expect(setlistItemTitles()).toEqual(['Aftonbön', 'Bröllopsmarsch']);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Bas' }));
    expect(setlistItemTitles()).toEqual(['Aftonbön']);

    // Clear setlist filters and restore Spellistans ordning -> ↑/↓ enabled again
    fireEvent.click(detail.querySelector('.sort-filter-clear-btn')!);
    fireEvent.click(detailSortBtn);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Spellistans ordning' }));
    expect(setlistItemTitles()).toEqual(['Choral Prelude', 'Aftonbön', 'Bröllopsmarsch']);
    expect((screen.getAllByLabelText('Flytta upp')[1] as HTMLButtonElement).disabled).toBe(false);
  });

  it('opening a score from a selected setlist in Spellistor and clicking Tillbaka returns to Spellistor with that setlist still selected', async () => {
    const pdf1 = await createSamplePdfBytes(2, { title: 'Första Sången', seed: 'sl-nav-1' });
    const pdf2 = await createSamplePdfBytes(2, { title: 'Andra Sången', seed: 'sl-nav-2' });

    const score1 = makeScore({
      id: 'nav-s1',
      title: 'Första Sången',
      filename: 'Forsta.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Forsta.pdf`,
      sha256: sha256HexSync(pdf1),
      pageCount: 2,
    });
    const score2 = makeScore({
      id: 'nav-s2',
      title: 'Andra Sången',
      filename: 'Andra.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2026-12 julkonsert\\Andra.pdf`,
      sha256: sha256HexSync(pdf2),
      pageCount: 2,
    });

    const setlists: Setlist[] = [
      {
        id: 'sl-first',
        name: 'Första Listan',
        createdAt: '2026-12-01T00:00:00.000Z',
        items: [{ scoreId: score1.id, position: 0 }],
      },
      {
        id: 'sl-target',
        name: 'Julkonsert 2026',
        createdAt: '2026-12-02T00:00:00.000Z',
        items: [{ scoreId: score2.id, position: 0 }],
      },
    ];

    const files = new Map<string, Uint8Array>([
      ['2025-12 julkonsert/Forsta.pdf', pdf1],
      ['2026-12 julkonsert/Andra.pdf', pdf2],
    ]);

    trackMock(
      installTauriIpcMock({
        tree: { rootPath: SONERNA_ROOT_PATH, files, nonPdfFiles: [] },
        initialScores: [score1, score2],
        initialSetlists: setlists,
      }),
    );

    const { container } = await renderAppReady({ pageCount: 2 });
    await openSetlistsTab(container);

    // Select the second setlist ('Julkonsert 2026')
    fireEvent.click(screen.getByText('Julkonsert 2026', { selector: '.setlist-nav-item span' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Julkonsert 2026' })).toBeTruthy();
    });

    // Click the piece inside the selected setlist to open the reader
    fireEvent.click(screen.getByText('Andra Sången', { selector: '.setlist-item-title' }));
    await waitFor(() => {
      expect(container.querySelector('.reader-stage')).not.toBeNull();
    });

    // Tap stage to show HUD, then click Tillbaka
    const stage = container.querySelector('.reader-stage') as HTMLElement;
    fireEvent.pointerDown(stage, { pointerId: 1, pointerType: 'touch', clientX: 400, clientY: 500, isPrimary: true });
    fireEvent.pointerUp(stage, { pointerId: 1, pointerType: 'touch', clientX: 400, clientY: 500, isPrimary: true });

    await waitFor(() => {
      expect(screen.getByLabelText('Tillbaka')).toBeTruthy();
    });
    fireEvent.click(screen.getByLabelText('Tillbaka'));

    await waitFor(() => {
      expect(container.querySelector('.setlists-layout')).not.toBeNull();
    });
    expect(screen.getByRole('tab', { name: /Spellistor/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Julkonsert 2026' })).toBeTruthy();
    expect(screen.getByText('Andra Sången', { selector: '.setlist-item-title' })).toBeTruthy();
  });

  it('persists librarySort, libraryFilters, searchQuery, setlistSort, setlistFilters, setlistItemSort, activeTab, and selectedSetlistId across <App /> unmount and remount', async () => {
    const pdfA = await createSamplePdfBytes(2, { title: 'Alfa', seed: 'r5-a' });
    const pdfB = await createSamplePdfBytes(8, { title: 'Beta', seed: 'r5-b' });
    const pdfC = await createSamplePdfBytes(4, { title: 'Gamma', seed: 'r5-c' });

    const scoreA = makeScore({
      id: 'r5-s1',
      title: 'Alfa',
      filename: 'Alfa.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Alfa.pdf`,
      sha256: sha256HexSync(pdfA),
      pageCount: 2,
      favorite: true,
      tags: ['Bas'],
      savedBpm: 76,
    });
    const scoreB = makeScore({
      id: 'r5-s2',
      title: 'Beta',
      filename: 'Beta.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2026-04 vårkonsert\\Beta.pdf`,
      sha256: sha256HexSync(pdfB),
      pageCount: 8,
      favorite: true,
      tags: ['Bas'],
      savedBpm: 128,
    });
    const scoreC = makeScore({
      id: 'r5-s3',
      title: 'Gamma',
      filename: 'Gamma.pdf',
      filePath: `${SONERNA_ROOT_PATH}\\2025-12 julkonsert\\Gamma.pdf`,
      sha256: sha256HexSync(pdfC),
      pageCount: 4,
      favorite: false,
      tags: ['Tenor'],
      savedBpm: 92,
    });

    const setlists: Setlist[] = [
      {
        id: 'sl-alpha',
        name: 'Alpha Lista',
        createdAt: '2026-12-01T00:00:00.000Z',
        items: [{ scoreId: scoreA.id, position: 0 }],
      },
      {
        id: 'sl-beta',
        name: 'Beta Konsert',
        createdAt: '2026-12-02T00:00:00.000Z',
        items: [
          { scoreId: scoreC.id, position: 0 },
          { scoreId: scoreA.id, position: 1 },
          { scoreId: scoreB.id, position: 2 },
        ],
      },
    ];

    const files = new Map<string, Uint8Array>([
      ['2025-12 julkonsert/Alfa.pdf', pdfA],
      ['2026-04 vårkonsert/Beta.pdf', pdfB],
      ['2025-12 julkonsert/Gamma.pdf', pdfC],
    ]);

    const mock = trackMock(
      installTauriIpcMock({
        tree: { rootPath: SONERNA_ROOT_PATH, files },
        initialScores: [scoreA, scoreB, scoreC],
        initialSetlists: setlists,
      }),
    );

    const first = await renderAppReady({ pageCount: 2 });

    // Customize Bibliotek sort, filter, and searchQuery
    const libControls = first.container.querySelector('.library-controls')!;
    fireEvent.click(libControls.querySelectorAll('.sort-filter-btn')[0]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Sidantal' }));
    fireEvent.click(libControls.querySelector('.sort-filter-dir-btn')!);

    fireEvent.click(libControls.querySelectorAll('.sort-filter-btn')[1]);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Favoriter' }));

    fireEvent.change(screen.getByPlaceholderText('Sök noter eller stämma...'), {
      target: { value: 'Bas' },
    });

    // Switch to Spellistor, select Beta Konsert, customize setlistSort, setlistFilters, and setlistItemSort
    await openSetlistsTab(first.container);
    fireEvent.click(
      screen.getByText('Beta Konsert', { selector: '.setlist-nav-item span' }),
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Beta Konsert' })).toBeTruthy();
    });

    const sidebar = first.container.querySelector('.setlist-sidebar')!;
    fireEvent.click(sidebar.querySelectorAll('.sort-filter-btn')[0]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Antal stycken' }));

    fireEvent.click(sidebar.querySelectorAll('.sort-filter-btn')[1]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Manuella' }));

    const detail = first.container.querySelector('.setlist-detail')!;
    fireEvent.click(detail.querySelectorAll('.sort-filter-btn')[0]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Tempo (BPM)' }));
    fireEvent.click(detail.querySelector('.sort-filter-dir-btn')!);

    expect(
      Array.from(detail.querySelectorAll('.setlist-item-title')).map(
        (el) => el.textContent,
      ),
    ).toEqual(['Beta', 'Gamma', 'Alfa']);

    first.unmount();

    const persistedState = mock.getState().settings;
    expect(persistedState.libraryNavigation).toEqual(
      expect.objectContaining({
        activeTab: 'setlists',
        selectedSetlistId: 'sl-beta',
        searchQuery: 'Bas',
        librarySort: { field: 'pages', dir: 'desc' },
        setlistSort: { field: 'count', dir: 'desc' },
        setlistFilters: { source: 'manual', emptiness: 'all' },
        setlistItemSort: { field: 'bpm', dir: 'desc' },
      }),
    );

    // Remount <App /> with the persisted mock state -> restores Spellistor, Beta Konsert, and sorted items!
    const second = await renderAppReady({ pageCount: 2 });
    await waitFor(() => {
      expect(
        screen.getByRole('tab', { name: /Spellistor/i }).getAttribute('aria-selected'),
      ).toBe('true');
      expect(screen.getByRole('heading', { name: 'Beta Konsert' })).toBeTruthy();
    });

    const detail2 = second.container.querySelector('.setlist-detail')!;
    expect(
      Array.from(detail2.querySelectorAll('.setlist-item-title')).map(
        (el) => el.textContent,
      ),
    ).toEqual(['Beta', 'Gamma', 'Alfa']);

    // Switch back to Bibliotek -> searchQuery ('Bas'), Favorites filter, and Sidantal desc sort are all intact!
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: /Bibliotek/i }));
    });
    expect(
      (screen.getByPlaceholderText('Sök noter eller stämma...') as HTMLInputElement).value,
    ).toBe('Bas');
    expect(
      Array.from(second.container.querySelectorAll('.score-card-title')).map(
        (el) => el.textContent,
      ),
    ).toEqual(['Beta', 'Alfa']);

    second.unmount();
  });
});
