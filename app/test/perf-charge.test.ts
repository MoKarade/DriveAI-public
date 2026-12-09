// @vitest-environment jsdom
/**
 * perf-charge.test.ts — tests de performance perçue, cache sessionStorage, batchGet en 2 vagues
 * et contrat Assistant (`config.ts`, `google.ts`, `etatGlobal.tsx`, `App.tsx`).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import type { ReponseCopiloteQuestion, TourHistoriqueAssistant } from '../src/google';

type RepMock = { ok?: boolean; status: number; corps: unknown };

function creerReponse(r: RepMock): Response {
  const status = r.status;
  return {
    ok: r.ok ?? (status >= 200 && status < 300),
    status,
    headers: { get: () => null },
    json: async () => r.corps,
    text: async () => (typeof r.corps === 'string' ? r.corps : JSON.stringify(r.corps)),
  } as unknown as Response;
}

function creerPromesseControlee<T>() {
  let resoudre!: (v: T) => void;
  let rejeter!: (e: unknown) => void;
  const promesse = new Promise<T>((res, rej) => {
    resoudre = res;
    rejeter = rej;
  });
  return { promesse, resoudre, rejeter };
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
});

describe('config.ts — cache sessionStorage (driveai.config.v1) et revalidation silencieuse', () => {
  it('hydrate instantanément depuis sessionStorage sans stocker webappSecret et revalide en arrière-plan', async () => {
    sessionStorage.setItem(
      'driveai.config.v1',
      JSON.stringify({ spreadsheetId: 'feuille-cache', webappUrl: 'https://script.google.com/exec', sentryDsn: 'https://dsn.invalid/1' }),
    );
    const revocations = vi.fn();
    window.addEventListener('driveai:config-revoquee', revocations);

    const differe = creerPromesseControlee<Response>();
    const fetchMock = vi.fn(() => differe.promesse);
    vi.stubGlobal('fetch', fetchMock);

    const { lireConfig, chargerConfigServeur } = await import('../src/config');
    // Avant même /api/config, lireConfig() sert le cache non secret (secret vide en attente de revalidation).
    expect(lireConfig()).toEqual({
      spreadsheetId: 'feuille-cache',
      webappUrl: 'https://script.google.com/exec',
      webappSecret: '',
      sentryDsn: 'https://dsn.invalid/1',
    });

    // chargerConfigServeur() répond true immédiatement sans attendre /api/config.
    await expect(chargerConfigServeur()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/config');

    // La revalidation répond 200 avec le secret : mis à jour en mémoire, jamais en sessionStorage.
    differe.resoudre(creerReponse({
      status: 200,
      corps: {
        spreadsheetId: 'feuille-fraiche',
        webappUrl: 'https://script.google.com/exec',
        webappSecret: 'secret-serveur',
      },
    }));
    await waitFor(() => {
      expect(lireConfig().webappSecret).toBe('secret-serveur');
      expect(lireConfig().spreadsheetId).toBe('feuille-fraiche');
    });
    const stocke = sessionStorage.getItem('driveai.config.v1') ?? '';
    expect(stocke).not.toContain('secret-serveur');
    expect(stocke).not.toContain('webappSecret');
    expect(revocations).not.toHaveBeenCalled();

    // Déconnexion purge la mémoire et sessionStorage.
    window.dispatchEvent(new Event('driveai:deconnexion'));
    expect(sessionStorage.getItem('driveai.config.v1')).toBeNull();
    expect(() => lireConfig()).toThrow(/Configuration non chargée/);
    window.removeEventListener('driveai:config-revoquee', revocations);
  });

  it('détecte une session révoquée (401/403) en revalidation arrière-plan mais préserve sur panne 500', async () => {
    sessionStorage.setItem(
      'driveai.config.v1',
      JSON.stringify({ spreadsheetId: 'feuille-cache', webappUrl: '' }),
    );
    const revocations = vi.fn();
    window.addEventListener('driveai:config-revoquee', revocations);

    // 1. Panne 500 : conserve la config cachée, aucune révocation.
    vi.stubGlobal('fetch', vi.fn(async () => creerReponse({ status: 500, corps: {} })));
    const mod1 = await import('../src/config');
    expect(await mod1.chargerConfigServeur()).toBe(true);
    await new Promise((r) => setTimeout(r, 15));
    expect(revocations).not.toHaveBeenCalled();
    expect(mod1.lireConfig().spreadsheetId).toBe('feuille-cache');

    // 2. 403 en arrière-plan : purge + émet driveai:config-revoquee.
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => creerReponse({ status: 403, corps: {} })));
    const mod2 = await import('../src/config');
    expect(await mod2.chargerConfigServeur()).toBe(true);
    await waitFor(() => expect(revocations).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem('driveai.config.v1')).toBeNull();
    expect(() => mod2.lireConfig()).toThrow(/Configuration non chargée/);
    window.removeEventListener('driveai:config-revoquee', revocations);

    // 3. JSON corrompu dans driveai.config.v1 : ignoré sans lever d'exception.
    vi.resetModules();
    sessionStorage.setItem('driveai.config.v1', '{json-invalide');
    const mod3 = await import('../src/config');
    expect(() => mod3.lireConfig()).toThrow(/Configuration non chargée/);
  });
});

describe('google.ts — lirePlagesEnLot (values:batchGet) & poserQuestionCopilote', () => {
  it('lit plusieurs plages en 1 appel values:batchGet, déduplique et partage le cache avec lirePlage', async () => {
    const appels: Array<{ url: string; options?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      appels.push({ url, options });
      if (url === '/api/config') {
        return creerReponse({ status: 200, corps: { spreadsheetId: 'id-sheet', webappUrl: 'https://script.google.com/exec', webappSecret: 'sec' } });
      }
      if (url === '/api/refresh') {
        return creerReponse({ status: 200, corps: { token: 'jeton-lot' } });
      }
      if (url.includes('values:batchGet')) {
        return creerReponse({
          status: 200,
          corps: {
            valueRanges: [
              { values: [['Dernier passage OK : 2026-07-06 14:12']] },
              { values: [['TICK_MINUTES', '5']] },
              {}, // onglet vide
            ],
          },
        });
      }
      return creerReponse({ status: 200, corps: { values: [['relu']] } });
    }));

    const { chargerConfigServeur } = await import('../src/config');
    await chargerConfigServeur();
    const {
      tenterRestaurationSession, lirePlagesEnLot, lirePlage, viderCachePlages, poserQuestionCopilote,
    } = await import('../src/google');
    await tenterRestaurationSession();
    appels.length = 0;

    expect(await lirePlagesEnLot([])).toEqual({});
    expect(appels).toHaveLength(0);

    const lot = await lirePlagesEnLot([
      { onglet: 'Santé', plage: 'A2:A' },
      { onglet: 'Réglages', plage: 'A2:B2' },
      { onglet: 'Santé', plage: 'A2:A' }, // doublon ignoré
      { onglet: 'Coûts', plage: 'A2:D40' },
    ]);
    expect(appels).toHaveLength(1);
    expect(appels[0].url).toContain('https://sheets.googleapis.com/v4/spreadsheets/id-sheet/values:batchGet?');
    expect(appels[0].url).toContain(`ranges=${encodeURIComponent("'Santé'!A2:A")}`);
    expect(appels[0].url).toContain(`ranges=${encodeURIComponent("'Réglages'!A2:B2")}`);
    expect(appels[0].url).toContain(`ranges=${encodeURIComponent("'Coûts'!A2:D40")}`);
    expect(appels[0].url).toContain('majorDimension=ROWS');
    expect(lot).toEqual({
      'Santé!A2:A': [['Dernier passage OK : 2026-07-06 14:12']],
      'Réglages!A2:B2': [['TICK_MINUTES', '5']],
      'Coûts!A2:D40': [],
    });

    // lirePlage réutilise le cache alimenté par lirePlagesEnLot (0 appel réseau supplémentaire).
    expect(await lirePlage('Santé', 'A2:A')).toEqual([['Dernier passage OK : 2026-07-06 14:12']]);
    expect(appels).toHaveLength(1);

    // Un second batchGet avec les mêmes plages ne refait aucun appel.
    await lirePlagesEnLot([{ onglet: 'Réglages', plage: 'A2:B2' }]);
    expect(appels).toHaveLength(1);

    // viderCachePlages('Santé') n'invalide que Santé.
    viderCachePlages('Santé');
    await lirePlagesEnLot([
      { onglet: 'Santé', plage: 'A2:A' },
      { onglet: 'Réglages', plage: 'A2:B2' },
    ]);
    expect(appels).toHaveLength(2);
    expect(appels[1].url).toContain(`ranges=${encodeURIComponent("'Santé'!A2:A")}`);
    expect(appels[1].url).not.toContain(encodeURIComponent("'Réglages'!A2:B2"));

    // poserQuestionCopilote envoie { question, historique } via postCopilote.
    appels.length = 0;
    const hist: TourHistoriqueAssistant[] = [
      { role: 'user', texte: 'Bonjour' },
      { role: 'assistant', texte: 'Salut' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      appels.push({ url, options });
      const rep: ReponseCopiloteQuestion = {
        ok: true,
        reponse: 'Voici le bilan.',
        llmUtilise: true,
        modele: 'gemini-4-hydrogen',
        visuel: {
          type: 'graphique',
          titre: 'Coûts',
          variante: 'barre',
          series: [{ label: 'intake', valeur: 0.4, ton: 'ok' }],
        },
        actions: [{ type: 'ouvrir-vue', libelle: 'Voir État', params: { vue: 'etat' } }],
      };
      return creerReponse({ status: 200, corps: rep });
    }));
    const repQuestion = await poserQuestionCopilote('Montre un graphique budget', hist);
    expect(repQuestion.ok).toBe(true);
    expect(repQuestion.visuel?.type).toBe('graphique');
    expect(repQuestion.actions).toHaveLength(1);
    const bodyEnvoye = JSON.parse(String(appels[0].options?.body));
    expect(bodyEnvoye.question).toBe('Montre un graphique budget');
    expect(bodyEnvoye.historique).toEqual(hist);
  });

  it('MODE_MOCK : lirePlagesEnLot lit plageMock et poserQuestionCopilote renvoie visuel adapté sans réseau', async () => {
    vi.stubEnv('VITE_E2E_MOCK', 'true');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const { lirePlagesEnLot, poserQuestionCopilote } = await import('../src/google');
    const lot = await lirePlagesEnLot([
      { onglet: 'Santé', plage: 'A2:A' },
      { onglet: 'Réglages', plage: 'A2:B2' },
    ]);
    expect(lot['Santé!A2:A'].length).toBeGreaterThan(0);
    expect(lot['Réglages!A2:B2']).toEqual([['TICK_MINUTES', '5']]);

    const repDash = await poserQuestionCopilote('Fais un dashboard global');
    expect(repDash.ok).toBe(true);
    expect(repDash.visuel?.type).toBe('dashboard');

    const repGraph = await poserQuestionCopilote('Graphique du budget IA');
    expect(repGraph.ok).toBe(true);
    expect(repGraph.visuel?.type).toBe('graphique');

    const repDoc = await poserQuestionCopilote('Où est mon bail ?');
    expect(repDoc.ok).toBe(true);
    expect(repDoc.visuel).toBeNull();
    expect(repDoc.sources?.length).toBeGreaterThan(0);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('etatGlobal.tsx — hydratation snapshot sessionStorage et chargement en 2 vagues', () => {
  it('publie immédiatement après Vague 1, fusionne Vague 2 et écrit le snapshot sans jeton OAuth', async () => {
    const pVague1 = creerPromesseControlee<Response>();
    const pVague2 = creerPromesseControlee<Response>();
    const urlsAppelees: string[] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urlsAppelees.push(url);
      if (url === '/api/config') {
        return creerReponse({ status: 200, corps: { spreadsheetId: 'sheet-2v', webappUrl: '', webappSecret: '' } });
      }
      if (url === '/api/refresh') {
        return creerReponse({ status: 200, corps: { token: 'jeton-secret-a-ne-pas-cacher' } });
      }
      if (url.includes('values:batchGet')) {
        if (url.includes(encodeURIComponent("'Index'!A2:H"))) return pVague2.promesse;
        return pVague1.promesse;
      }
      return creerReponse({ status: 200, corps: {} });
    }));

    const { chargerConfigServeur } = await import('../src/config');
    await chargerConfigServeur();
    const { tenterRestaurationSession } = await import('../src/google');
    await tenterRestaurationSession();

    const { FournisseurEtat, useEtatGlobal } = await import('../src/etatGlobal');

    let dernierEtat: ReturnType<typeof useEtatGlobal> | null = null;
    function Sonde() {
      dernierEtat = useEtatGlobal();
      return createElement('div', { 'data-testid': 'sonde' }, dernierEtat.donnees ? 'charge' : 'vide');
    }

    render(createElement(FournisseurEtat, null, createElement(Sonde)));

    // Les deux vagues batchGet sont parties.
    await waitFor(() => {
      expect(urlsAppelees.filter((u) => u.includes('values:batchGet'))).toHaveLength(2);
    });
    expect(dernierEtat!.donnees).toBeNull();

    // Résolution de Vague 1 seule : donnees publié immédiatement avant Vague 2 !
    await act(async () => {
      pVague1.resoudre(creerReponse({
        status: 200,
        corps: {
          valueRanges: [
            { values: [['Dernier passage OK : 2026-07-06 14:12']] }, // Santé
            { values: [['TICK_MINUTES', '5']] }, // Réglages
            { values: [] }, // Télémétrie
            { values: [['TOTAL', '10', '2.5', '100 %']] }, // Coûts
            { values: [] }, // Copilote
            { values: [] }, // Signaux
            { values: [] }, // Entités
            { values: [] }, // Actions
            { values: [] }, // Liens
            { values: [] }, // Réorg
          ],
        },
      }));
    });

    await waitFor(() => {
      expect(dernierEtat!.donnees).not.toBeNull();
    });
    expect(dernierEtat!.donnees!.santeBrut).toEqual([['Dernier passage OK : 2026-07-06 14:12']]);
    expect(dernierEtat!.donnees!.coutsBrut).toEqual([['TOTAL', '10', '2.5', '100 %']]);
    expect(dernierEtat!.donnees!.index).toEqual([]);
    expect(dernierEtat!.chargementComplet).toBe(false);

    // Résolution de Vague 2 : fusion complète + snapshot sessionStorage propre.
    await act(async () => {
      pVague2.resoudre(creerReponse({
        status: 200,
        corps: {
          valueRanges: [
            { values: [['drive|f-1', '2026-07-06T14:00:00', 'Doc.pdf', '02 · Finances', '02 · Finances', 'classé', 'abc', '0.95']] },
            { values: [['2026-07-06T14:01:00', 'INFO', 'Pipeline', 'OK']] },
          ],
        },
      }));
    });

    await waitFor(() => {
      expect(dernierEtat!.chargementComplet).toBe(true);
    });
    expect(dernierEtat!.donnees!.index).toHaveLength(1);
    expect(dernierEtat!.donnees!.journalBrut).toHaveLength(1);
    expect(dernierEtat!.synchroA).toBeInstanceOf(Date);

    const snap = sessionStorage.getItem('driveai.etatSnapshot.v1') ?? '';
    expect(snap.length).toBeGreaterThan(10);
    expect(snap.length).toBeLessThan(1_500_000);
    expect(snap).not.toContain('jeton-secret-a-ne-pas-cacher');
  });

  it('hydrate instantanément depuis driveai.etatSnapshot.v1 et ignore un snapshot corrompu', async () => {
    // 1. Snapshot valide en sessionStorage : affichage t=0 avant même la fin de Vague 1.
    sessionStorage.setItem(
      'driveai.etatSnapshot.v1',
      JSON.stringify({
        v: 1,
        sauvegardeA: '2026-07-06T14:12:00.000Z',
        donnees: {
          index: [{ cle: 'drive|snap', traiteLe: '2026-07-06', fichier: 'Snap.pdf', domaine: '02 · Finances', chemin: '02 · Finances', statut: 'classé', confiance: '0.9' }],
          santeBrut: [['Dernier passage OK : 2026-07-06 14:12']],
          journalBrut: [['2026-07-06T14:12:00', 'INFO', 'Test', 'Snapshot']],
          reglagesBrut: [['TICK_MINUTES', '5']],
          telemetrieBrut: [],
          coutsBrut: [],
        },
      }),
    );

    const pJamais = creerPromesseControlee<Response>();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/config') return creerReponse({ status: 200, corps: { spreadsheetId: 's', webappUrl: '', webappSecret: '' } });
      if (url === '/api/refresh') return creerReponse({ status: 200, corps: { token: 't' } });
      return pJamais.promesse;
    }));

    const { chargerConfigServeur } = await import('../src/config');
    await chargerConfigServeur();
    const { tenterRestaurationSession } = await import('../src/google');
    await tenterRestaurationSession();
    const { FournisseurEtat, useEtatGlobal } = await import('../src/etatGlobal');

    let capture: ReturnType<typeof useEtatGlobal> | null = null;
    function Sonde() {
      capture = useEtatGlobal();
      return createElement('div', null, capture.donnees?.index[0]?.fichier ?? 'vide');
    }
    render(createElement(FournisseurEtat, null, createElement(Sonde)));

    expect(capture!.donnees).not.toBeNull();
    expect(capture!.donnees!.index[0].fichier).toBe('Snap.pdf');
    expect(capture!.synchroA?.toISOString()).toBe('2026-07-06T14:12:00.000Z');
    cleanup();

    // 2. Snapshot corrompu ou mauvaise version en sessionStorage → ignoré gracieusement (donnees = null).
    vi.resetModules();
    sessionStorage.setItem('driveai.etatSnapshot.v1', JSON.stringify({ v: 2, donnees: {} }));
    const modVersion = await import('../src/etatGlobal');
    let captureVersion: ReturnType<typeof modVersion.useEtatGlobal> | null = null;
    function SondeVersion() {
      captureVersion = modVersion.useEtatGlobal();
      return createElement('div', null, captureVersion.donnees ? 'ok' : 'null');
    }
    render(createElement(modVersion.FournisseurEtat, null, createElement(SondeVersion)));
    expect(captureVersion!.donnees).toBeNull();
    cleanup();

    vi.resetModules();
    sessionStorage.setItem('driveai.etatSnapshot.v1', '{corrompu');
    const mod2 = await import('../src/etatGlobal');
    let capture2: ReturnType<typeof mod2.useEtatGlobal> | null = null;
    function Sonde2() {
      capture2 = mod2.useEtatGlobal();
      return createElement('div', null, capture2.donnees ? 'ok' : 'null');
    }
    render(createElement(mod2.FournisseurEtat, null, createElement(Sonde2)));
    expect(capture2!.donnees).toBeNull();
  });

  it('gère le repli HTTP 400 Vague 1 (onglet optionnel absent) et borne le snapshot à 1,5 Mo', async () => {
    const grosTexte = 'x'.repeat(2000);
    const journalEnorme = Array.from({ length: 900 }, (_, i) => ['2026-07-06', 'INFO', 'Src', `${i}-${grosTexte}`]);
    let indexEnorme: string[][] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/config') return creerReponse({ status: 200, corps: { spreadsheetId: 's-400', webappUrl: '', webappSecret: '' } });
      if (url === '/api/refresh') return creerReponse({ status: 200, corps: { token: 't-400' } });
      if (url.includes('values:batchGet')) {
        if (url.includes(encodeURIComponent("'Index'!A2:H"))) {
          return creerReponse({
            status: 200,
            corps: {
              valueRanges: [
                { values: indexEnorme },
                { values: journalEnorme },
              ],
            },
          });
        }
        return creerReponse({ status: 400, corps: 'Unable to parse range: Signaux!A2:L' });
      }
      if (url.includes(encodeURIComponent('Santé!A2:A'))) {
        return creerReponse({ status: 200, corps: { values: [['Dernier passage OK : 2026-07-06 14:12']] } });
      }
      return creerReponse({ status: 400, corps: 'absent' });
    }));

    const { chargerConfigServeur } = await import('../src/config');
    await chargerConfigServeur();
    const { tenterRestaurationSession } = await import('../src/google');
    await tenterRestaurationSession();
    const { FournisseurEtat, useEtatGlobal } = await import('../src/etatGlobal');

    let etat: ReturnType<typeof useEtatGlobal> | null = null;
    function Sonde() {
      etat = useEtatGlobal();
      return createElement('div', null, etat.chargementComplet ? 'complet' : 'en-cours');
    }
    render(createElement(FournisseurEtat, null, createElement(Sonde)));

    await waitFor(() => expect(etat!.chargementComplet).toBe(true));
    expect(etat!.donnees!.santeBrut).toEqual([['Dernier passage OK : 2026-07-06 14:12']]);
    expect(etat!.donnees!.signauxBrut).toEqual([]);
    // Journal > 1,5 Mo a été tronqué à 250 lignes dans le snapshot.
    const snap = sessionStorage.getItem('driveai.etatSnapshot.v1') ?? '';
    expect(snap.length).toBeGreaterThan(0);
    expect(snap.length).toBeLessThanOrEqual(1_500_000);

    // Si même après réduction du journal la taille dépasse 1,5 Mo, le snapshot est retiré sans erreur.
    indexEnorme = Array.from({ length: 850 }, (_, i) => [`drive|f-${i}`, '2026-07-06', `Doc_${grosTexte}`, '02 · Finances', '02 · Finances', 'classé', 'abc', '0.9']);
    await act(async () => {
      await etat!.rafraichir(true);
    });
    expect(sessionStorage.getItem('driveai.etatSnapshot.v1')).toBeNull();
  });
});

describe('App.tsx — démarrage instantané si session + config en sessionStorage et révocation silencieuse', () => {
  it('démarre sans écran « Chargement… » si jeton + config sont en sessionStorage, et bascule sur connexion si 401', async () => {
    sessionStorage.setItem('driveai.jeton', 'jeton-f5');
    sessionStorage.setItem(
      'driveai.config.v1',
      JSON.stringify({ spreadsheetId: 'feuille-f5', webappUrl: '' }),
    );
    sessionStorage.setItem(
      'driveai.etatSnapshot.v1',
      JSON.stringify({
        v: 1,
        sauvegardeA: '2026-07-06T14:12:00.000Z',
        donnees: {
          index: [],
          santeBrut: [['Dernier passage OK : 2026-07-06 14:12']],
          journalBrut: [],
          reglagesBrut: [['TICK_MINUTES', '5']],
          telemetrieBrut: [],
          coutsBrut: [],
        },
      }),
    );

    const pApiConfig = creerPromesseControlee<Response>();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/config') return pApiConfig.promesse;
      if (url.includes('values:batchGet')) {
        return creerReponse({ status: 200, corps: { valueRanges: [] } });
      }
      return creerReponse({ status: 200, corps: {} });
    }));

    const { App } = await import('../src/App');
    render(createElement(App));

    // Rendu immédiat de la coquille sans « Chargement… ».
    expect(screen.queryByText('Chargement…')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeDefined();

    // Si la revalidation silencieuse /api/config renvoie 401 → retour à l'écran de connexion + purge caches.
    await act(async () => {
      pApiConfig.resoudre(creerReponse({ status: 401, corps: { erreur: 'Aucune session' } }));
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Se connecter avec Google' })).toBeDefined();
    });
    expect(sessionStorage.getItem('driveai.jeton')).toBeNull();
    expect(sessionStorage.getItem('driveai.config.v1')).toBeNull();
    expect(sessionStorage.getItem('driveai.etatSnapshot.v1')).toBeNull();
  });
});
