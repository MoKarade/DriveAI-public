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

describe('etatGlobal.tsx — cache non nominatif (ADR-0007) et chargement en 2 vagues', () => {
  it('publie immédiatement après Vague 1, fusionne Vague 2 et ne stocke AUCUN nom de fichier/onglet nominatif en sessionStorage', async () => {
    const pVague1 = creerPromesseControlee<Response>();
    const pVague2 = creerPromesseControlee<Response>();
    const urlsAppelees: string[] = [];

    // Ancienne clé héritée : doit être purgée pour éviter toute fuite ADR-0007.
    sessionStorage.setItem('driveai.etatSnapshot.v1', '{"legacy":true}');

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

    const rendu = render(createElement(FournisseurEtat, null, createElement(Sonde)));

    // Les deux vagues batchGet sont parties.
    await waitFor(() => {
      expect(urlsAppelees.filter((u) => u.includes('values:batchGet'))).toHaveLength(2);
    });
    expect(dernierEtat!.donnees).toBeNull();
    expect(sessionStorage.getItem('driveai.etatSnapshot.v1')).toBeNull();

    // Résolution de Vague 1 seule : donnees publié immédiatement avant Vague 2 !
    await act(async () => {
      pVague1.resoudre(creerReponse({
        status: 200,
        corps: {
          valueRanges: [
            { values: [['Dernier passage OK : 2026-07-06 14:12']] }, // Santé
            { values: [['TICK_MINUTES', '5']] }, // Réglages
            { values: [['llm_cout_mois', '16.42', '$', '']] }, // Télémétrie
            { values: [['TOTAL', '10', '2.5', '100 %']] }, // Coûts
            { values: [['cop-1', '2026-07-06', 'carte', 'cascade', '02 · Finances', '02 · Finances', 'Facture Hydro-Québec', '{}', 'proposé', '1']] }, // Copilote
            { values: [['f-009', 'Reçu clinique', 'Clinique Exemple', '05 · Santé', '05 · Santé/Reçus', '2026-07-01', '', '125', 'CAD', '', '', 'a-reclamer']] }, // Signaux
            { values: [['Hydro-Québec', '02 · Finances', '', 'Compte', 'validée', '', '2026-07-05', '', '4']] }, // Entités
            { values: [['act-1', '2026-07-06', 'drive-deplacer', 'f-1', '{}', '{}', 'appliqué', 'Relevé_Bellerives']] }, // Actions
            { values: [['2026-07-06', 'fil-1', 'msg-1', 'facture@exemple.test', '02 · Finances', '02 · Finances', 'f-1', '2026-06-28_Relevé_Bellerives.pdf']] }, // Liens
            { values: [['r1', 'action', 'd-1', '02 · Finances/Relevé_Bellerives', '02 · Finances/Archives', 'proposé', '', '2026-07-06']] }, // Réorg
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

    // Résolution de Vague 2 : fusion complète + snapshot strictement non nominatif.
    await act(async () => {
      pVague2.resoudre(creerReponse({
        status: 200,
        corps: {
          valueRanges: [
            { values: [['drive|f-002', '2026-07-06T14:00:00', '2026-06-28_Relevé_Bellerives.pdf', '02 · Finances', '02 · Finances', 'classé', 'abc', '0.95']] },
            { values: [['2026-07-06T14:01:00', 'INFO', 'Pipeline', 'Hydro-Québec classé']] },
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

    // ADR-0007 : sessionStorage ne contient QUE santeBrut, reglagesBrut, telemetrieBrut, coutsBrut.
    const snap = sessionStorage.getItem('driveai.santeRapide.v1') ?? '';
    expect(snap.length).toBeGreaterThan(10);
    expect(snap.length).toBeLessThan(1_500_000);
    const parsed = JSON.parse(snap) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['coutsBrut', 'reglagesBrut', 'santeBrut', 'sauvegardeA', 'telemetrieBrut', 'v']);
    expect(snap).not.toMatch(/Relevé_Bellerives|Hydro-Québec|Clinique Exemple|facture@exemple\.test|jeton-secret-a-ne-pas-cacher/i);
    const toutSession = JSON.stringify(sessionStorage);
    expect(toutSession).not.toMatch(/Relevé_Bellerives|Hydro-Québec|Clinique Exemple|facture@exemple\.test/i);
    expect(sessionStorage.getItem('driveai.etatSnapshot.v1')).toBeNull();

    // Un remontage dans la même session utilise le cache mémoire complet, puis driveai:deconnexion le purge.
    rendu.unmount();
    let etatRemonte: ReturnType<typeof useEtatGlobal> | null = null;
    function SondeRemonte() {
      etatRemonte = useEtatGlobal();
      return createElement('div', null, etatRemonte.donnees?.index[0]?.fichier ?? '');
    }
    const r2 = render(createElement(FournisseurEtat, null, createElement(SondeRemonte)));
    expect(etatRemonte!.donnees?.index[0]?.fichier).toBe('2026-06-28_Relevé_Bellerives.pdf');
    r2.unmount();

    window.dispatchEvent(new Event('driveai:deconnexion'));
    let etatApresDeconnexion: ReturnType<typeof useEtatGlobal> | null = null;
    function SondeApres() {
      etatApresDeconnexion = useEtatGlobal();
      return createElement('div', null, etatApresDeconnexion.donnees?.index[0]?.fichier ?? 'aucun');
    }
    render(createElement(FournisseurEtat, null, createElement(SondeApres)));
    // Plus d'Index en mémoire : seul le snapshot technique santeRapide (index: []) reste hydratable.
    expect(etatApresDeconnexion!.donnees?.index).toEqual([]);
  });

  it('hydrate instantanément depuis driveai.santeRapide.v1 et ignore un snapshot corrompu', async () => {
    // 1. Snapshot technique valide en sessionStorage : affichage t=0 avant même la fin de Vague 1.
    sessionStorage.setItem(
      'driveai.santeRapide.v1',
      JSON.stringify({
        v: 1,
        sauvegardeA: '2026-07-06T14:12:00.000Z',
        santeBrut: [['Dernier passage OK : 2026-07-06 14:12']],
        reglagesBrut: [['TICK_MINUTES', '5']],
        telemetrieBrut: [['llm_cout_mois', '10.00', '$', '']],
        coutsBrut: [['TOTAL', '10', '10.00', '100 %']],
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
      return createElement('div', null, capture.donnees?.santeBrut[0]?.[0] ?? 'vide');
    }
    render(createElement(FournisseurEtat, null, createElement(Sonde)));

    expect(capture!.donnees).not.toBeNull();
    expect(capture!.donnees!.santeBrut[0][0]).toBe('Dernier passage OK : 2026-07-06 14:12');
    expect(capture!.donnees!.index).toEqual([]);
    expect(capture!.synchroA?.toISOString()).toBe('2026-07-06T14:12:00.000Z');
    cleanup();

    // 2. Snapshot corrompu ou mauvaise version en sessionStorage → ignoré gracieusement (donnees = null).
    vi.resetModules();
    sessionStorage.setItem('driveai.santeRapide.v1', JSON.stringify({ v: 2, santeBrut: [] }));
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
    sessionStorage.setItem('driveai.santeRapide.v1', '{corrompu');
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
    let santeEnorme = [['Dernier passage OK : 2026-07-06 14:12']];

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/config') return creerReponse({ status: 200, corps: { spreadsheetId: 's-400', webappUrl: '', webappSecret: '' } });
      if (url === '/api/refresh') return creerReponse({ status: 200, corps: { token: 't-400' } });
      if (url.includes('values:batchGet')) {
        if (url.includes(encodeURIComponent("'Index'!A2:H"))) {
          return creerReponse({
            status: 200,
            corps: { valueRanges: [{ values: [] }, { values: [] }] },
          });
        }
        return creerReponse({ status: 400, corps: 'Unable to parse range: Signaux!A2:L' });
      }
      if (url.includes(encodeURIComponent('Santé!A2:A'))) {
        return creerReponse({ status: 200, corps: { values: santeEnorme } });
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
    const snap = sessionStorage.getItem('driveai.santeRapide.v1') ?? '';
    expect(snap.length).toBeGreaterThan(0);
    expect(snap.length).toBeLessThanOrEqual(1_500_000);

    // Si le snapshot technique dépasse 1,5 Mo, il est retiré sans erreur.
    santeEnorme = Array.from({ length: 850 }, (_, i) => [`Ligne-${i}-${grosTexte}`]);
    await act(async () => {
      await etat!.rafraichir(true);
    });
    expect(sessionStorage.getItem('driveai.santeRapide.v1')).toBeNull();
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
      'driveai.santeRapide.v1',
      JSON.stringify({
        v: 1,
        sauvegardeA: '2026-07-06T14:12:00.000Z',
        santeBrut: [['Dernier passage OK : 2026-07-06 14:12']],
        reglagesBrut: [['TICK_MINUTES', '5']],
        telemetrieBrut: [],
        coutsBrut: [],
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
    expect(sessionStorage.getItem('driveai.santeRapide.v1')).toBeNull();
    expect(sessionStorage.getItem('driveai.etatSnapshot.v1')).toBeNull();
  });
});

describe('etatGlobal.tsx — veille légère par passe (30 s et visibilitychange, #109)', () => {
  it('ouvre Télémétrie!A2:D, détecte les nouvelles passes sans relire Index quand inchangé et rafraîchit auto', async () => {
    vi.useFakeTimers();
    const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    let etatVisibilite: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => etatVisibilite,
    });

    let passeCourante = '2026-07-06 14:12';
    let docClasseCourant = '10';
    const batchUrls: string[] = [];

    try {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url === '/api/config') {
          return creerReponse({ status: 200, corps: { spreadsheetId: 'sheet-veille', webappUrl: '', webappSecret: '' } });
        }
        if (url === '/api/refresh') {
          return creerReponse({ status: 200, corps: { token: 't-veille' } });
        }
        if (url.includes('values:batchGet')) {
          batchUrls.push(url);
          if (url.includes(encodeURIComponent("'Index'!A2:H"))) {
            return creerReponse({
              status: 200,
              corps: {
                valueRanges: [
                  { values: [['drive|d1', '2026-07-06T14:00:00', 'Doc.pdf', '02 · Finances', '02 · Finances', 'classé', 'h1', '0.95']] },
                  { values: [] },
                ],
              },
            });
          }
          if (!url.includes(encodeURIComponent("'Réglages'!A2:B2"))) {
            // Veille légère : Santé + Télémétrie uniquement
            return creerReponse({
              status: 200,
              corps: {
                valueRanges: [
                  { values: [[`Dernier passage OK : ${passeCourante}`]] },
                  { values: [['suivi_doc_classe', docClasseCourant, 'docs', passeCourante]] },
                ],
              },
            });
          }
          // Vague 1 complète
          return creerReponse({
            status: 200,
            corps: {
              valueRanges: [
                { values: [[`Dernier passage OK : ${passeCourante}`]] },
                { values: [['TICK_MINUTES', '5']] },
                { values: [['suivi_doc_classe', docClasseCourant, 'docs', passeCourante]] },
                { values: [['TOTAL', '10', '2.5', '100 %']] },
                { values: [] },
                { values: [] },
                { values: [] },
                { values: [] },
                { values: [] },
                { values: [] },
              ],
            },
          });
        }
        return creerReponse({ status: 200, corps: {} });
      }));

      const { chargerConfigServeur } = await import('../src/config');
      await chargerConfigServeur();
      const { tenterRestaurationSession } = await import('../src/google');
      await tenterRestaurationSession();
      const { FournisseurEtat, useEtatGlobal } = await import('../src/etatGlobal');

      let capture: ReturnType<typeof useEtatGlobal> | null = null;
      function SondeVeille() {
        capture = useEtatGlobal();
        return createElement('div', null, capture.donnees?.santeBrut[0]?.[0] ?? 'vide');
      }

      const vue = render(createElement(FournisseurEtat, null, createElement(SondeVeille)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });

      expect(capture!.chargementComplet).toBe(true);
      expect(capture!.donnees!.telemetrieBrut[0][1]).toBe('10');
      expect(batchUrls[0]).toContain(encodeURIComponent("'Télémétrie'!A2:D"));
      expect(batchUrls[0]).not.toContain('A2%3AD30');

      const appelsApresInit = batchUrls.length;

      // 1. Onglet caché : aucun appel réseau sur le timer de 30 s
      etatVisibilite = 'hidden';
      passeCourante = '2026-07-06 14:17';
      docClasseCourant = '25';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(batchUrls.length).toBe(appelsApresInit);

      // 2. Retour sur onglet visible : veille légère détecte 14:17 et déclenche rafraichir(true)
      etatVisibilite = 'visible';
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(batchUrls.length).toBeGreaterThan(appelsApresInit);
      expect(capture!.donnees!.santeBrut[0][0]).toBe('Dernier passage OK : 2026-07-06 14:17');
      expect(capture!.donnees!.telemetrieBrut[0][1]).toBe('25');

      // 3. Prochain tick 30 s avec nouvelle passe 14:22 : nouvelle détection et relecture
      const avantTimer30s = batchUrls.length;
      passeCourante = '2026-07-06 14:22';
      docClasseCourant = '31';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(batchUrls.length).toBeGreaterThan(avantTimer30s);
      expect(capture!.donnees!.telemetrieBrut[0][1]).toBe('31');

      vue.unmount();
    } finally {
      if (origVisibility) {
        Object.defineProperty(document, 'visibilityState', origVisibility);
      } else {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      }
      vi.useRealTimers();
    }
  });
});
