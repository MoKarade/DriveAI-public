// @vitest-environment jsdom
/**
 * assistant.test.ts — tests unitaires et DOM pour `assistant.ts` et `RenduVisuelAssistant.tsx`.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import {
  SUGGESTIONS_ASSISTANT,
  construireSrcDocMiniApp,
  estRequeteAnalytiqueLocale,
  fusionnerReponseAssistant,
  genererMiniAppLocale,
  repondreLocalementAssistant,
  validerActionAssistant,
  type DonneesAssistant,
  type VisuelAssistant,
} from '../src/assistant';
import { RenduVisuelAssistant } from '../src/composants/RenduVisuelAssistant';
import { interpreterIndex } from '../src/etat';

function donneesTest(): DonneesAssistant {
  return {
    index: interpreterIndex([
      ['drive|f-1', '2026-07-06T12:00:00', '2026-07-01_Facture_Hydro.pdf', '02 · Finances', '02 · Finances/2026', 'classé', 'abc', '0.95'],
      ['drive|f-2', '2026-07-06T11:00:00', '2026-06-20_Bail.pdf', '03 · Logement & véhicule', '03 · Logement & véhicule/Logement', 'classé', 'def', '0.92'],
      ['drive|f-3', '2026-07-06T10:00:00', 'Scan_Flou.pdf', '00 · À trier', '00 · À trier', 'à trier', '', ''],
      ['drive|f-4', '2026-07-06T09:00:00', 'Facture_Inconnue.pdf', '02 · Finances', '02 · Finances', 'à vérifier', '', ''],
      ['drive|f-5', '2026-07-06T08:00:00', 'Note.pdf', '08 · Perso', '08 · Perso', 'manuel', '', ''],
      ['drive|f-6', '2026-07-06T07:00:00', 'Corrompu.pdf', '02 · Finances', '02 · Finances', 'erreur', '', ''],
      ['drive|f-7', '2026-07-06T06:00:00', 'Suppr.pdf', '02 · Finances', '02 · Finances', 'corbeillé', '', ''],
    ]),
    santeBrut: [
      ['Dernier passage OK : 2026-07-06 14:12'],
      ['Coût LLM 2026-07 : 4.20 $  (820 appels)  ·  cible < 10 $/mois'],
    ],
    journalBrut: [],
    reglagesBrut: [['TICK_MINUTES', '5']],
    telemetrieBrut: [
      ['llm_cout_mois', '4.20', '$', 'Plafond 10 $'],
      ['llm_appels_mois', '820', 'appels', ''],
    ],
    coutsBrut: [
      ['TOTAL LLM 2026-07', '820', '4.20', '100 %'],
      ['rattrapage-piece', '500', '3.10', '73.8 %'],
      ['tri-gmail', '320', '1.10', '26.2 %'],
    ],
    copiloteBrut: [
      ['c-remb', '2026-07-06', 'carte', 'remboursement', '05 · Santé', '05 · Santé/Reçus', 'Remboursement Clinique', '{"ids":["f-s1"],"montantTotal":125,"devise":"CAD"}', 'proposé', '0'],
      ['c-exp', '2026-07-06', 'carte', 'expiration', '03 · Logement & véhicule', '03 · Logement & véhicule', 'Renouvellement assurance', '{"fileId":"f-2","dateExpiration":"2026-08-20"}', 'proposé', '0'],
      ['c-fac', '2026-07-06', 'carte', 'facture-hausse', '02 · Finances', '02 · Finances', 'Hausse Cablonet', '{"fileId":"f-1","montant":89,"devise":"CAD"}', 'proposé', '0'],
      ['c-imm', '2026-07-06', 'carte', 'expiration', '04 · Immigration', '04 · Immigration/Permis', 'Permis Immigration', '{"fileId":"f-imm"}', 'proposé', '0'],
    ],
    signauxBrut: [
      ['f-s1', 'Reçu clinique', 'Clinique', '05 · Santé', '05 · Santé/Reçus', '2026-07-01', '', '125', 'CAD', '', '', 'a-reclamer'],
      ['f-s2', 'Passeport', 'IRCC', '04 · Immigration', '04 · Immigration', '2025-01-01', '2026-09-10', '', 'CAD', '', '', ''],
    ],
  };
}

describe('assistant.ts — validation d’actions et sécurité CSP', () => {
  it('validerActionAssistant autorise uniquement les 5 types sûrs et bloque suppression / 04 · Immigration / Anna', () => {
    expect(SUGGESTIONS_ASSISTANT).toHaveLength(4);

    expect(validerActionAssistant({ type: 'ouvrir-vue', libelle: 'Voir Documents', params: { vue: 'documents' } })).toBe(true);
    expect(validerActionAssistant({ type: 'lancer-passage', libelle: 'Lancer un passage', params: {} })).toBe(true);
    expect(validerActionAssistant({ type: 'creer-regle', libelle: 'Créer règle', params: { phrase: 'Classer factures Hydro dans Finances' } })).toBe(true);
    expect(validerActionAssistant({ type: 'creer-pack', libelle: 'Créer pack', params: { pack: 'logement', fileIds: ['f-1', 'f-2'] } })).toBe(true);
    expect(validerActionAssistant({ type: 'executer-carte', libelle: 'Marquer réclamé', params: { id: 'c-remb', decision: 'reclame' } })).toBe(true);

    // Rejets structurels et types non autorisés
    expect(validerActionAssistant(null)).toBe(false);
    expect(validerActionAssistant([])).toBe(false);
    expect(validerActionAssistant({ type: 'supprimer-fichier', libelle: 'Supprimer', params: {} })).toBe(false);
    expect(validerActionAssistant({ type: 'ouvrir-vue', libelle: '', params: { vue: 'documents' } })).toBe(false);
    expect(validerActionAssistant({ type: 'ouvrir-vue', libelle: 'Vue', params: [] as unknown as Record<string, string> })).toBe(false);
    expect(validerActionAssistant({ type: 'ouvrir-vue', libelle: 'Vue', params: { vue: 'inconnue' } })).toBe(false);
    expect(validerActionAssistant({ type: 'executer-carte', libelle: 'Act', params: { id: '' } })).toBe(false);
    expect(validerActionAssistant({ type: 'executer-carte', libelle: 'Act', params: { id: 'c1', decision: 'detruire' } })).toBe(false);
    expect(validerActionAssistant({ type: 'creer-regle', libelle: 'R', params: { phrase: 'abc' } })).toBe(false);
    expect(validerActionAssistant({ type: 'creer-pack', libelle: 'P', params: { pack: '' } })).toBe(false);
    expect(validerActionAssistant({ type: 'lancer-passage', libelle: 'Test', params: { n: 123 as unknown as string } })).toBe(false);
    expect(validerActionAssistant({ type: 'creer-pack', libelle: 'Pack', params: { pack: 'log', fileIds: [123 as unknown as string] } })).toBe(false);

    // Garde-fous DriveAI stricts : suppression, 04 · Immigration, Anna
    expect(validerActionAssistant({ type: 'executer-carte', libelle: 'Supprimer le dossier', params: { id: 'c1' } })).toBe(false);
    expect(validerActionAssistant({ type: 'executer-carte', libelle: 'Mettre à la corbeille', params: { id: 'c1' } })).toBe(false);
    expect(validerActionAssistant({ type: 'creer-regle', libelle: 'Règle', params: { phrase: 'Classer dans 04 · Immigration/Permis' } })).toBe(false);
    expect(validerActionAssistant({ type: 'creer-pack', libelle: 'Pack Anna', params: { pack: 'anna', fileIds: ['f1'] } })).toBe(false);
  });

  it('construireSrcDocMiniApp injecte la CSP stricte sans script et neutralise via DOMParser script, on*, base, URLs externes et javascript:', () => {
    const brut = `
      <base href="https://evil.example/">
      <meta http-equiv="Content-Security-Policy" content="default-src *">
      <link rel="stylesheet" href="https://evil.example/a.css">
      <style>@import url('https://evil.example/b.css');</style>
      <script src="https://cdn.example/evil.js"></script >
      <script>alert(1);</script >
      <sc<script>ript>alert(2)</script>
      <a href="https://evil.example/phish" onclick="steal()" srcdoc="<p>x</p>">x</a>
      <a href="  java&#x09;script:alert(1)">y</a>
      <a href="vbscript:msgbox(1)">vb</a>
      <a href="#section-1">ancre</a>
      <a href="//evil.example/proto">z</a>
      <a href="data:text/html,<script>1</script>">d</a>
      <img src="https://evil.example/px.png" onload="x()">
      <img src="data:image/png;base64,AAAA" alt="ok">
      <div style="background:url('https://evil.example/bg.png')">ok</div>
      <p>Contenu sûr</p>
    `;
    const doc = construireSrcDocMiniApp(brut, 'Test <MiniApp>', 'fr');
    expect(doc).toContain('<!doctype html><html lang="fr">');
    expect(doc).toContain('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:;" />');
    expect(doc).toContain('<title>Test &lt;MiniApp&gt;</title>');
    expect(doc).not.toContain('<base');
    expect(doc).not.toContain('<link');
    expect(doc).not.toContain('<script');
    expect(doc).not.toContain('</script');
    expect(doc).not.toMatch(/\bonclick\b|\bonload\b|\bsrcdoc\b/i);
    expect(doc).not.toContain('default-src *');
    expect(doc).not.toMatch(/https?:\/\//i);
    expect(doc).not.toMatch(/javascript\s*:|vbscript\s*:/i);
    expect(doc).not.toContain('data:text/html');
    expect(doc).toContain('href="#section-1"');
    expect(doc).toContain('data:image/png;base64,AAAA');
    expect(doc).toContain('Contenu sûr');

    // Repli si DOMParser est absent (ex. contexte Node pur)
    vi.stubGlobal('DOMParser', undefined);
    try {
      const repli = construireSrcDocMiniApp('<script>alert(1)</script>', 'Repli', 'en');
      expect(repli).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(repli).not.toContain('<script>');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('assistant.ts — moteur local < 5 ms, mini-apps et fusion IA', () => {
  it('repondreLocalementAssistant génère dashboard, graphiques, tableaux, mini-apps et réponses en FR et EN', () => {
    const d = donneesTest();
    expect(estRequeteAnalytiqueLocale('Dashboard')).toBe(true);
    expect(estRequeteAnalytiqueLocale('Graphique des domaines')).toBe(true);
    expect(estRequeteAnalytiqueLocale('Mini-app budget')).toBe(true);
    expect(estRequeteAnalytiqueLocale('Où est mon bail ?')).toBe(false);
    expect(estRequeteAnalytiqueLocale('')).toBe(false);

    // Dashboard FR & EN
    const dashFr = repondreLocalementAssistant('Affiche un dashboard complet', d, 'fr');
    expect(dashFr.intention).toBe('dashboard');
    expect(dashFr.visuel?.type).toBe('dashboard');
    expect(dashFr.donneesUtilisees).toEqual(['Index', 'Santé', 'Télémétrie', 'Coûts', 'Copilote', 'Signaux']);
    expect(dashFr.actions.every(validerActionAssistant)).toBe(true);

    const dashEn = repondreLocalementAssistant('Show overview summary', d, 'en');
    expect(dashEn.visuel?.type).toBe('dashboard');
    expect(dashEn.reponse).toContain('Live summary');

    // Graphique domaines, budget et statuts
    const gDom = repondreLocalementAssistant('Graphique des documents par domaine', d, 'fr');
    expect(gDom.visuel).toMatchObject({ type: 'graphique', variante: 'barre' });

    const gBud = repondreLocalementAssistant('Graphique budget coûts Gemini', d, 'fr');
    expect(gBud.visuel).toMatchObject({ type: 'graphique', variante: 'barre-h', unite: '$' });

    const gStat = repondreLocalementAssistant('Graphique anneau des statuts', d, 'en');
    expect(gStat.visuel).toMatchObject({ type: 'graphique', variante: 'anneau' });

    // Tableaux coûts & factures/expirations
    const tCout = repondreLocalementAssistant('Tableau des coûts IA', d, 'fr');
    expect(tCout.visuel).toMatchObject({ type: 'tableau', titre: 'Détail des coûts LLM' });

    const tFac = repondreLocalementAssistant('Tableau des factures et expirations', d, 'en');
    expect(tFac.visuel?.type).toBe('tableau');

    // Mini-apps budget, signaux (FR & EN), domaines (FR & EN)
    const mBud = repondreLocalementAssistant('Mini-app budget IA', d, 'fr');
    expect(mBud.visuel?.type).toBe('mini-app');
    const mBudEn = repondreLocalementAssistant('AI budget simulator', d, 'en');
    expect(mBudEn.visuel?.type).toBe('mini-app');
    const mSig = repondreLocalementAssistant('Simulateur factures et remboursements', d, 'en');
    expect(mSig.visuel?.type).toBe('mini-app');
    const mSigFr = repondreLocalementAssistant('Simulateur factures et remboursements', d, 'fr');
    expect(mSigFr.visuel?.type).toBe('mini-app');
    const mDom = genererMiniAppLocale('domaines', d, 'fr');
    expect(mDom.type).toBe('mini-app');
    expect(genererMiniAppLocale('domaines', d, 'en').type).toBe('mini-app');

    // Cascade action branch (sans remboursement) + coût élevé (>= 8 et >= 10)
    const dCascade: DonneesAssistant = {
      ...d,
      telemetrieBrut: [['llm_cout_mois', '10.50', '$', '']],
      copiloteBrut: [
        ['c-cas', '2026-07-06', 'carte', 'cascade', '02 · Finances', '02 · Finances/Banque', 'Regrouper Banque', '{"ids":["f-1"]}', 'proposé', '0'],
      ],
      signauxBrut: [],
    };
    const rCas = repondreLocalementAssistant('Dashboard', dCascade, 'en');
    expect(rCas.actions.some((a) => a.type === 'executer-carte')).toBe(true);
    const dWarn: DonneesAssistant = { ...dCascade, telemetrieBrut: [['llm_cout_mois', '8.50', '$', '']] };
    expect(repondreLocalementAssistant('Dashboard', dWarn, 'fr').visuel?.type).toBe('dashboard');

    // Requête générale documentaire (match & sans match)
    const genMatch = repondreLocalementAssistant('Trouve facture hydro', d, 'fr');
    expect(genMatch.visuel).toBeNull();
    expect(genMatch.reponse).toContain('2026-07-01_Facture_Hydro.pdf');

    const genVide = repondreLocalementAssistant('Question quelconque sans mot clé index', d, 'en');
    expect(genVide.visuel).toBeNull();
    expect(genVide.reponse).toContain('Current status');
  });

  it('gère les données vides sans NaN ni fausse métrique', () => {
    const vide: DonneesAssistant = {
      index: [],
      santeBrut: [],
      journalBrut: [],
      reglagesBrut: [],
      telemetrieBrut: [],
      coutsBrut: [],
    };
    const rDash = repondreLocalementAssistant('dashboard', vide, 'fr');
    expect(rDash.visuel?.type).toBe('dashboard');
    expect(JSON.stringify(rDash)).not.toContain('NaN');
    expect(repondreLocalementAssistant('graphique budget', vide, 'en').visuel?.type).toBe('graphique');
    expect(repondreLocalementAssistant('graphique statuts', vide, 'en').visuel?.type).toBe('graphique');
    expect(repondreLocalementAssistant('graphique domaines', vide, 'en').visuel?.type).toBe('graphique');
    expect(repondreLocalementAssistant('tableau couts', vide, 'fr').visuel?.type).toBe('tableau');
    expect(repondreLocalementAssistant('tableau factures', vide, 'fr').visuel?.type).toBe('tableau');
  });

  it('fusionnerReponseAssistant valide visuels, actions, sources Drive et secourt en local si API échoue', () => {
    const d = donneesTest();

    // Échec API -> repli local + sources Index
    const sec = fusionnerReponseAssistant('Facture Hydro', d, 'fr', null);
    expect(sec.sourceMode).toBe('local');
    expect(sec.sources[0]?.nom).toBe('2026-07-01_Facture_Hydro.pdf');

    // Réponse IA avec visuel + actions mixtes (1 valide, 1 interdite) + sources mixtes
    const ok = fusionnerReponseAssistant('Graphique domaines', d, 'fr', {
      ok: true,
      reponse: 'Analyse terminée.',
      llmUtilise: true,
      modele: 'gemini-4-hydrogen',
      visuel: {
        type: 'graphique',
        titre: 'Courbe mensuelle',
        variante: 'ligne',
        unite: '$',
        series: [{ label: 'Juin', valeur: 3.1 }, { label: 'Juil', valeur: 4.2, ton: 'ok' }],
      },
      sources: [
        { nom: 'Bail.pdf', lien: 'https://drive.google.com/file/d/f-2/view' },
        { nom: 'Mauvais', lien: 'javascript:alert(1)' },
      ],
      actions: [
        { type: 'ouvrir-vue', libelle: 'Voir Documents', params: { vue: 'documents' } },
        { type: 'creer-regle', libelle: 'Supprimer Anna', params: { phrase: 'Supprimer 04 · Immigration' } },
      ],
    });
    expect(ok.sourceMode).toBe('ia');
    expect(ok.modele).toBe('gemini-4-hydrogen');
    expect(ok.visuel?.type).toBe('graphique');
    expect(ok.sources).toHaveLength(1);
    expect(ok.actions).toHaveLength(1);

    // Visuel invalide côté API -> secouru par visuel local pour une question dashboard
    const fallbackVis = fusionnerReponseAssistant('Dashboard', d, 'fr', {
      ok: true,
      reponse: 'Ok',
      visuel: { type: 'graphique', titre: '', variante: 'barre', series: [] } as unknown as VisuelAssistant,
    });
    expect(fallbackVis.visuel?.type).toBe('dashboard');

    // Validation tableau / dashboard / mini-app API
    const dashApi = fusionnerReponseAssistant('Test', d, 'fr', {
      ok: true,
      reponse: 'D',
      visuel: {
        type: 'dashboard',
        titre: 'Dash API',
        kpis: [{ label: 'Total', valeur: '10', detail: 'ok', ton: 'ok' }],
        graphique: { titre: 'G', variante: 'barre', unite: 'u', series: [{ label: 'A', valeur: 2 }] },
        tableau: { colonnes: ['Col'], lignes: [['Val']] },
      },
    });
    expect(dashApi.visuel?.type).toBe('dashboard');

    const tabApi = fusionnerReponseAssistant('Test', d, 'fr', {
      ok: true,
      reponse: 'T',
      visuel: { type: 'tableau', titre: 'Tab', sousTitre: 'Sous', colonnes: ['A'], lignes: [['1']] },
    });
    expect(tabApi.visuel?.type).toBe('tableau');

    const appApi = fusionnerReponseAssistant('Test', d, 'fr', {
      ok: true,
      reponse: 'M',
      visuel: { type: 'mini-app', titre: 'App', description: 'Desc', html: '<p>Hi</p>' },
    });
    expect(appApi.visuel?.type).toBe('mini-app');

    // Cas limites validation visuels API + repli sources > 4 et mots courts
    const dBeaucoup: DonneesAssistant = {
      ...d,
      index: interpreterIndex([
        ['drive|f-a', '2026-07-06', 'Facture_1.pdf', '02 · Finances', '02 · Finances', 'classé', '', ''],
        ['drive|f-b', '2026-07-06', 'Facture_2.pdf', '02 · Finances', '02 · Finances', 'classé', '', ''],
        ['drive|f-c', '2026-07-06', 'Facture_3.pdf', '02 · Finances', '02 · Finances', 'classé', '', ''],
        ['drive|f-d', '2026-07-06', 'Facture_4.pdf', '02 · Finances', '02 · Finances', 'classé', '', ''],
        ['drive|f-e', '2026-07-06', 'Facture_5.pdf', '02 · Finances', '02 · Finances', 'classé', '', ''],
      ]),
    };
    expect(fusionnerReponseAssistant('Facture', dBeaucoup, 'fr', null).sources).toHaveLength(4);
    expect(fusionnerReponseAssistant('ok', dBeaucoup, 'fr', { ok: false }).sources).toHaveLength(0);

    const visuelsInvalides: unknown[] = [
      null,
      [],
      { type: 'graphique', titre: '   ', variante: 'barre', series: [] },
      { type: 'graphique', titre: 'G', variante: 'inconnue', series: [{ label: 'A', valeur: 1 }] },
      { type: 'graphique', titre: 'G', variante: 'barre', series: [null] },
      { type: 'tableau', titre: 'T', colonnes: 'bad', lignes: [] },
      { type: 'tableau', titre: 'T', colonnes: [''], lignes: [] },
      { type: 'dashboard', titre: 'D', kpis: [] },
      { type: 'dashboard', titre: 'D', kpis: [null] },
      { type: 'mini-app', titre: 'M', html: '   ' },
      { type: 'inconnu', titre: 'X' },
    ];
    for (const v of visuelsInvalides) {
      expect(fusionnerReponseAssistant('Question', d, 'fr', { ok: true, reponse: 'Ok', visuel: v as VisuelAssistant }).visuel).toBeNull();
    }
    const dashPartiel = fusionnerReponseAssistant('Question', d, 'fr', {
      ok: true,
      reponse: 'Ok',
      visuel: {
        type: 'dashboard',
        titre: 'Partiel',
        kpis: [{ label: '', valeur: '' }],
        graphique: { titre: '', variante: 'barre', series: [] },
        tableau: { colonnes: [], lignes: [] },
      },
    });
    expect(dashPartiel.visuel?.type).toBe('dashboard');
  });
});

describe('RenduVisuelAssistant.tsx — rendu DOM, SVG, dashboard, tableau et mini-app sandboxée', () => {
  afterEach(() => {
    cleanup();
  });

  it('rend les 4 variantes SVG, dashboard, tableau et mini-app sandboxée sans allow-same-origin', () => {
    const variantes: Array<VisuelAssistant> = [
      {
        type: 'graphique',
        titre: 'Barres V',
        sousTitre: 'Sous-titre V',
        variante: 'barre',
        unite: 'docs',
        series: [{ label: '02 · Finances très long', valeur: 12, ton: 'accent' }, { label: '05 · Santé', valeur: 5 }],
      },
      {
        type: 'graphique',
        titre: 'Barres H',
        variante: 'barre-h',
        unite: '$',
        series: [{ label: 'Poste A', valeur: 4.5, ton: 'ok' }],
      },
      {
        type: 'graphique',
        titre: 'Courbe',
        variante: 'ligne',
        series: [{ label: 'S1', valeur: 3 }, { label: 'S2', valeur: 8, ton: 'attn' }],
      },
      {
        type: 'graphique',
        titre: 'Anneau',
        variante: 'anneau',
        series: [{ label: 'Classés', valeur: 8, ton: 'ok' }, { label: 'Erreurs', valeur: 2, ton: 'crit' }],
      },
      {
        type: 'tableau',
        titre: 'Tableau test',
        sousTitre: 'Détails',
        colonnes: ['Nom', 'Statut'],
        lignes: [['Bail.pdf', 'classé'], ['Inconnu.pdf']],
      },
      {
        type: 'dashboard',
        titre: 'Dashboard test',
        sousTitre: 'Vue live',
        kpis: [
          { label: 'Classés', valeur: '10', detail: '80 %', ton: 'ok' },
          { label: 'Erreurs', valeur: '1', ton: 'crit' },
        ],
        graphique: {
          titre: 'Répartition',
          variante: 'barre',
          unite: 'docs',
          series: [{ label: 'Finances', valeur: 10 }],
        },
        tableau: {
          colonnes: ['Doc', 'Domaine'],
          lignes: [['Facture', 'Finances']],
        },
      },
    ];

    for (const v of variantes) {
      const { unmount } = render(createElement(RenduVisuelAssistant, { visuel: v, langue: 'fr' }));
      expect(screen.getByRole('region', { name: v.titre })).toBeDefined();
      unmount();
    }

    // Mini-app HTML libre sandbox="" sans script + bouton Agrandir / Réduire + widgets interactifs (budget, signaux, domaines)
    const { rerender, container } = render(
      createElement(RenduVisuelAssistant, {
        visuel: { type: 'mini-app', titre: 'HTML Libre', description: 'Test CSP', html: '<p>Live</p><script>bad()</script>' },
        langue: 'fr',
      }),
    );
    const iframe = container.querySelector('iframe')!;
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute('sandbox')).toBe('');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('srcdoc')).toContain("default-src 'none'; style-src 'unsafe-inline'; img-src data:;");
    expect(iframe.getAttribute('srcdoc')).not.toContain('<script');

    const btnAgrandir = screen.getByRole('button', { name: 'Agrandir' });
    expect(btnAgrandir.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btnAgrandir);
    expect(screen.getByRole('button', { name: 'Réduire' }).getAttribute('aria-expanded')).toBe('true');
    expect(iframe.className).toContain('agrandi');

    const d = donneesTest();
    const wBudget = genererMiniAppLocale('budget', d, 'fr');
    rerender(createElement(RenduVisuelAssistant, { visuel: wBudget, langue: 'fr' }));
    expect(screen.getByText('Projection mois')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Intervalle moteur (min)'), { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText('Questions IA / jour'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Inclure les campagnes de fond/ }));

    const wBudgetEn = genererMiniAppLocale('budget', d, 'en');
    rerender(createElement(RenduVisuelAssistant, { visuel: wBudgetEn, langue: 'en' }));
    expect(screen.getByText('Monthly projection')).toBeDefined();

    const wSignaux = genererMiniAppLocale('signaux', d, 'fr');
    rerender(createElement(RenduVisuelAssistant, { visuel: wSignaux, langue: 'fr' }));
    fireEvent.click(screen.getByRole('button', { name: 'Factures' }));
    fireEvent.change(screen.getByLabelText('Filtrer les signaux'), { target: { value: 'Cablonet' } });
    expect(screen.getByText('Hausse Cablonet')).toBeDefined();

    const wSignauxEn = genererMiniAppLocale('signaux', d, 'en');
    rerender(createElement(RenduVisuelAssistant, { visuel: wSignauxEn, langue: 'en' }));
    expect(screen.getByText('Shown total:')).toBeDefined();

    const wDomaines = genererMiniAppLocale('domaines', d, 'fr');
    rerender(createElement(RenduVisuelAssistant, { visuel: wDomaines, langue: 'fr' }));
    fireEvent.change(screen.getByLabelText('Filtrer un domaine'), { target: { value: 'Finances' } });
    expect(screen.getByText('02 · Finances')).toBeDefined();

    const wDomainesEn = genererMiniAppLocale('domaines', d, 'en');
    rerender(createElement(RenduVisuelAssistant, { visuel: wDomainesEn, langue: 'en' }));
    expect(screen.getByLabelText('Filter domain')).toBeDefined();

    rerender(
      createElement(RenduVisuelAssistant, {
        visuel: { type: 'graphique', titre: 'Anneau vide', variante: 'anneau', series: [{ label: 'Vide', valeur: 0 }] },
        langue: 'en',
      }),
    );
    expect(screen.getByRole('region', { name: 'Anneau vide' })).toBeDefined();

    rerender(
      createElement(RenduVisuelAssistant, {
        visuel: { type: 'graphique', titre: 'Ligne unique', variante: 'ligne', unite: 'u', series: [{ label: 'Un', valeur: 5 }] },
        langue: 'en',
      }),
    );
    expect(screen.getByRole('region', { name: 'Ligne unique' })).toBeDefined();

    rerender(
      createElement(RenduVisuelAssistant, {
        visuel: { type: 'mini-app', titre: 'Sans desc', html: '<p>OK</p>' },
        langue: 'en',
      }),
    );
    expect(screen.getByRole('region', { name: 'Sans desc' })).toBeDefined();
  });
});
