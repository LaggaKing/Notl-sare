import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSetlist,
  createSetlistsFromFolder,
  deleteScoreRecord,
  exportBackupJson,
  getScoreAnnotations,
  getSettings,
  importBackupJson,
  inspectPlaylistFolder,
  listBookmarks,
  listScores,
  listSetlists,
  readPdfBytes,
  registerMockPdf,
  sanitizeExportFilename,
  savePageAnnotations,
  saveSettings,
  setSetlistItems,
  setWakeLock,
  syncSetlistFolder,
  upsertBookmark,
} from './tauriApi';
import {
  DEFAULT_APP_SETTINGS,
  IPC_COMMANDS,
  createDefaultAnnotationToolState,
  type FolderInspectionResult,
  type Setlist,
} from '../types';

describe('sanitizeExportFilename', () => {
  it('strips path separators, traversal dots, illegal chars, and control characters while keeping Swedish characters', () => {
    expect(sanitizeExportFilename('../../evil/<bad>:name|"?.pdf')).toBe('evil_bad_name_.pdf');
    expect(sanitizeExportFilename('Aftonbön & Kör - noter.pdf')).toBe('Aftonbön & Kör - noter.pdf');
    expect(sanitizeExportFilename('line\u0000break\u001fname.pdf')).toBe('linebreakname.pdf');
    expect(sanitizeExportFilename('   ...   ', 'fallback.pdf')).toBe('fallback.pdf');
  });

  it('guards Windows reserved filenames and caps length <= 120 chars', () => {
    expect(sanitizeExportFilename('CON.pdf')).toBe('_CON.pdf');
    expect(sanitizeExportFilename('prn')).toBe('_prn');
    expect(sanitizeExportFilename('com1.txt')).toBe('_com1.txt');
    expect(sanitizeExportFilename('LPT9.pdf')).toBe('_LPT9.pdf');

    const longName = `${'a'.repeat(180)}.pdf`;
    const sanitized = sanitizeExportFilename(longName);
    expect(sanitized.length).toBeLessThanOrEqual(120);
    expect(sanitized.endsWith('.pdf')).toBe(true);
  });
});

describe('backup export/import, validation, and browser store', () => {
  beforeEach(async () => {
    await window.__NOTL_SARE_TEST_API__?.resetBrowserStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits local filePath on export and reconciles on import via sha256 + filename', async () => {
    const score = await registerMockPdf('aftonbon.pdf', new Uint8Array([37, 80, 68, 70]), {
      id: 'score-1',
      filePath: 'C:\\Users\\SecretUser\\Music\\aftonbon.pdf',
      title: 'Aftonbön',
      pageCount: 4,
      lastPage: 2,
      favorite: true,
      tags: ['Bas', 'Kör'],
    });

    await saveSettings({ ...DEFAULT_APP_SETTINGS, language: 'en', referencePitchHz: 442 });
    await upsertBookmark({ scoreId: score.id, pageNum: 3, label: 'Repris' });
    await savePageAnnotations({
      scoreId: score.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stamp',
          id: 'st-1',
          layerId: 'default',
          stampType: 'breath',
          position: { x: 0.4, y: 0.5 },
          scale: 1,
          color: '#d64545',
        },
      ],
      updatedAt: '2026-11-27T10:00:00Z',
    });
    const sl = await createSetlist('Julkonsert');
    await setSetlistItems(sl.id, [{ scoreId: score.id, position: 0 }]);

    const backupJson = await exportBackupJson();
    expect(backupJson).not.toContain('SecretUser');
    expect(backupJson).not.toContain('"filePath"');

    const parsed = JSON.parse(backupJson);
    expect(parsed.scores[0].sha256).toBe(score.sha256);
    expect(parsed.scores[0].filename).toBe('aftonbon.pdf');
    expect(parsed.setlists[0].items[0].filename).toBe('aftonbon.pdf');

    // Reset and re-register PDF at a different path (moved file scenario)
    await window.__NOTL_SARE_TEST_API__?.resetBrowserStore();
    const moved = await registerMockPdf('aftonbon.pdf', new Uint8Array([37, 80, 68, 70]), {
      id: 'score-moved',
      filePath: 'idb://pdf/new-location/aftonbon.pdf',
    });

    const result = await importBackupJson(backupJson);
    expect(result).toEqual({ scoresUpdated: 1, annotationsRestored: 1 });

    const restoredSettings = await getSettings();
    expect(restoredSettings.language).toBe('en');
    expect(restoredSettings.referencePitchHz).toBe(442);

    const scores = await listScores();
    expect(scores[0].title).toBe('Aftonbön');
    expect(scores[0].favorite).toBe(true);
    expect(scores[0].tags).toEqual(['Bas', 'Kör']);

    const bookmarks = await listBookmarks(moved.id);
    expect(bookmarks).toHaveLength(1);
    expect(bookmarks[0].label).toBe('Repris');

    const anns = await getScoreAnnotations(moved.id);
    expect(anns).toHaveLength(1);
    expect(anns[0].items).toHaveLength(1);

    const setlists = await listSetlists();
    expect(setlists).toHaveLength(1);
    expect(setlists[0].items[0].scoreId).toBe(moved.id);
  });

  it('rejects prototype pollution, malformed JSON, invalid colors, and oversized backups before writing anything', async () => {
    await saveSettings({ ...DEFAULT_APP_SETTINGS, referencePitchHz: 441 });

    await expect(importBackupJson('{invalid')).rejects.toThrow();

    const protoPayload = '{"version":1,"scores":[],"__proto__":{"polluted":true}}';
    await expect(importBackupJson(protoPayload)).rejects.toThrow(/Forbidden key/);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    const constructorPayload =
      '{"version":1,"scores":[{"sha256":"abc","constructor":{"prototype":{"x":1}}}]}';
    await expect(importBackupJson(constructorPayload)).rejects.toThrow(/Forbidden key/);

    // Invalid color in second score must fail validation BEFORE mutating settings!
    const badColorBackup = JSON.stringify({
      version: 1,
      settings: { ...DEFAULT_APP_SETTINGS, referencePitchHz: 444 },
      scores: [
        {
          sha256: 'abc',
          filename: 'a.pdf',
          annotations: [
            {
              pageNum: 1,
              layers: [{ id: 'default', name: 'L', visible: true }],
              items: [
                {
                  kind: 'text',
                  id: 't1',
                  layerId: 'default',
                  position: { x: 0.2, y: 0.3 },
                  text: 'Hi',
                  fontSize: 0.02,
                  color: 'javascript:alert(1)',
                },
              ],
            },
          ],
        },
      ],
    });
    await expect(importBackupJson(badColorBackup)).rejects.toThrow(/color/i);
    expect((await getSettings()).referencePitchHz).toBe(441);

    // Oversized > 25 MB string rejection
    const huge = ' '.repeat(25 * 1024 * 1024 + 10);
    await expect(importBackupJson(huge)).rejects.toThrow(/25 MB/);
  });

  it('deletes browser PDF bytes when deleteScoreRecord is called', async () => {
    const score = await registerMockPdf('temp.pdf', new Uint8Array([37, 80, 68, 70]));
    const loaded = await readPdfBytes(score.id, score.filePath);
    expect(loaded).toEqual(new Uint8Array([37, 80, 68, 70]));

    await deleteScoreRecord(score.id);
    await expect(readPdfBytes(score.id, score.filePath)).rejects.toThrow();
  });

  it('serializes browser setWakeLock and releases prior sentinel before acquiring a new one', async () => {
    const events: string[] = [];
    let counter = 0;
    const requestMock = vi.fn(async () => {
      const id = ++counter;
      events.push(`acquire-${id}`);
      return {
        release: vi.fn(async () => {
          events.push(`release-${id}`);
        }),
        addEventListener: vi.fn(),
      };
    });
    vi.stubGlobal('navigator', {
      ...navigator,
      wakeLock: { request: requestMock },
    });

    await Promise.all([setWakeLock(true), setWakeLock(true), setWakeLock(false)]);
    expect(events).toEqual(['acquire-1', 'release-1', 'acquire-2', 'release-2']);
  });

  it('persists and normalizes readingMode, 2-finger gestures, toolbarDock, and annotationToolState in browser store', async () => {
    const defaults = await getSettings();
    expect(defaults.readingMode).toBe('page');
    expect(defaults.twoFingerGesturesEnabled).toBe(true);
    expect(defaults.annotationToolbarDock).toBe('top');
    expect(defaults.annotationToolState.highlighterOpacity).toBe(0.48);
    expect(defaults.annotationToolState.penOpacity).toBe(1);

    // Partial/legacy localStorage JSON missing new fields or nested tool fields hydrates safely
    const mockStorage = new Map<string, string>([
      [
        'notl-sare.settings.v1',
        JSON.stringify({
          language: 'en',
          referencePitchHz: Number.NaN,
          annotationToolState: { tool: 'pen', highlighterOpacity: 0.02 },
        }),
      ],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mockStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mockStorage.set(k, v);
      },
      removeItem: (k: string) => {
        mockStorage.delete(k);
      },
    });
    const hydrated = await getSettings();
    expect(hydrated.language).toBe('en');
    expect(hydrated.referencePitchHz).toBe(440);
    expect(hydrated.readingMode).toBe('page');
    expect(hydrated.twoFingerGesturesEnabled).toBe(true);
    expect(hydrated.annotationToolbarDock).toBe('top');
    expect(hydrated.annotationToolState.tool).toBe('pen');
    expect(hydrated.annotationToolState.highlighterOpacity).toBe(0.1);
    expect(hydrated.annotationToolState.shapeType).toBe('slur');
    expect(hydrated.annotationToolState.stampType).toBe('breath');

    // Full saveSettings round-trip with clamping
    const customToolState = {
      ...createDefaultAnnotationToolState(),
      tool: 'stamp' as const,
      highlighterOpacity: 0.05,
      penOpacity: 2.5,
      shapeType: 'circle' as const,
      shapeOpacity: 0.65,
      stampType: 'fermata' as const,
      stampOpacity: 0.8,
      textColor: '#2563eb',
      textOpacity: Number.NaN,
    };
    const saved = await saveSettings({
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'horizontal',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: customToolState,
    });
    expect(saved.readingMode).toBe('horizontal');
    expect(saved.twoFingerGesturesEnabled).toBe(false);
    expect(saved.annotationToolbarDock).toBe('bottom');
    expect(saved.annotationToolState.highlighterOpacity).toBe(0.1);
    expect(saved.annotationToolState.penOpacity).toBe(1);
    expect(saved.annotationToolState.textOpacity).toBe(1);

    const reloaded = await getSettings();
    expect(reloaded).toEqual(saved);
    // Ensure DEFAULT_APP_SETTINGS was never mutated
    expect(DEFAULT_APP_SETTINGS.readingMode).toBe('page');
    expect(DEFAULT_APP_SETTINGS.annotationToolState.tool).toBe('highlighter');
  });

  it('round-trips extended AppSettings and optional annotation opacities in backup v1 and accepts legacy backups', async () => {
    const score = await registerMockPdf('legacy.pdf', new Uint8Array([37, 80, 68, 70]), {
      id: 'score-legacy',
      filePath: 'idb://pdf/legacy.pdf',
    });

    await saveSettings({
      ...DEFAULT_APP_SETTINGS,
      readingMode: 'vertical',
      twoFingerGesturesEnabled: false,
      annotationToolbarDock: 'bottom',
      annotationToolState: {
        ...createDefaultAnnotationToolState(),
        tool: 'shape',
        highlighterOpacity: 0.35,
        penColor: '#2563eb',
        penOpacity: 0.85,
        shapeType: 'bracket',
        shapeOpacity: 0.7,
        stampType: 'watch_conductor',
        stampOpacity: 0.9,
        textOpacity: 0.75,
      },
    });
    await savePageAnnotations({
      scoreId: score.id,
      pageNum: 1,
      layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
      items: [
        {
          kind: 'stroke',
          id: 'st-1',
          layerId: 'default',
          tool: 'highlighter',
          points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.1 }],
          color: '#f7c948',
          width: 0.024,
          opacity: 0.35,
        },
        {
          kind: 'shape',
          id: 'sh-1',
          layerId: 'default',
          shapeType: 'slur',
          start: { x: 0.2, y: 0.2 },
          end: { x: 0.5, y: 0.2 },
          color: '#d64545',
          width: 0.004,
          opacity: 0.7,
        },
        {
          kind: 'stamp',
          id: 'sm-1',
          layerId: 'default',
          stampType: 'fermata',
          position: { x: 0.5, y: 0.4 },
          scale: 1,
          color: '#141416',
          opacity: 0.9,
        },
        {
          kind: 'text',
          id: 'tx-1',
          layerId: 'default',
          position: { x: 0.6, y: 0.6 },
          text: 'mf',
          fontSize: 0.02,
          color: '#141416',
          opacity: 0.75,
        },
      ],
      updatedAt: '2026-12-01T10:00:00Z',
    });

    const exported = await exportBackupJson();
    await window.__NOTL_SARE_TEST_API__?.resetBrowserStore();
    await registerMockPdf('legacy.pdf', new Uint8Array([37, 80, 68, 70]), {
      id: 'score-restored',
    });

    const res = await importBackupJson(exported);
    expect(res).toEqual({ scoresUpdated: 1, annotationsRestored: 1 });

    const restoredSettings = await getSettings();
    expect(restoredSettings.readingMode).toBe('vertical');
    expect(restoredSettings.twoFingerGesturesEnabled).toBe(false);
    expect(restoredSettings.annotationToolbarDock).toBe('bottom');
    expect(restoredSettings.annotationToolState.tool).toBe('shape');
    expect(restoredSettings.annotationToolState.highlighterOpacity).toBe(0.35);
    expect(restoredSettings.annotationToolState.penColor).toBe('#2563eb');
    expect(restoredSettings.annotationToolState.shapeType).toBe('bracket');
    expect(restoredSettings.annotationToolState.stampType).toBe('watch_conductor');
    expect(restoredSettings.annotationToolState.textOpacity).toBe(0.75);

    const anns = await getScoreAnnotations('score-restored');
    expect(anns[0].items).toHaveLength(4);
    expect(anns[0].items[0].opacity).toBe(0.35);
    expect(anns[0].items[1].opacity).toBe(0.7);
    expect(anns[0].items[2].opacity).toBe(0.9);
    expect(anns[0].items[3].opacity).toBe(0.75);

    // Legacy v1 backup without new AppSettings fields and without annotation opacity fields
    const legacyBackup = JSON.stringify({
      version: 1,
      settings: {
        language: 'sv',
        noteNaming: 'auto',
        theme: 'dark',
        paperTint: 'none',
        referencePitchHz: 440,
        swipeEnabled: true,
        tapZonesEnabled: true,
        halfPageModeDefault: false,
        autoCropDefault: true,
        defaultVoiceProfile: 'bass',
        wakeLockEnabled: true,
      },
      scores: [
        {
          sha256: score.sha256,
          filename: 'legacy.pdf',
          annotations: [
            {
              pageNum: 1,
              layers: [{ id: 'default', name: 'Anteckningar', visible: true }],
              items: [
                {
                  kind: 'stroke',
                  id: 'old-st',
                  layerId: 'default',
                  tool: 'pen',
                  points: [{ x: 0.1, y: 0.1 }],
                  color: '#d64545',
                  width: 0.004,
                },
                {
                  kind: 'shape',
                  id: 'old-sh',
                  layerId: 'default',
                  shapeType: 'line',
                  start: { x: 0.1, y: 0.2 },
                  end: { x: 0.4, y: 0.2 },
                  color: '#d64545',
                  width: 0.004,
                },
                {
                  kind: 'stamp',
                  id: 'old-sm',
                  layerId: 'default',
                  stampType: 'breath',
                  position: { x: 0.5, y: 0.5 },
                  scale: 1,
                  color: '#d64545',
                },
                {
                  kind: 'text',
                  id: 'old-tx',
                  layerId: 'default',
                  position: { x: 0.6, y: 0.6 },
                  text: 'Andas',
                  fontSize: 0.02,
                  color: '#141416',
                },
              ],
            },
          ],
        },
      ],
    });

    await importBackupJson(legacyBackup);
    const legacyRestoredSettings = await getSettings();
    expect(legacyRestoredSettings.readingMode).toBe('page');
    expect(legacyRestoredSettings.twoFingerGesturesEnabled).toBe(true);
    expect(legacyRestoredSettings.annotationToolbarDock).toBe('top');
    expect(legacyRestoredSettings.annotationToolState.highlighterOpacity).toBe(0.48);

    const legacyAnns = await getScoreAnnotations('score-restored');
    expect(legacyAnns[0].items).toHaveLength(4);
    expect(legacyAnns[0].items[0].opacity).toBeUndefined();
  });

  it('rejects invalid extended settings and out-of-range annotation opacities before mutating state', async () => {
    await saveSettings({ ...DEFAULT_APP_SETTINGS, readingMode: 'page', referencePitchHz: 441 });

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: { ...DEFAULT_APP_SETTINGS, readingMode: 'diagonal' },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/readingMode/);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: { ...DEFAULT_APP_SETTINGS, twoFingerGesturesEnabled: 'yes' },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/twoFingerGesturesEnabled/);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: {
            ...DEFAULT_APP_SETTINGS,
            annotationToolState: { stampType: 'nonexistent_stamp' },
          },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/stampType/);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: {
            ...DEFAULT_APP_SETTINGS,
            readingMode: 'vertical',
            annotationToolState: { highlighterOpacity: 0.05 },
          },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/highlighterOpacity/);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: {
            ...DEFAULT_APP_SETTINGS,
            readingMode: 'vertical',
            annotationToolState: { penOpacity: 1.5 },
          },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/penOpacity/);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: { ...DEFAULT_APP_SETTINGS, readingMode: 'vertical' },
          scores: [
            {
              sha256: 'abc',
              filename: 'a.pdf',
              annotations: [
                {
                  pageNum: 1,
                  layers: [{ id: 'default', name: 'L', visible: true }],
                  items: [
                    {
                      kind: 'shape',
                      id: 'sh-bad',
                      layerId: 'default',
                      shapeType: 'line',
                      start: { x: 0.1, y: 0.1 },
                      end: { x: 0.2, y: 0.2 },
                      color: '#d64545',
                      width: 0.01,
                      opacity: 1.5,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ),
    ).rejects.toThrow(/opacity/i);

    const settingsAfterFailure = await getSettings();
    expect(settingsAfterFailure.readingMode).toBe('page');
    expect(settingsAfterFailure.referencePitchHz).toBe(441);
  });
});

describe('M5 folder playlists, IPC wrappers, and backup setlist metadata', () => {
  beforeEach(async () => {
    await window.__NOTL_SARE_TEST_API__?.resetBrowserStore();
  });

  afterEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('exports M5 IPC command names and enforces browser-mode guards vs Tauri invoke forwarding', async () => {
    expect(IPC_COMMANDS.INSPECT_PLAYLIST_FOLDER).toBe('inspect_playlist_folder');
    expect(IPC_COMMANDS.CREATE_SETLISTS_FROM_FOLDER).toBe('create_setlists_from_folder');
    expect(IPC_COMMANDS.SYNC_SETLIST_FOLDER).toBe('sync_setlist_folder');

    // Browser mode behavior
    await expect(inspectPlaylistFolder()).resolves.toBeNull();
    await expect(createSetlistsFromFolder('C:\\Noter\\Sönerna', 'single')).rejects.toThrow(
      /desktop app/i,
    );
    await expect(syncSetlistFolder('sl-1')).rejects.toThrow(/desktop app/i);

    const manual = await createSetlist('Manuell');
    expect(manual.sourceFolderPath).toBeUndefined();
    const linked = await createSetlist('2026-12 julkonsert', {
      sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderSyncMode: 'single',
      lastSyncedAt: '2026-12-07T10:00:00.000Z',
    });
    expect(linked.sourceFolderPath).toBe('C:\\Noter\\Sönerna\\2026-12 julkonsert');
    expect(linked.folderSyncMode).toBe('single');
    expect(linked.lastSyncedAt).toBe('2026-12-07T10:00:00.000Z');
    const stored = await listSetlists();
    expect(stored).toHaveLength(2);
    expect(stored[1].sourceFolderPath).toBe('C:\\Noter\\Sönerna\\2026-12 julkonsert');

    // Tauri mode IPC forwarding
    const mockInspection: FolderInspectionResult = {
      folderPath: 'C:\\Noter\\Sönerna',
      folderName: 'Sönerna',
      hasPdfSubfolders: true,
      subfolderCount: 1,
      subfolders: [
        { name: '2026-12 julkonsert', path: 'C:\\Noter\\Sönerna\\2026-12 julkonsert', pdfCount: 3 },
      ],
      rootPdfCount: 1,
      totalPdfCount: 4,
    };
    const mockLinked: Setlist = {
      id: 'sl-tauri',
      name: '2026-12 julkonsert',
      createdAt: '2026-12-07T10:00:00.000Z',
      sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderSyncMode: 'single',
      lastSyncedAt: '2026-12-07T10:00:00.000Z',
      items: [],
    };
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === IPC_COMMANDS.INSPECT_PLAYLIST_FOLDER) return mockInspection;
      if (cmd === IPC_COMMANDS.CREATE_SETLISTS_FROM_FOLDER) return [mockLinked];
      if (cmd === IPC_COMMANDS.SYNC_SETLIST_FOLDER) return mockLinked;
      if (cmd === IPC_COMMANDS.CREATE_SETLIST) return mockLinked;
      throw new Error(`Unexpected cmd: ${cmd}`);
    });
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
      transformCallback: vi.fn(),
      unregisterCallback: vi.fn(),
      convertFileSrc: vi.fn(),
    };

    expect(await inspectPlaylistFolder('C:\\Noter\\Sönerna')).toEqual(mockInspection);
    expect(invokeMock).toHaveBeenCalledWith(
      'inspect_playlist_folder',
      { folderPath: 'C:\\Noter\\Sönerna' },
      undefined,
    );

    expect(await createSetlistsFromFolder('C:\\Noter\\Sönerna', 'per_subfolder')).toEqual([
      mockLinked,
    ]);
    expect(invokeMock).toHaveBeenCalledWith(
      'create_setlists_from_folder',
      { folderPath: 'C:\\Noter\\Sönerna', mode: 'per_subfolder' },
      undefined,
    );

    expect(await syncSetlistFolder('sl-tauri')).toEqual(mockLinked);
    expect(invokeMock).toHaveBeenCalledWith(
      'sync_setlist_folder',
      { setlistId: 'sl-tauri' },
      undefined,
    );

    await createSetlist('Manuell');
    expect(invokeMock).toHaveBeenCalledWith('create_setlist', { name: 'Manuell' }, undefined);

    await createSetlist('2026-12 julkonsert', {
      sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderSyncMode: 'direct',
      lastSyncedAt: '2026-12-07T10:00:00.000Z',
    });
    expect(invokeMock).toHaveBeenCalledWith(
      'create_setlist',
      {
        name: '2026-12 julkonsert',
        sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
        folderSyncMode: 'direct',
        lastSyncedAt: '2026-12-07T10:00:00.000Z',
      },
      undefined,
    );
  });

  it('round-trips folder-linked setlist metadata in backup v1, rejects invalid folderSyncMode, and accepts legacy setlists', async () => {
    const score = await registerMockPdf('staffansvisan.pdf', new Uint8Array([37, 80, 68, 70]), {
      id: 's-1',
    });
    const linked = await createSetlist('2026-12 julkonsert', {
      sourceFolderPath: 'C:\\Noter\\Sönerna\\2026-12 julkonsert',
      folderSyncMode: 'single',
      lastSyncedAt: '2026-12-07T10:00:00.000Z',
    });
    await setSetlistItems(linked.id, [{ scoreId: score.id, position: 0 }]);

    const manual = await createSetlist('Manuell');
    await setSetlistItems(manual.id, [{ scoreId: score.id, position: 0 }]);

    const backupJson = await exportBackupJson();
    const parsed = JSON.parse(backupJson);
    expect(parsed.setlists[0].sourceFolderPath).toBe('C:\\Noter\\Sönerna\\2026-12 julkonsert');
    expect(parsed.setlists[0].folderSyncMode).toBe('single');
    expect(parsed.setlists[0].lastSyncedAt).toBe('2026-12-07T10:00:00.000Z');
    expect(parsed.setlists[1].sourceFolderPath).toBeUndefined();

    // Reset and import round-trip
    await window.__NOTL_SARE_TEST_API__?.resetBrowserStore();
    await registerMockPdf('staffansvisan.pdf', new Uint8Array([37, 80, 68, 70]), {
      id: 's-restored',
    });
    await importBackupJson(backupJson);

    const restored = await listSetlists();
    expect(restored).toHaveLength(2);
    const restoredLinked = restored.find((s) => s.name === '2026-12 julkonsert')!;
    const restoredManual = restored.find((s) => s.name === 'Manuell')!;
    expect(restoredLinked.sourceFolderPath).toBe('C:\\Noter\\Sönerna\\2026-12 julkonsert');
    expect(restoredLinked.folderSyncMode).toBe('single');
    expect(restoredLinked.lastSyncedAt).toBe('2026-12-07T10:00:00.000Z');
    expect(restoredManual.sourceFolderPath ?? null).toBeNull();

    // Validation rejects invalid folderSyncMode before mutating store
    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          scores: [],
          setlists: [
            {
              name: 'Broken',
              folderSyncMode: 'invalid_mode',
              items: [],
            },
          ],
        }),
      ),
    ).rejects.toThrow(/folderSyncMode/);

    // Legacy v1 backup without folder fields imports cleanly alongside existing state
    await importBackupJson(
      JSON.stringify({
        version: 1,
        scores: [{ sha256: score.sha256, filename: 'staffansvisan.pdf', annotations: [] }],
        setlists: [
          {
            name: 'Legacy Lista',
            items: [{ sha256: score.sha256, filename: 'staffansvisan.pdf', position: 0 }],
          },
        ],
      }),
    );
    const afterLegacy = await listSetlists();
    const legacySl = afterLegacy.find((s) => s.name === 'Legacy Lista')!;
    expect(legacySl).toBeDefined();
    expect(legacySl.sourceFolderPath ?? null).toBeNull();
    expect(legacySl.items).toHaveLength(1);
  });

  it('normalizes, clamps, validates, and round-trips R5 AppSettings preferences with legacy fallback', async () => {
    const defaults = await getSettings();
    expect(defaults.libraryNavigation.activeTab).toBe('scores');
    expect(defaults.libraryNavigation.setlistItemSort).toEqual({
      field: 'position',
      dir: 'asc',
    });
    expect(defaults.readerPreferences).toEqual({ zoomScale: 1, halfPageMode: null });
    expect(defaults.annotationPreferences).toEqual({
      showAllAnnotations: true,
      activeLayerId: 'default',
      toolbarCollapsed: false,
    });
    expect(defaults.metronomePreferences).toEqual({
      bpm: 100,
      timeSignature: '4/4',
      audible: false,
      volume: 0.7,
      collapsed: false,
    });
    expect(defaults.pianoPreferences).toEqual({
      startMidi: 36,
      volume: 0.75,
      hold: false,
      collapsed: false,
    });

    // Normalization clamps out-of-range values and truncates oversized searchQuery
    const saved = await saveSettings({
      ...defaults,
      libraryNavigation: {
        ...defaults.libraryNavigation,
        activeTab: 'setlists',
        selectedSetlistId: 'sl-99',
        searchQuery: 'x'.repeat(240),
        librarySort: { field: 'bpm', dir: 'desc' },
        libraryFilters: {
          favorites: true,
          recent: true,
          hasPitch: true,
          hasBpm: false,
          tags: ['Bas', 'Bas', ''],
          folders: ['2026-12 julkonsert'],
        },
        setlistSort: { field: 'count', dir: 'desc' },
        setlistFilters: { source: 'folder', emptiness: 'non_empty' },
        setlistItemSort: { field: 'title', dir: 'desc' },
        setlistItemFilters: {
          favorites: true,
          hasPitch: false,
          hasBpm: true,
          tags: ['Jul'],
        },
      },
      readerPreferences: { zoomScale: 9.2, halfPageMode: true },
      annotationPreferences: {
        showAllAnnotations: false,
        activeLayerId: 'layer-2',
        toolbarCollapsed: true,
      },
      metronomePreferences: {
        bpm: 15,
        timeSignature: '6/8',
        audible: true,
        volume: 1.8,
        collapsed: true,
      },
      pianoPreferences: {
        startMidi: 90,
        volume: -0.4,
        hold: true,
        collapsed: true,
      },
    });

    expect(saved.libraryNavigation.searchQuery).toHaveLength(200);
    expect(saved.libraryNavigation.libraryFilters.tags).toEqual(['Bas']);
    expect(saved.readerPreferences).toEqual({ zoomScale: 4, halfPageMode: true });
    expect(saved.annotationPreferences).toEqual({
      showAllAnnotations: false,
      activeLayerId: 'layer-2',
      toolbarCollapsed: true,
    });
    expect(saved.metronomePreferences).toEqual({
      bpm: 30,
      timeSignature: '6/8',
      audible: true,
      volume: 1,
      collapsed: true,
    });
    expect(saved.pianoPreferences).toEqual({
      startMidi: 72,
      volume: 0,
      hold: true,
      collapsed: true,
    });

    // Portable backup export resets transient activeTab/selectedSetlistId while keeping sort/filters/prefs
    const backup = await exportBackupJson();
    await window.__NOTL_SARE_TEST_API__?.resetBrowserStore();
    await importBackupJson(backup);

    const restored = await getSettings();
    expect(restored.libraryNavigation.activeTab).toBe('scores');
    expect(restored.libraryNavigation.selectedSetlistId).toBeNull();
    expect(restored.libraryNavigation.librarySort).toEqual({ field: 'bpm', dir: 'desc' });
    expect(restored.libraryNavigation.setlistItemSort).toEqual({ field: 'title', dir: 'desc' });
    expect(restored.libraryNavigation.setlistFilters).toEqual({
      source: 'folder',
      emptiness: 'non_empty',
    });
    expect(restored.readerPreferences).toEqual({ zoomScale: 4, halfPageMode: true });
    expect(restored.annotationPreferences).toEqual({
      showAllAnnotations: false,
      activeLayerId: 'layer-2',
      toolbarCollapsed: true,
    });
    expect(restored.metronomePreferences).toEqual({
      bpm: 30,
      timeSignature: '6/8',
      audible: true,
      volume: 1,
      collapsed: true,
    });
    expect(restored.pianoPreferences).toEqual({
      startMidi: 72,
      volume: 0,
      hold: true,
      collapsed: true,
    });

    // Rejects invalid enum/type in new R5 settings without mutating existing store
    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: {
            ...restored,
            libraryNavigation: { setlistItemSort: { field: 'tempo_invalid', dir: 'asc' } },
          },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/setlistItemSort/i);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: {
            ...restored,
            metronomePreferences: { timeSignature: '7/8' },
          },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/timeSignature/i);

    await expect(
      importBackupJson(
        JSON.stringify({
          version: 1,
          settings: {
            ...restored,
            readerPreferences: { zoomScale: 'big' },
          },
          scores: [],
        }),
      ),
    ).rejects.toThrow(/zoomScale/i);

    expect(await getSettings()).toEqual(restored);
  });
});
