/**
 * domaine.test.ts — Vérifie le chargement de configuration `/api/config` côté client
 * (`chargerConfigServeur` / `lireConfig`), compatible mode Sheet et mode Firestore Cloud Run.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

describe('config (chargerConfigServeur / lireConfig)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('lireConfig lève avant chargement puis chargerConfigServeur met en cache avec sentryDsn optionnel', async () => {
    vi.resetModules();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockRejectedValueOnce(new Error('réseau coupé'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ spreadsheetId: 'feuille-1', sentryDsn: 'https://exemple.invalid/1' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const { lireConfig, chargerConfigServeur } = await import('../src/config');
    expect(() => lireConfig()).toThrow(/Configuration non chargée/);
    expect(await chargerConfigServeur()).toBe(false);
    expect(await chargerConfigServeur()).toBe(false);
    expect(await chargerConfigServeur()).toBe(false);

    expect(await chargerConfigServeur()).toBe(true);
    expect(lireConfig()).toEqual({
      spreadsheetId: 'feuille-1',
      webappUrl: '',
      webappSecret: '',
      sentryDsn: 'https://exemple.invalid/1',
    });
    expect(await chargerConfigServeur()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('accepte la réponse Cloud Run `/api/config` (`{ ok: true, firestoreDatabaseId: "driveai" }`)', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, appId: 'driveai', firestoreDatabaseId: 'driveai' }),
    }));
    const { lireConfig, chargerConfigServeur } = await import('../src/config');
    expect(await chargerConfigServeur()).toBe(true);
    expect(lireConfig().spreadsheetId).toBe('firestore:driveai');
  });
});
