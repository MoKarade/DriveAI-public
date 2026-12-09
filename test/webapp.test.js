'use strict';
/**
 * Actions du doPost (pas-suspect, hub-summary, gardes-app, mémo de requête) et résumé du hub.
 * (La recherche IA et le chat à outils ont été retirés par l'ADR-0074 : leurs tests aussi.)
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { load, iter, fakeFile } = require('./harness');

const ctx = load(['Config.gs', 'WebApp.gs']);

test('doGet rend « DriveAI » sans lire aucun paramètre (le callback OAuth hubperso est parti, ADR-0074)', () => {
  const sorties = [];
  ctx.ContentService = { createTextOutput: (t) => { sorties.push(t); return { texte: t }; } };
  assert.deepStrictEqual(ctx.doGet({ parameter: { hubperso: '1', code: 'x', state: 'y' } }), { texte: 'DriveAI' });
  assert.deepStrictEqual(sorties, ['DriveAI']);
});

// Les objets nés dans le contexte vm ont d'autres prototypes → normalisés avant deepStrictEqual.
const plat = (o) => JSON.parse(JSON.stringify(o));

/* (Tri & intentions À LA DEMANDE C28-16 : actions RETIRÉES — ADR-0031, boutons disparus en
   C28-41 PR1. Tripwire : le dispatch doPost ne connaît plus ces actions.) */

test('doPost (ADR-0031) : les actions demande-tri / demande-intentions / analyse-ciblee n\'existent plus', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const corpsWebApp = fs.readFileSync(path.join(__dirname, '..', 'src', 'WebApp.gs'), 'utf8');
  for (const action of ["'demande-tri'", "'demande-intentions'", "'analyse-ciblee'"]) {
    assert.strictEqual(corpsWebApp.indexOf('action === ' + action), -1, 'branche retirée : ' + action);
  }
});

/* ---------- « Pas suspect » 1-clic (C28-19, ADR-0020) ---------- */

test('validerThreadId_ : hexadécimal Gmail seul — jamais un séparateur de clé d\'Index', () => {
  assert.strictEqual(ctx.validerThreadId_('19f44ecc77d92299'), '19f44ecc77d92299');
  assert.strictEqual(ctx.validerThreadId_('  19f44ecc77d92299  '), '19f44ecc77d92299'); // espaces tolérés
  assert.strictEqual(ctx.validerThreadId_('tri|abc|1'), '');   // | interdit (préfixe de purge)
  assert.strictEqual(ctx.validerThreadId_('abc'), '');          // trop court
  assert.strictEqual(ctx.validerThreadId_('a'.repeat(40)), ''); // trop long
  assert.strictEqual(ctx.validerThreadId_(null), '');
  assert.strictEqual(ctx.validerThreadId_({}), '');
});

function ctxPasSuspectWeb(opts) {
  opts = opts || {};
  const c = load(['Config.gs', 'WebApp.gs']);
  const props = Object.assign({}, opts.props);
  const journaux = [];
  const confiance = [];
  c.PropertiesService = { getScriptProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null),
    setProperty: (k, v) => { props[k] = String(v); },
    deleteProperty: (k) => { delete props[k]; },
  }) };
  c.journalInfo_ = (s, m) => journaux.push(m);
  c.adresseExpediteur_ = (from) => String(from).toLowerCase();
  c.apprendreConfiance_ = (a) => confiance.push(a);
  c.signalerPanneGmail_ = () => false;
  c.actionTickPonctuel_ = () => ({ ok: true, message: 'passage lancé' });
  c.GmailApp = {
    getThreadById: opts.getThreadById || (() => ({
      getMessages: () => [
        { getFrom: () => 'no-reply@google.com' },
        { getFrom: () => (c.CONFIG.PROPRIETAIRE_EMAIL || 'marc@x') }, // Marc a répondu en dernier
      ],
    })),
  };
  return { c, props, confiance };
}

test('actionPasSuspect_ : apprend l\'expéditeur (jamais Marc), demande posée en clé PAR FIL (atomique), tick lancé', () => {
  const { c, props, confiance } = ctxPasSuspectWeb({ props: { DriveAI_PAS_SUSPECT: JSON.stringify(['autre']) } });
  const r = c.actionPasSuspect_({ postData: { contents: JSON.stringify({ threadId: '19f44ecc77d92299' }) } });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(confiance, ['no-reply@google.com'],
    'référence = dernier message PAS de Marc (sa propre réponse ne doit jamais être apprise)');
  // Revue C28-24 : une Property PAR fil — jamais de lecture-modification-écriture d'une liste
  // partagée (deux doPost concurrents s'écrasaient : clic perdu en silence).
  assert.strictEqual(props['DriveAI_PAS_SUSPECT|19f44ecc77d92299'], '1');
  assert.deepStrictEqual(JSON.parse(props.DriveAI_PAS_SUSPECT), ['autre'],
    'la liste HÉRITÉE n\'est plus touchée par doPost (consommée/convertie par le tick)');
});

test('actionPasSuspect_ : threadId invalide → refus AVANT toute lecture Gmail ; AUCUN anti-rafale (C28-24)', () => {
  const { c, props, confiance } = ctxPasSuspectWeb({});
  const r = c.actionPasSuspect_({ postData: { contents: JSON.stringify({ threadId: 'tri|x|y' }) } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(confiance.length, 0);
  assert.ok(!('DriveAI_PAS_SUSPECT' in props));

  // C28-24 (décision Marc) : l'anti-rafale 5 s est RETIRÉ — retirer plusieurs suspects
  // d'affilée doit marcher instantanément, chaque clic pose SA clé (écriture atomique).
  const rapide = ctxPasSuspectWeb({});
  const r1 = rapide.c.actionPasSuspect_({ postData: { contents: JSON.stringify({ threadId: '19f44ecc77d92299' }) } });
  const r2 = rapide.c.actionPasSuspect_({ postData: { contents: JSON.stringify({ threadId: '19f44ecc77d92300' }) } });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(rapide.props['DriveAI_PAS_SUSPECT|19f44ecc77d92299'], '1');
  assert.strictEqual(rapide.props['DriveAI_PAS_SUSPECT|19f44ecc77d92300'], '1',
    'les deux clics rapprochés sont TOUS LES DEUX servis (aucune liste partagée à écraser)');
});

test('actionPasSuspect_ : quota Gmail mort à la lecture du fil → QUOTA_GMAIL, rien d\'appris', () => {
  const { c, confiance } = ctxPasSuspectWeb({ getThreadById: () => { throw new Error('Service invoked too many times for one day: gmail.'); } });
  c.signalerPanneGmail_ = () => true;
  const r = c.actionPasSuspect_({ postData: { contents: JSON.stringify({ threadId: '19f44ecc77d92299' }) } });
  assert.deepStrictEqual({ ok: r.ok, erreur: r.erreur }, { ok: false, erreur: 'QUOTA_GMAIL' });
  assert.strictEqual(confiance.length, 0);
});

/* ---------- Résumé hub (C28-27) : compteurs PURS ---------- */

test('compterMetriquesHub_ : classés 7 j (statut colonne 5, date colonne 1), erreurs Journal 7 j', () => {
  const maintenant = Date.parse('2026-07-21T12:00:00Z');
  const recent = new Date('2026-07-20T12:00:00Z');   // objet Date, comme getValues()
  const vieux = new Date('2026-07-01T12:00:00Z');
  const index = [
    ['Clé', 'Date', 'Nom', 'Domaine', 'Chemin', 'Statut', 'Empreinte', 'Confiance'], // en-têtes
    ['m1|0|a.pdf|123', recent, 'a.pdf', '02', 'x', 'classé', '', 0.9],
    ['m2|0|b.pdf|456', vieux, 'b.pdf', '02', 'x', 'classé', '', 0.9],                // hors fenêtre
    ['m3|0|c.pdf|789', recent, 'c.pdf', '', '', 'doublon', '', ''],                  // pas « classé »
    ['drive|F1', recent, 'd.pdf', '02', 'x', 'classé', '', 0.8],
  ];
  const journal = [
    ['Date', 'Niveau', 'Source', 'Message'],
    [recent, 'ERREUR', 'Pipeline', 'boum'],
    [vieux, 'ERREUR', 'Pipeline', 'vieux boum'],   // hors fenêtre
    [recent, 'INFO', 'Tick', 'ras'],               // pas une erreur
  ];
  const r = ctx.compterMetriquesHub_(index, journal, maintenant);
  assert.deepStrictEqual({ classes7j: r.classes7j, erreurs7j: r.erreurs7j }, { classes7j: 2, erreurs7j: 1 });
});

test('compterMetriquesHub_ : un document re-classé par campagne compte UNE fois (dédup par fileId)', () => {
  const maintenant = Date.parse('2026-07-21T12:00:00Z');
  const recent = new Date('2026-07-20T12:00:00Z');
  const index = [
    ['en-têtes'],
    ['drive|F1', recent, 'a.pdf', '02', 'x', 'classé', '', ''],
    ['migre|m2|F1', recent, 'a.pdf', '02', 'y', 'classé', '', ''],   // même fichier, campagne
    ['shared|F2', recent, 'b.pdf', '02', 'x', 'classé', '', ''],
  ];
  const r = ctx.compterMetriquesHub_(index, [['en-têtes']], maintenant);
  assert.strictEqual(r.classes7j, 2, 'F1 (drive+migre) = 1 document ; F2 = 1');
});

test('compterMetriquesHub_ : dates illisibles ignorées, jamais NaN dans les comptes', () => {
  const maintenant = Date.parse('2026-07-21T12:00:00Z');
  const index = [
    ['en-têtes'],
    ['k1', 'pas-une-date', 'a.pdf', '', '', 'classé', '', ''],
    ['k2', '', 'b.pdf', '', '', 'classé', '', ''],
  ];
  const journal = [['en-têtes'], ['pas-une-date', 'ERREUR', 'X', 'y']];
  const r = ctx.compterMetriquesHub_(index, journal, maintenant);
  assert.deepStrictEqual({ classes7j: r.classes7j, erreurs7j: r.erreurs7j }, { classes7j: 0, erreurs7j: 0 });
});

test('cleDocumentIndex_ : drive/shared/migre normalisées vers le fileId, le reste inchangé', () => {
  assert.strictEqual(ctx.cleDocumentIndex_('drive|F1'), 'doc|F1');
  assert.strictEqual(ctx.cleDocumentIndex_('shared|F1'), 'doc|F1');
  assert.strictEqual(ctx.cleDocumentIndex_('migre|m2|F1'), 'doc|F1');
  assert.strictEqual(ctx.cleDocumentIndex_('19f4|0|a.pdf|123'), '19f4|0|a.pdf|123'); // PJ Gmail
  assert.strictEqual(ctx.cleDocumentIndex_('migre|seul'), 'migre|seul');             // malformée → inchangée
});

test('tsCellule_ : objet Date (getValues) et chaîne ISO acceptés, illisible → NaN', () => {
  const d = new Date('2026-07-20T12:00:00Z');
  assert.strictEqual(ctx.tsCellule_(d), d.getTime());
  assert.strictEqual(ctx.tsCellule_('2026-07-20T12:00:00Z'), d.getTime());
  assert.ok(isNaN(ctx.tsCellule_('n/importe quoi')));
  assert.ok(isNaN(ctx.tsCellule_(null)) || isNaN(ctx.tsCellule_('null')));
});

/* ---------- Résumé hub (C28-27) : lecture Property + pré-calcul au tick ---------- */

/** Contexte web app avec Property store et mocks Sheet/Drive injectables. */
function ctxHub(opts) {
  opts = opts || {};
  // `majResumeHub_` relit l'onglet Progression par le lecteur BORNÉ `lireOngletBorne_` (WebApp.gs,
  // hier dans Mcp.gs) plutôt que d'en écrire un second.
  const c = load(['Config.gs', 'WebApp.gs']);
  const props = Object.assign({}, opts.props);
  c.PropertiesService = { getScriptProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null),
    setProperty: (k, v) => { props[k] = String(v); },
  }) };
  const journal = [];
  c.journalErreur_ = (source, message) => { journal.push({ source, message }); };
  // Feuille mockée complète : `getDataRange` pour l'Index/Journal (lecture entière) ET
  // `getLastRow`/`getLastColumn`/`getRange` pour la lecture BORNÉE de Progression.
  c.feuille_ = (nom) => {
    const lignes = (opts.feuilles || {})[nom] || [[]];
    return {
      getDataRange: () => ({ getValues: () => lignes }),
      getLastRow: () => lignes.length,
      getLastColumn: () => (lignes[0] || []).length,
      getRange: (debut, col, nb) => ({
        getValues: () => lignes.slice(debut - 1, debut - 1 + nb).map((l) => l.slice(col - 1)),
      }),
    };
  };
  c.DriveApp = { getFolderById: () => ({ getFiles: () => iter(opts.fichiersRevue || []) }) };
  return { c, props, journal };
}

test('actionHubSummary_ : Property absente → lastRunAt null (broker rendra « building »)', () => {
  const { c } = ctxHub({});
  assert.deepStrictEqual(plat(c.actionHubSummary_()), {
    ok: true,
    etat: { reviewQueueCount: 0, filedLast7d: 0, errorsLast7d: 0, lastRunAt: null },
  });
});

test('actionHubSummary_ : lit la Property pré-calculée telle quelle (aucun calcul)', () => {
  const etat = { reviewQueueCount: 2, filedLast7d: 14, errorsLast7d: 1, lastRunAt: '2026-07-21T20:00:00.000Z' };
  const { c } = ctxHub({ props: { DriveAI_HUB_SUMMARY: JSON.stringify(etat) } });
  assert.deepStrictEqual(plat(c.actionHubSummary_()), { ok: true, etat });
});

test('majResumeHub_ : calcule les 4 métriques et les persiste dans DriveAI_HUB_SUMMARY', () => {
  const recent = new Date(Date.now() - 24 * 60 * 60 * 1000); // < 7 j quelle que soit l'horloge du test
  const tick = Date.now() - 5 * 60 * 1000;
  const feuilles = {
    Index: [
      ['Clé', 'Date', 'Nom', 'Domaine', 'Chemin', 'Statut', 'Empreinte', 'Confiance'],
      ['drive|F1', recent, 'a.pdf', '02', 'x', 'classé', '', 0.9],
      ['migre|m2|F1', recent, 'a.pdf', '02', 'y', 'classé', '', 0.9], // même fichier → 1
    ],
    Journal: [['Date', 'Niveau', 'Source', 'Message'], [recent, 'ERREUR', 'Pipeline', 'boum']],
  };
  const { c, props } = ctxHub({
    props: { DriveAI_LAST_TICK: String(tick) },
    feuilles,
    fichiersRevue: [fakeFile({}), fakeFile({}), fakeFile({})], // 3 en file de revue
  });
  c.majResumeHub_();
  const ecrit = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.strictEqual(ecrit.reviewQueueCount, 3);
  assert.strictEqual(ecrit.filedLast7d, 1, 'drive|F1 + migre|m2|F1 = un seul document');
  assert.strictEqual(ecrit.errorsLast7d, 1);
  assert.strictEqual(ecrit.lastRunAt, new Date(tick).toISOString());
});

/* ---------- Résumé hub borné à la QUEUE de l'Index et du Journal (DriveAI#806) ---------- */

const JOUR_MS = 24 * 60 * 60 * 1000;
const ENTETE_INDEX = ['Clé', 'Date', 'Nom', 'Domaine', 'Chemin', 'Statut', 'Empreinte', 'Confiance'];
const ENTETE_JOURNAL = ['Date', 'Niveau', 'Source', 'Message'];

/** Index simulé en ordre d'ajout : `n` lignes réparties sur `jours` jours se terminant à `fin`. */
function indexSimule(n, jours, fin, statutDe) {
  const lignes = [ENTETE_INDEX];
  for (let i = 0; i < n; i++) {
    const date = new Date(fin - ((n - i) / n) * jours * JOUR_MS);
    const cle = i % 5 === 0 && i > 0 ? 'migre|m|F' + (i - 1) : 'drive|F' + i; // re-classé = un seul document
    lignes.push([cle, date, 'doc' + i + '.pdf', '02', 'x', statutDe ? statutDe(i) : (i % 3 ? 'classé' : 'à vérifier'), '', 0.9]);
  }
  return lignes;
}

/** Journal simulé en ordre d'ajout : une ligne sur vingt est une ERREUR. */
function journalSimule(n, jours, fin) {
  const lignes = [ENTETE_JOURNAL];
  for (let i = 0; i < n; i++) {
    lignes.push([new Date(fin - ((n - i) / n) * jours * JOUR_MS), i % 20 === 0 ? 'ERREUR' : 'INFO', 'Pipeline', 'm' + i]);
  }
  return lignes;
}

/** Lecteur de queue sur des tableaux en mémoire ; `lus` compte les lignes de données rendues. */
function lecteurSimule(feuilles) {
  const lus = { Index: 0, Journal: 0 };
  const lire = (nom, max) => {
    const tout = feuilles[nom];
    const donnees = tout.length - 1;
    const n = Math.min(donnees, max);
    lus[nom] += n;
    return { lignes: [tout[0]].concat(tout.slice(tout.length - n)), complet: n === donnees };
  };
  return { lire, lus };
}

test('compterMetriquesHubBorne_ : fenêtre de queue = relecture complète sur un Index de 10 000 lignes, lecture bornée', () => {
  const now = Date.now();
  const feuilles = { Index: indexSimule(10000, 60, now), Journal: journalSimule(12000, 30, now) };
  const complet = ctx.compterMetriquesHub_(feuilles.Index, feuilles.Journal, now);
  assert.ok(complet.classes7j > 500 && complet.erreurs7j > 50, 'le jeu de test remplit bien les 7 jours');

  const { lire, lus } = lecteurSimule(feuilles);
  const borne = ctx.compterMetriquesHubBorne_(lire, now);
  assert.deepStrictEqual(plat(borne), plat(complet));
  assert.strictEqual(lus.Index, ctx.CONFIG.HUB_FENETRE_INDEX, 'Index : la fenêtre, pas les 10 000 lignes');
  assert.strictEqual(lus.Journal, ctx.CONFIG.HUB_FENETRE_JOURNAL, 'Journal : la fenêtre, pas les 12 000 lignes');
  assert.ok(lus.Index + lus.Journal <= ctx.CONFIG.HUB_FENETRE_INDEX + ctx.CONFIG.HUB_FENETRE_JOURNAL);
});

test('compterMetriquesHubBorne_ : fenêtre qui ne remonte pas à 7 jours → relecture complète, même résultat', () => {
  const now = Date.now();
  // 10 000 lignes en 3 jours : la fenêtre de 3 000 ne couvre pas la semaine.
  const feuilles = { Index: indexSimule(10000, 3, now), Journal: journalSimule(6000, 3, now) };
  const complet = ctx.compterMetriquesHub_(feuilles.Index, feuilles.Journal, now);
  const { lire, lus } = lecteurSimule(feuilles);
  assert.deepStrictEqual(plat(ctx.compterMetriquesHubBorne_(lire, now)), plat(complet));
  assert.ok(lus.Index > ctx.CONFIG.HUB_FENETRE_INDEX, 'Index relu en entier (repli)');
  assert.ok(lus.Journal > ctx.CONFIG.HUB_FENETRE_JOURNAL, 'Journal relu en entier (repli)');
});

test('compterMetriquesHubBorne_ : aucun document classé dans la queue → le dernier classé reste trouvé (jamais « aucun »)', () => {
  const now = Date.now();
  // Les 200 premières lignes sont classées (il y a ~60 j) ; tout le reste attend une revue.
  const feuilles = {
    Index: indexSimule(10000, 60, now, (i) => (i < 200 ? 'classé' : 'à vérifier')),
    Journal: journalSimule(2000, 30, now),
  };
  const complet = ctx.compterMetriquesHub_(feuilles.Index, feuilles.Journal, now);
  assert.ok(complet.dernierClasse, 'le jeu de test a bien un dernier classé');
  const { lire } = lecteurSimule(feuilles);
  const borne = ctx.compterMetriquesHubBorne_(lire, now);
  assert.deepStrictEqual(plat(borne), plat(complet));
  assert.strictEqual(borne.dernierClasse.nom, 'doc199.pdf');
});

test('fenetreCouvre7j_ : complète = oui ; première ligne postérieure au seuil, vide ou illisible = non', () => {
  const seuil = Date.parse('2026-10-22T00:00:00Z');
  const ligne = (d) => [null, d];
  assert.strictEqual(ctx.fenetreCouvre7j_({ lignes: [], complet: true }, 1, seuil), true);
  assert.strictEqual(ctx.fenetreCouvre7j_({ lignes: [ENTETE_INDEX, ligne(new Date('2026-10-20T00:00:00Z'))], complet: false }, 1, seuil), true);
  assert.strictEqual(ctx.fenetreCouvre7j_({ lignes: [ENTETE_INDEX, ligne(new Date('2026-10-25T00:00:00Z'))], complet: false }, 1, seuil), false);
  assert.strictEqual(ctx.fenetreCouvre7j_({ lignes: [ENTETE_INDEX], complet: false }, 1, seuil), false);
  assert.strictEqual(ctx.fenetreCouvre7j_({ lignes: [ENTETE_INDEX, ligne('n/importe quoi')], complet: false }, 1, seuil), false);
});

test('lireQueueOngletBornee_ : en-tête + dernières lignes ; complet seulement si tout l\'onglet tient', () => {
  const { c } = ctxHub({ feuilles: { Index: indexSimule(10, 5, Date.now()), Vide: [ENTETE_INDEX] } });
  const q = c.lireQueueOngletBornee_('Index', 4);
  assert.strictEqual(q.lignes.length, 5, 'en-tête + 4 lignes');
  assert.strictEqual(q.lignes[0][0], 'Clé');
  assert.strictEqual(q.lignes[4][2], 'doc9.pdf', 'la dernière ligne de l\'onglet est la dernière de la fenêtre');
  assert.strictEqual(q.lignes[1][2], 'doc6.pdf');
  assert.strictEqual(q.complet, false);
  assert.strictEqual(c.lireQueueOngletBornee_('Index', 10).complet, true);
  assert.strictEqual(c.lireQueueOngletBornee_('Index', Infinity).lignes.length, 11);
  assert.deepStrictEqual(plat(c.lireQueueOngletBornee_('Vide', 4)), { lignes: [], complet: true });
});

test('majResumeHub_ : ne relit plus l\'Index ni le Journal en entier (getDataRange interdit, lecture bornée)', () => {
  const now = Date.now();
  const feuilles = { Index: indexSimule(10000, 60, now), Journal: journalSimule(12000, 30, now) };
  const { c, props } = ctxHub({ props: { DriveAI_LAST_TICK: String(now - 60 * 1000) }, feuilles });
  const lignesLues = { Index: 0, Journal: 0 };
  const sheetOrig = c.feuille_;
  c.feuille_ = (nom) => {
    const f = sheetOrig(nom);
    if (nom !== 'Index' && nom !== 'Journal') return f;
    return Object.assign({}, f, {
      getDataRange: () => { throw new Error('getDataRange sur ' + nom + ' : relecture entière interdite'); },
      getRange: (debut, col, nb, nbCol) => {
        lignesLues[nom] += nb;
        return f.getRange(debut, col, nb, nbCol);
      },
    });
  };
  c.majResumeHub_();
  const ecrit = JSON.parse(props.DriveAI_HUB_SUMMARY);
  // `majResumeHub_` lit sa propre horloge, quelques ms après `now` : les lignes qui franchissent le
  // seuil des 7 jours dans l'intervalle font bouger le compte. L'ancienne relecture complète,
  // calculée avant et après, encadre donc le résultat attendu.
  const avant = ctx.compterMetriquesHub_(feuilles.Index, feuilles.Journal, now);
  const apres = ctx.compterMetriquesHub_(feuilles.Index, feuilles.Journal, Date.now());
  assert.ok(ecrit.filedLast7d <= avant.classes7j && ecrit.filedLast7d >= apres.classes7j,
    'même compte que l\'ancienne relecture complète : ' + ecrit.filedLast7d);
  assert.ok(ecrit.errorsLast7d <= avant.erreurs7j && ecrit.errorsLast7d >= apres.erreurs7j);
  assert.ok(ecrit.filedLast7d > 500, 'le jeu de test remplit bien les 7 jours');
  assert.ok(lignesLues.Index <= c.CONFIG.HUB_FENETRE_INDEX + 1, 'Index : ' + lignesLues.Index + ' lignes lues');
  assert.ok(lignesLues.Journal <= c.CONFIG.HUB_FENETRE_JOURNAL + 1, 'Journal : ' + lignesLues.Journal + ' lignes lues');
});

/**
 * Contexte hub avec la VRAIE comptabilité de coût chargée (Cout.gs), et des Script Properties
 * dont on contrôle séparément `getProperty` (lecture unitaire, mois) et `getProperties` (lecture
 * en bloc, cumul). C'est le seul montage qui distingue les deux mesures.
 */
function ctxHubCout(store, getPropertiesEnPanne) {
  const c = load(['Config.gs', 'Cout.gs', 'WebApp.gs']); // lireQueueOngletBornee_ vit dans WebApp.gs depuis l'ADR-0074
  c.PropertiesService = { getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => {
      if (getPropertiesEnPanne) throw new Error('quota Properties épuisé (simulé)');
      return Object.assign({}, store);
    },
  }) };
  c.feuille_ = (nom) => ({ getDataRange: () => ({ getValues: () => [[]] }), getLastRow: () => 1, getLastColumn: () => 0 });
  c.DriveApp = { getFolderById: () => ({ getFiles: () => iter([]) }) };
  return { c, store };
}

test('majResumeHub_ : publie le CUMUL, le mois et le seuil du frein', () => {
  const tick = Date.now() - 5 * 60 * 1000;
  const store = { DriveAI_LAST_TICK: String(tick) };
  const { c } = ctxHubCout(store, false);
  // 1 MTok Haiku in = 1 $. Deux mois passés + le mois courant.
  const mois = (d) => JSON.stringify({ hin: d * 1e6, hout: 0, sin: 0, sout: 0, appels: 1 });
  store['DriveAI_COUT_2026-06'] = mois(3);
  store['DriveAI_COUT_2026-07'] = mois(4);
  store[c.cleCoutMois_()] = mois(5);
  c.majResumeHub_();
  const ecrit = JSON.parse(store.DriveAI_HUB_SUMMARY);
  assert.strictEqual(ecrit.llmCostTotalUsd, 12, 'cumul = 3 + 4 + 5 (publié au hub comme period "total")');
  assert.strictEqual(ecrit.llmCostMonthUsd, 5, 'le mois courant reste publié, il devient un quota');
  assert.strictEqual(ecrit.llmBudgetCampagnesUsd, c.CONFIG.LLM_BUDGET_CAMPAGNES,
    'le plafond vient de CONFIG — jamais recopié côté Vercel, sinon il dérive au premier rajustement');
});

test('majResumeHub_ : une panne du CUMUL n\'emporte pas le coût du mois', () => {
  // Le cumul est la seule mesure qui lise les Properties EN BLOC. Sous un try commun, son échec
  // aurait vidé tout le bloc `usage` — le hub aurait affiché « non suivie » alors que le mois
  // était parfaitement mesurable. C'est ce test qui tient les deux try séparés.
  const tick = Date.now() - 5 * 60 * 1000;
  const store = { DriveAI_LAST_TICK: String(tick) };
  const { c } = ctxHubCout(store, true);
  store[c.cleCoutMois_()] = JSON.stringify({ hin: 5e6, hout: 0, sin: 0, sout: 0, appels: 1 });
  c.majResumeHub_();
  const ecrit = JSON.parse(store.DriveAI_HUB_SUMMARY);
  assert.strictEqual(ecrit.llmCostTotalUsd, null, 'cumul absent : le broker retombera sur period "mois"');
  assert.strictEqual(ecrit.llmCostMonthUsd, 5, 'le mois SURVIT à la panne du cumul');
  assert.strictEqual(ecrit.reviewQueueCount, 0, 'les 4 compteurs ne sont jamais privés par une panne de mesure');
});

test('majResumeHub_ puis actionHubSummary_ : la lecture rend EXACTEMENT ce que le tick a écrit', () => {
  const feuilles = { Index: [['h']], Journal: [['h']] };
  const tick = Date.now() - 5 * 60 * 1000;
  const { c } = ctxHub({ props: { DriveAI_LAST_TICK: String(tick) }, feuilles, fichiersRevue: [] });
  c.majResumeHub_();
  assert.deepStrictEqual(plat(c.actionHubSummary_()), {
    ok: true,
    // #207 (bloc usage) : majResumeHub_ publie aussi ces champs — null/false quand la métrique
    // n'est pas disponible (mock sans coût LLM ni fils Gmail). Le bloc `usage` côté api/ les omet alors.
    // `llmCostTotalUsd` est null ici parce que le mock ne fournit pas `getProperties()` : c'est
    // précisément la dégradation attendue — le cumul manque, RIEN d'autre n'est emporté avec lui.
    etat: {
      reviewQueueCount: 0, filedLast7d: 0, errorsLast7d: 0, lastRunAt: new Date(tick).toISOString(),
      llmCostTotalUsd: null, llmCostMonthUsd: null, llmBudgetCampagnesUsd: null,
      gmailThreadsToday: null, gmailQuotaSuspended: false,
      // ADR-0057 : avancement des campagnes + dernier document classé. Vides ici (aucune ligne
      // de Progression, Index sans en-tête de données) — et VIDES, pas absents : le broker
      // distingue « le moteur ne publie pas encore » de « il publie une liste vide ».
      missions: [], missionsOmises: 0,
      lastFiledName: null, lastFiledDomain: null, lastFiledAt: null,
    },
  });
});

/* ---------- C28-59 : le hub n'affiche plus une fraîcheur PÉRIMÉE ---------- */

test('majResumeHub_ : les champs à coût nul sont rafraîchis à CHAQUE tick, les compteurs chers restent throttlés', () => {
  // Retour Marc « dans hubperso c'est pas à jour » : `lastRunAt` (que le hub affiche comme
  // `dataAsOf`, sa fraîcheur) était gelé par le throttle de 15 min du calcul CHER auquel il était
  // attaché. Un indicateur de fraîcheur lui-même périmé ne sert à rien.
  const t0 = Date.now() - 30 * 60 * 1000;
  const feuilles = { Index: [['h']], Journal: [['h']] };
  const { c, props } = ctxHub({
    props: { DriveAI_LAST_TICK: String(t0) },
    feuilles,
    fichiersRevue: [fakeFile({}), fakeFile({})],
  });
  c.majResumeHub_();
  const premier = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.strictEqual(premier.lastRunAt, new Date(t0).toISOString());
  assert.strictEqual(premier.reviewQueueCount, 2);
  const majCher = props.DriveAI_HUB_MAJ_MS;

  // Tick suivant, DANS la fenêtre de throttle : nouveau passage du moteur, file de revue vidée.
  const t1 = Date.now();
  props.DriveAI_LAST_TICK = String(t1);
  let comptagesDrive = 0;
  c.compterDossierRevue_ = () => { comptagesDrive++; return 0; };
  let scansIndex = 0;
  c.compterMetriquesHub_ = () => { scansIndex++; return { classes7j: 99, erreurs7j: 99 }; };
  c.majResumeHub_();

  const second = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.strictEqual(second.lastRunAt, new Date(t1).toISOString(),
    'la FRAÎCHEUR suit le moteur, sans attendre 15 min');
  assert.strictEqual(scansIndex, 0, 'aucun re-scan de l\'Index/Journal (le throttle protège le quota)');
  assert.strictEqual(comptagesDrive, 0, 'aucun comptage Drive non plus');
  assert.strictEqual(second.reviewQueueCount, 2, 'les compteurs CHERS gardent leur valeur précédente');
  assert.strictEqual(props.DriveAI_HUB_MAJ_MS, majCher,
    'l\'horodatage du calcul cher n\'avance PAS — sinon le recalcul serait repoussé à vie');
});

test('majResumeHub_ : sans résumé antérieur, le calcul COMPLET a bien lieu (pas de trous publiés)', () => {
  const feuilles = { Index: [['h']], Journal: [['h']] };
  const { c, props } = ctxHub({
    props: { DriveAI_LAST_TICK: String(Date.now()), DriveAI_HUB_MAJ_MS: String(Date.now()) },
    feuilles,
    fichiersRevue: [fakeFile({})],
  });
  // Throttle « actif » mais AUCUN résumé persisté : republier un résumé partiel serait pire que
  // de refaire le calcul (no-fake-data).
  c.majResumeHub_();
  const ecrit = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.strictEqual(ecrit.reviewQueueCount, 1);
  assert.strictEqual(typeof ecrit.filedLast7d, 'number');
});

/* ---------- ADR-0057 : l'avancement des campagnes et le dernier document classé ---------- */

test('missionsPourHub_ : ne retient que les CAMPAGNES, actives avant terminées, plafond respecté', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  // Colonnes : 0 Clé, 1 Opération, 2 Traités, 3 Base, 4 Unité, 5 Statut, 6 Horodaté, 7 Détail,
  // 8 Dernière activité, 9 Dernière erreur, 10 Type, 11 Dernière passe, 12 Fin estimée.
  const ligne = (cle, op, traites, base, statut, type, fin) =>
    [cle, op, traites, base, 'fichiers', statut, '', '', '', '', type, '', fin || ''];
  const r = plat(c.missionsPourHub_([
    ligne('a', 'Rangement initial du Drive', 900, 900, 'terminé', 'campagne'),
    ligne('b', 'Intake — dépôts (00 · À trier)', 3, '', 'en cours', 'flux'),
    ligne('c', 'Mission — paies par employeur (02)', 12, 48, 'en cours', 'campagne', 'reste 36 fichiers · ~3 h'),
    ligne('d', 'Progression (cet onglet)', '', '', '', 'observabilite'),
    ligne('e', 'Mission — impôts par année (02)', 0, 20, 'en pause (frein budget)', 'campagne'),
  ], 2));

  assert.strictEqual(r.liste.length, 2);
  assert.deepStrictEqual(r.liste.map((m) => m.nom), [
    'Mission — paies par employeur (02)',
    'Mission — impôts par année (02)',
  ], 'les ACTIVES passent devant « terminé », et l\'ordre de l\'onglet (= du tick) est conservé');
  assert.strictEqual(r.omises, 1, 'la campagne terminée est comptée, jamais tue');
  assert.strictEqual(r.liste[0].base, 48);
  assert.strictEqual(r.liste[0].finEstimee, 'reste 36 fichiers · ~3 h',
    'l\'estimation vient du MOTEUR telle quelle — le broker ne la reformule pas');
  // `flux` et `observabilite` n'ont aucun avancement : publier « Progression · terminé » serait du bruit.
  assert.ok(!JSON.stringify(r).includes('Intake'));
  assert.ok(!JSON.stringify(r).includes('Progression (cet onglet)'));
});

test('missionsPourHub_ : « pas encore recensé » (cellule vide) reste null, jamais 0', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  // DISCRIMINANT : si les cellules vides devenaient 0, une campagne au RECENSEMENT afficherait
  // « 0 / 0 · recensement » — un couple qui ressemble à une campagne finie ou en panne, alors
  // qu'elle est simplement en train de compter ses fichiers.
  const r = plat(c.missionsPourHub_([
    ['k', 'Consolidation — génération du plan', '', '', 'domaines', 'recensement', '', '', '', '', 'campagne', '', ''],
    ['k2', 'Mission — carrière', 0, 30, 'fichiers', 'en cours', '', '', '', '', 'campagne', '', ''],
  ]));
  assert.strictEqual(r.liste[0].traites, null);
  assert.strictEqual(r.liste[0].base, null);
  assert.strictEqual(r.liste[1].traites, 0, '0 traité sur une base connue est un VRAI zéro');
  assert.strictEqual(r.liste[1].base, 30);
});

test('missionsPourHub_ : textes bornés (la Property plafonne à ~9 Ko, pas l\'onglet)', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const r = plat(c.missionsPourHub_([
    ['k', 'M'.repeat(500), 1, 2, 'u'.repeat(60), 's'.repeat(300), '', '', '', '', 'campagne', '', 'f'.repeat(400)],
  ]));
  assert.strictEqual(r.liste[0].nom.length, c.HUB_TEXTE_MAX);
  assert.strictEqual(r.liste[0].statut.length, c.HUB_TEXTE_MAX);
  assert.strictEqual(r.liste[0].finEstimee.length, c.HUB_TEXTE_MAX);
  assert.strictEqual(r.liste[0].unite.length, 20);
  assert.ok(r.liste[0].nom.endsWith('…'), 'la troncature est SIGNALÉE, jamais muette');
});

test('compterMetriquesHub_ : le dernier document classé se cherche sur TOUT l\'Index, pas sur 7 jours', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const jour = 24 * 60 * 60 * 1000;
  const maintenant = Date.now();
  const index = [
    ['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h'],
    ['drive|a', new Date(maintenant - 40 * jour), 'vieux.pdf', '02 · Finances', 'p', 'classé', '', ''],
    ['drive|b', new Date(maintenant - 12 * jour), '2026-09-02_Hydro.pdf', '02 · Finances', 'p', 'classé', '', ''],
    ['drive|c', new Date(maintenant - 2 * jour), 'quarantaine.pdf', '02 · Finances', 'p', 'à vérifier', '', ''],
  ];
  const r = plat(c.compterMetriquesHub_(index, [['h']], maintenant));
  // DISCRIMINANT : rien n'a été classé depuis 12 jours, donc `classes7j` vaut 0 — et c'est
  // précisément le moment où « aucun document classé » serait un faux diagnostic de panne.
  assert.strictEqual(r.classes7j, 0);
  assert.strictEqual(r.dernierClasse.nom, '2026-09-02_Hydro.pdf');
  assert.strictEqual(r.dernierClasse.domaine, '02 · Finances');
  assert.ok(r.dernierClasse.ts > maintenant - 13 * jour);
});

test('compterMetriquesHub_ : un statut ≠ classé ou un nom VIDE ne remplacent jamais le nom connu', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const maintenant = Date.now();
  const index = [
    ['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h'],
    ['drive|a', new Date(maintenant - 3600000), 'connu.pdf', '02 · Finances', 'p', 'classé', '', ''],
    // Ligne classée SANS colonne Fichier (il en existe, écrites par d'anciennes campagnes) : plus
    // récente, elle effacerait le seul nom publiable si le garde du nom vide manquait.
    ['drive|b', new Date(maintenant - 60000), '', '02 · Finances', 'p', 'classé', '', ''],
    // Plus récente encore, mais pas classée : elle n'est pas « le dernier document classé ».
    ['drive|c', new Date(maintenant), 'en-attente.pdf', '02 · Finances', 'p', 'à vérifier', '', ''],
  ];
  const r = plat(c.compterMetriquesHub_(index, [['h']], maintenant));
  assert.strictEqual(r.dernierClasse.nom, 'connu.pdf');
});

test('compterMetriquesHub_ : aucun document classé → dernierClasse null (jamais un nom inventé)', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const r = plat(c.compterMetriquesHub_([['h'], ['drive|a', new Date(), 'x.pdf', 'd', 'p', 'à vérifier', '', '']], [['h']], Date.now()));
  assert.strictEqual(r.dernierClasse, null);
});

test('majResumeHub_ : publie l\'avancement lu dans Progression ET le dernier document classé', () => {
  const tick = Date.now() - 2 * 60 * 1000;
  const classeLe = new Date(Date.now() - 20 * 60 * 1000);
  const feuilles = {
    Index: [
      ['Clé', 'Traité le', 'Fichier', 'Domaine', 'Chemin', 'Statut', 'Empreinte', 'Confiance'],
      ['drive|a', classeLe, '2026-09-14_Facture_Hydro.pdf', '02 · Finances', 'p', 'classé', '', ''],
    ],
    Journal: [['Date', 'Niveau', 'Source', 'Message']],
    Progression: [
      ['Clé', 'Opération', 'Traités', 'Base', 'Unité', 'Statut', 'Horodaté', 'Détail',
        'Dernière activité', 'Dernière erreur', 'Type', 'Dernière passe', 'Fin estimée'],
      ['mission-paies', 'Mission — paies par employeur (02)', 12, 48, 'fichiers', 'en cours',
        '', '', '', '', 'campagne', '+3 fichiers', 'reste 36 fichiers · ~2 h'],
    ],
  };
  const { c, props } = ctxHub({ props: { DriveAI_LAST_TICK: String(tick) }, feuilles, fichiersRevue: [] });
  c.majResumeHub_();
  const ecrit = JSON.parse(props.DriveAI_HUB_SUMMARY);

  assert.strictEqual(ecrit.missions.length, 1);
  assert.strictEqual(ecrit.missions[0].nom, 'Mission — paies par employeur (02)');
  assert.strictEqual(ecrit.missions[0].traites, 12);
  assert.strictEqual(ecrit.lastFiledName, '2026-09-14_Facture_Hydro.pdf');
  assert.strictEqual(ecrit.lastFiledDomain, '02 · Finances');
  assert.strictEqual(ecrit.lastFiledAt, classeLe.toISOString(),
    'le nom voyage AVEC sa date : sans elle il se lirait « à l\'instant » quel que soit son âge');
});

test('majResumeHub_ : le dernier document classé se REPORTE quand le calcul cher est throttlé', () => {
  // Il vient de l'Index, donc du côté CHER. Il porte SA PROPRE date : le report ne le périme pas,
  // là où un champ « il y a X » figé aurait vieilli en silence pendant 15 min.
  const classeLe = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const feuilles = {
    Index: [['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h'],
      ['drive|a', classeLe, 'rapport.pdf', '05 · Carrière', 'p', 'classé', '', '']],
    Journal: [['h']],
    Progression: [['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h']],
  };
  const { c, props } = ctxHub({ props: { DriveAI_LAST_TICK: String(Date.now() - 600000) }, feuilles });
  c.majResumeHub_();
  const premier = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.strictEqual(premier.lastFiledName, 'rapport.pdf');

  // Tick suivant, DANS la fenêtre de throttle : l'Index n'est plus relu.
  props.DriveAI_LAST_TICK = String(Date.now());
  let scans = 0;
  c.compterMetriquesHub_ = () => { scans++; return { classes7j: 0, erreurs7j: 0, dernierClasse: null }; };
  c.majResumeHub_();
  const second = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.strictEqual(scans, 0, 'le throttle tient');
  assert.strictEqual(second.lastFiledName, 'rapport.pdf');
  assert.strictEqual(second.lastFiledAt, classeLe.toISOString());
});

test('majResumeHub_ : une panne de lecture de Progression ne prive le hub de RIEN d\'autre', () => {
  const tick = Date.now();
  const { c, props, journal } = ctxHub({ props: { DriveAI_LAST_TICK: String(tick) } });
  const feuilleSaine = c.feuille_;
  c.feuille_ = (nom) => {
    if (nom === 'Progression') throw new Error('onglet illisible (simulé)');
    return feuilleSaine(nom);
  };
  c.majResumeHub_();
  const ecrit = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.deepStrictEqual(ecrit.missions, [], 'l\'avancement manque…');
  assert.strictEqual(ecrit.lastRunAt, new Date(tick).toISOString(), '…et RIEN d\'autre n\'est emporté');
  assert.strictEqual(typeof ecrit.filedLast7d, 'number');
  assert.ok(journal.some((e) => /avancement des campagnes/i.test(e.message)),
    'la dégradation est DITE : une dégradation silencieuse est le défaut qu\'on corrige, pas une parade');
});

test('majResumeHub_ : au-delà du budget de la Property, les campagnes sont LARGUÉES et le dire', () => {
  // ⚠️ Un `setProperty` au-delà de ~9 Ko est REFUSÉ par Apps Script sans casser le tick : le hub
  // servirait éternellement le dernier résumé écrit, rien ne serait rouge. On sacrifie donc la
  // partie optionnelle plutôt que le résumé entier. DISCRIMINANT : sans ce garde, la charge
  // dépasserait HUB_SUMMARY_MAX_OCTETS et la Property partirait telle quelle.
  const gros = (n) => ['k' + n, 'Campagne ' + n + ' ' + 'x'.repeat(88), 1, 2, 'fichiers',
    'y'.repeat(88), '', '', '', '', 'campagne', '', 'z'.repeat(88)];
  const feuilles = {
    Index: [['h']], Journal: [['h']],
    Progression: [['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h']],
  };
  const { c, props, journal } = ctxHub({ props: { DriveAI_LAST_TICK: String(Date.now()) }, feuilles });
  // Un plafond de campagnes volontairement absurde pour franchir le budget d'octets — la vraie
  // borne (6) le rend inatteignable, et c'est bien ce que le test d'ensemble ci-dessous vérifie.
  c.HUB_MISSIONS_MAX = 400;
  c.missionsPourHub_ = () => ({
    liste: Array.from({ length: 400 }, (_, i) => ({
      nom: gros(i)[1], traites: 1, base: 2, unite: 'fichiers',
      statut: 'y'.repeat(88), finEstimee: 'z'.repeat(88), fini: false,
    })),
    omises: 0,
  });
  c.majResumeHub_();
  const ecrit = JSON.parse(props.DriveAI_HUB_SUMMARY);
  assert.ok(props.DriveAI_HUB_SUMMARY.length <= c.HUB_SUMMARY_MAX_OCTETS);
  assert.deepStrictEqual(ecrit.missions, []);
  assert.strictEqual(ecrit.missionsOmises, 400, 'le nombre largué est publié, pas effacé');
  assert.strictEqual(typeof ecrit.filedLast7d, 'number', 'le résumé ESSENTIEL survit');
  assert.ok(journal.some((e) => /trop volumineux/i.test(e.message)));
});

test('majResumeHub_ : à plafond NORMAL, le pire résumé possible tient sous le budget', () => {
  // Le garde ci-dessus est un filet ; c'est CE test qui dit que le filet ne sert jamais. 6 campagnes
  // aux textes saturés + un nom de fichier de 200 caractères doivent rester très loin des ~9 Ko —
  // et un registre VOISIN de ce même moteur est déjà à 8 377 octets, donc la marge n'est pas
  // théorique.
  const feuilles = {
    Index: [['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h'],
      ['drive|a', new Date(), 'F'.repeat(400) + '.pdf', 'D'.repeat(200), 'p', 'classé', '', '']],
    Journal: [['h']],
    Progression: [['h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h', 'h']].concat(
      Array.from({ length: 20 }, (_, i) => ['k' + i, 'M'.repeat(200), 1, 2, 'u'.repeat(40),
        'S'.repeat(200), '', '', '', '', 'campagne', '', 'E'.repeat(200)])),
  };
  const { c, props, journal } = ctxHub({ props: { DriveAI_LAST_TICK: String(Date.now()) }, feuilles });
  c.majResumeHub_();
  assert.strictEqual(JSON.parse(props.DriveAI_HUB_SUMMARY).missions.length, c.HUB_MISSIONS_MAX);
  assert.ok(props.DriveAI_HUB_SUMMARY.length < c.HUB_SUMMARY_MAX_OCTETS,
    'charge = ' + props.DriveAI_HUB_SUMMARY.length + ' octets');
  assert.ok(!journal.some((e) => /trop volumineux/i.test(e.message)),
    'aucun largage : le garde de taille ne se déclenche pas — il reste un filet, jamais un passage');
});

/* ---------- C28-133 : le mémo de requête — un rejeu ne s'exécute pas deux fois ---------- */

test('cleMemoRequete_ : PURE, et l\'identifiant ne peut pas être une chaîne arbitraire du réseau', () => {
  assert.strictEqual(ctx.cleMemoRequete_('chat-assistant', 'abcd1234efgh'), 'rep|chat-assistant|abcd1234efgh');
  // La clé entre dans un cache : charset et longueur contraints, jamais « ce que le client envoie ».
  assert.strictEqual(ctx.cleMemoRequete_('chat-assistant', 'court'), '');           // < 8
  assert.strictEqual(ctx.cleMemoRequete_('chat-assistant', 'x'.repeat(65)), '');    // > 64
  assert.strictEqual(ctx.cleMemoRequete_('chat-assistant', 'avec espace 12'), '');  // charset
  assert.strictEqual(ctx.cleMemoRequete_('chat-assistant', 'inject|ion|12345'), ''); // séparateur de clé
  assert.strictEqual(ctx.cleMemoRequete_('chat-assistant', 42), '');                // pas une chaîne
  assert.strictEqual(ctx.cleMemoRequete_('', 'abcd1234efgh'), '');                  // pas d'action
});

test('requestIdDeRequete_ : un corps illisible ne casse JAMAIS la requête', () => {
  assert.strictEqual(ctx.requestIdDeRequete_({ postData: { contents: '{"requestId":"abcd1234efgh"}' } }), 'abcd1234efgh');
  assert.strictEqual(ctx.requestIdDeRequete_({ postData: { contents: 'pas du json' } }), '');
  assert.strictEqual(ctx.requestIdDeRequete_({}), '');
  assert.strictEqual(ctx.requestIdDeRequete_(null), '');
});

test('doPost : une requête REJOUÉE rend la réponse mémorisée, SANS ré-exécuter l\'action', () => {
  // Le cœur du correctif. Sans ce mémo, un rejeu de l'ancien `chat-assistant` refacturait un tour de Sonnet
  // et fait appender une SECONDE fois les mêmes propositions dans l'onglet Réorg.
  const cache = {};
  let executions = 0;
  ctx.CacheService = { getScriptCache: () => ({
    get: (k) => (Object.prototype.hasOwnProperty.call(cache, k) ? cache[k] : null),
    put: (k, v) => { cache[k] = v; },
  }) };
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: () => 'SECRET', setProperty: () => {} }) };
  ctx.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  ctx.poserOperationCourante_ = () => {};
  ctx.actionGardesApp_ = () => { executions += 1; return { ok: true, reponse: 'la réponse', coutJour: 0.01 }; };

  const requete = {
    parameter: { action: 'gardes-app', secret: 'SECRET' },
    postData: { contents: JSON.stringify({ historique: [], requestId: 'abcd1234efgh' }) },
  };
  const premiere = JSON.parse(ctx.doPost(requete));
  assert.strictEqual(premiere.reponse, 'la réponse');
  assert.strictEqual(premiere.memo, undefined, 'le premier appel n\'est pas un rejeu');
  assert.strictEqual(executions, 1);

  const rejeu = JSON.parse(ctx.doPost(requete));           // MÊME requestId
  assert.strictEqual(rejeu.reponse, 'la réponse', 'Marc reçoit sa réponse');
  assert.strictEqual(rejeu.memo, true, 'et l\'app sait qu\'elle relit');
  assert.strictEqual(executions, 1, 'mutation : retirer le mémo de doPost ⇒ 2 exécutions, Sonnet payé deux fois');

  // Une AUTRE requête logique s'exécute normalement — le mémo ne gèle pas le chat.
  const autre = { parameter: requete.parameter, postData: { contents: JSON.stringify({ requestId: 'zzzz9999yyyy' }) } };
  JSON.parse(ctx.doPost(autre));
  assert.strictEqual(executions, 2);
});

test('doPost : un `ok:false` n\'est PAS mémorisé — sinon un refus de budget serait figé 10 min', () => {
  const cache = {};
  let executions = 0;
  ctx.CacheService = { getScriptCache: () => ({
    get: (k) => (Object.prototype.hasOwnProperty.call(cache, k) ? cache[k] : null),
    put: (k, v) => { cache[k] = v; },
  }) };
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: () => 'SECRET', setProperty: () => {} }) };
  ctx.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  ctx.poserOperationCourante_ = () => {};
  ctx.actionGardesApp_ = () => { executions += 1; return { ok: false, erreur: 'Budget du jour atteint' }; };
  const requete = {
    parameter: { action: 'gardes-app', secret: 'SECRET' },
    postData: { contents: JSON.stringify({ requestId: 'abcd1234efgh' }) },
  };
  JSON.parse(ctx.doPost(requete));
  JSON.parse(ctx.doPost(requete));
  assert.strictEqual(executions, 2, 'rien n\'a été exécuté de coûteux : le second essai doit repasser');
});

test('doPost : un cache INDISPONIBLE dégrade vers le comportement d\'avant, jamais vers une panne', () => {
  // Filet obligatoire : tout nouvel accès d'état sur un chemin d'intake s'enveloppe et dégrade (§9).
  let executions = 0;
  ctx.CacheService = { getScriptCache: () => { throw new Error('cache indisponible'); } };
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: () => 'SECRET', setProperty: () => {} }) };
  ctx.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  ctx.poserOperationCourante_ = () => {};
  ctx.actionGardesApp_ = () => { executions += 1; return { ok: true, reponse: 'ok' }; };
  const requete = {
    parameter: { action: 'gardes-app', secret: 'SECRET' },
    postData: { contents: JSON.stringify({ requestId: 'abcd1234efgh' }) },
  };
  const r = JSON.parse(ctx.doPost(requete));
  assert.strictEqual(r.reponse, 'ok');
  assert.strictEqual(executions, 1);
});

test('doPost : sans requestId, rien ne change — le mémo est OPT-IN par le client', () => {
  let executions = 0;
  const cache = {};
  ctx.CacheService = { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) };
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: () => 'SECRET', setProperty: () => {} }) };
  ctx.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  ctx.poserOperationCourante_ = () => {};
  ctx.actionGardesApp_ = () => { executions += 1; return { ok: true, reponse: 'ok' }; };
  const requete = {
    parameter: { action: 'gardes-app', secret: 'SECRET' },
    postData: { contents: JSON.stringify({ historique: [] }) },
  };
  JSON.parse(ctx.doPost(requete));
  JSON.parse(ctx.doPost(requete));
  assert.strictEqual(executions, 2, 'aucune clé ⇒ aucun mémo ⇒ comportement historique');
  assert.deepStrictEqual(Object.keys(cache), [], 'et rien n\'est écrit dans le cache');
});

/* ---------- gardes-app : les repères de l'application web viennent du PROFIL, jamais du dépôt ---------- */

function ctxGardes(etat, domaines, categories) {
  const c = load(['Config.gs', 'WebApp.gs']);
  c.etatProfilPrive_ = () => etat;
  if (domaines) c.CONFIG.DOMAINES = domaines;
  if (categories) c.CONFIG.CATEGORIES = categories;
  return c;
}
const CAT03 = { '03 · Logement & véhicule': { 'Logement': 'ID_LOG', 'Véhicule': 'ID_VEH' } };

test('actionGardesApp_ : profil appliqué → racine protégée + 2 dossiers structurels', () => {
  const c = ctxGardes({ etat: 'ok' }, { '04 · Immigration': 'ID_IMMI', '02 · Finances': 'ID_FIN' }, CAT03);
  assert.deepStrictEqual(plat(c.actionGardesApp_()),
    { ok: true, racinesProtegees: ['ID_IMMI'], idsStructurels: ['ID_LOG', 'ID_VEH'] });
});

test('actionGardesApp_ : profil absent ou illisible → ok:false, AUCUN identifiant rendu (échec fermé)', () => {
  for (const etat of [{ etat: 'absent' }, { etat: 'illisible' }, null]) {
    const r = plat(ctxGardes(etat, { '04 · Immigration': 'ID_IMMI' }, CAT03).actionGardesApp_());
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.racinesProtegees, undefined);
    assert.strictEqual(r.idsStructurels, undefined);
  }
});

test('actionGardesApp_ : repère fictif ou manquant → ok:false (jamais un identifiant factice servi à l\'app)', () => {
  const fictif = ctxGardes({ etat: 'ok' }, { '04 · Immigration': 'FICTIF_DOMAINES_04_IMMIGRATION' }, CAT03);
  assert.strictEqual(plat(fictif.actionGardesApp_()).erreur, 'reperes-incomplets');
  const sansVehicule = ctxGardes({ etat: 'ok' }, { '04 · Immigration': 'ID_IMMI' },
    { '03 · Logement & véhicule': { 'Logement': 'ID_LOG' } });
  assert.strictEqual(plat(sansVehicule.actionGardesApp_()).erreur, 'reperes-incomplets');
});

/* ---------- action=copilote-executer (Lot 2A, #5/#6) ---------- */

test('doPost action=copilote-executer : secret, validation, verrou, mémo requestId et ok:false non mémorisé', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const cache = {};
  let lockOk = true;
  let releaseCalls = 0;
  let appels = 0;
  c.CacheService = { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) };
  c.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === 'DriveAI_WEBAPP_SECRET' ? 'SECRET' : null), setProperty: () => {} }) };
  c.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  c.LockService = { getScriptLock: () => ({ tryLock: () => lockOk, releaseLock: () => { releaseCalls++; } }) };
  c.poserOperationCourante_ = () => {};
  c.executerDecisionCopilote_ = (corps) => {
    appels++;
    if (corps.id === 'cop-err') return { ok: false, erreur: 'carte introuvable' };
    return { ok: true, id: corps.id, statut: 'appliqué', actionIds: ['act-123456'], nbValidations: 1, proposerAuto: false, message: 'ok' };
  };

  const post = (secret, body) => JSON.parse(c.doPost({
    parameter: { action: 'copilote-executer', secret },
    postData: { contents: JSON.stringify(body) },
  }));

  assert.strictEqual(post('MAUVAIS', { id: 'cop-abc-123', decision: 'executer' }).erreur, 'refusé');
  assert.strictEqual(post('SECRET', { id: 'bad|id', decision: 'executer' }).erreur, 'id invalide');
  assert.strictEqual(post('SECRET', { id: 'cop-abc-123', decision: 'supprimer' }).erreur, 'decision invalide');

  lockOk = false;
  assert.match(post('SECRET', { id: 'cop-abc-123', decision: 'executer', requestId: 'reqCopilote01' }).erreur, /moteur occupé/);
  assert.strictEqual(Object.keys(cache).length, 0, 'ok:false verrou occupé non mémorisé');

  lockOk = true;
  assert.strictEqual(post('SECRET', { id: 'cop-err', decision: 'executer', requestId: 'reqCopilote02' }).ok, false);
  assert.strictEqual(Object.keys(cache).length, 0, 'ok:false non mémorisé');

  const r1 = post('SECRET', { id: 'cop-abc-123', decision: 'executer', requestId: 'reqCopilote03' });
  const r2 = post('SECRET', { id: 'cop-abc-123', decision: 'executer', requestId: 'reqCopilote03' });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r2.memo, true);
  assert.strictEqual(appels, 2); // cop-err (1) + cop-abc-123 (1, rejeu servi par mémo)
  assert.strictEqual(releaseCalls, 2);

  const rRec = post('SECRET', { id: 'cop-rec-01', decision: 'reclame', requestId: 'reqCopiloteRec01' });
  assert.strictEqual(rRec.ok, true);
  assert.strictEqual(appels, 3);
  assert.strictEqual(releaseCalls, 3);
});

/* ---------- action=copilote-pack & action=copilote-checklist (Lot 4A, #13/#14/#15) ---------- */

test('doPost action=copilote-pack et action=copilote-checklist : secret, validation, verrou, mémo requestId et ok:false non mémorisé', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const cache = {};
  let lockOk = true;
  let releaseCalls = 0;
  let appelsPack = 0;
  let appelsChk = 0;
  c.CacheService = { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) };
  c.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === 'DriveAI_WEBAPP_SECRET' ? 'SECRET' : null), setProperty: () => {} }) };
  c.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  c.LockService = { getScriptLock: () => ({ tryLock: () => lockOk, releaseLock: () => { releaseCalls++; } }) };
  c.poserOperationCourante_ = () => {};
  c.creerPackCopilote_ = (corps) => {
    appelsPack++;
    if (corps.pack === 'vide') return { ok: false, erreur: 'aucun fichier éligible pour ce pack' };
    return { ok: true, dossierId: 'FICTIF_PACK_1', dossierUrl: 'https://drive.google.com/drive/folders/FICTIF_PACK_1', nbRaccourcis: 2, message: 'ok' };
  };
  c.executerChecklistCopilote_ = (corps) => {
    appelsChk++;
    if (corps.checklistId === 'cop-abs') return { ok: false, erreur: 'checklist introuvable' };
    return { ok: true, checklistId: corps.checklistId || 'cop-chk-1', statut: 'actif', message: 'ok' };
  };

  const post = (action, secret, body) => JSON.parse(c.doPost({
    parameter: { action, secret },
    postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) },
  }));

  // copilote-pack : secret, JSON invalide, validation, verrou occupé, ok:false, rejeu requestId
  assert.strictEqual(post('copilote-pack', 'MAUVAIS', { pack: 'logement' }).erreur, 'refusé');
  assert.strictEqual(post('copilote-pack', 'SECRET', '{bad').erreur, 'corps JSON invalide');
  assert.strictEqual(post('copilote-pack', 'SECRET', {}).erreur, 'paramètres pack invalides');
  assert.strictEqual(post('copilote-pack', 'SECRET', { fileIds: ['bad|id'] }).erreur, 'fileId invalide');
  lockOk = false;
  assert.match(post('copilote-pack', 'SECRET', { pack: 'logement', requestId: 'reqPack01' }).erreur, /moteur occupé/);
  assert.strictEqual(Object.keys(cache).length, 0);
  lockOk = true;
  assert.strictEqual(post('copilote-pack', 'SECRET', { pack: 'vide', requestId: 'reqPack02' }).ok, false);
  assert.strictEqual(Object.keys(cache).length, 0);
  const p1 = post('copilote-pack', 'SECRET', { pack: 'logement', requestId: 'reqPack03' });
  const p2 = post('copilote-pack', 'SECRET', { pack: 'logement', requestId: 'reqPack03' });
  assert.strictEqual(p1.ok, true);
  assert.strictEqual(p2.memo, true);
  assert.strictEqual(appelsPack, 2);

  // copilote-checklist : secret, JSON invalide, validation, verrou occupé, ok:false, rejeu requestId
  assert.strictEqual(post('copilote-checklist', 'MAUVAIS', { checklistId: 'cop-chk-1' }).erreur, 'refusé');
  assert.strictEqual(post('copilote-checklist', 'SECRET', '{bad').erreur, 'corps JSON invalide');
  assert.strictEqual(post('copilote-checklist', 'SECRET', {}).erreur, 'paramètres checklist invalides');
  assert.strictEqual(post('copilote-checklist', 'SECRET', { checklistId: 'cop-chk-1', coche: 'oui' }).erreur, 'paramètres checklist invalides');
  lockOk = false;
  assert.match(post('copilote-checklist', 'SECRET', { checklistId: 'cop-chk-1', item: 'bail', coche: true, requestId: 'reqChk01' }).erreur, /moteur occupé/);
  lockOk = true;
  assert.strictEqual(post('copilote-checklist', 'SECRET', { checklistId: 'cop-abs', requestId: 'reqChk02' }).ok, false);
  const k1 = post('copilote-checklist', 'SECRET', { checklistId: 'cop-chk-1', item: 'bail', coche: true, requestId: 'reqChk03' });
  const k2 = post('copilote-checklist', 'SECRET', { checklistId: 'cop-chk-1', item: 'bail', coche: true, requestId: 'reqChk03' });
  assert.strictEqual(k1.ok, true);
  assert.strictEqual(k2.memo, true);
  assert.strictEqual(appelsChk, 2);
  assert.strictEqual(releaseCalls, 4);
});

/* ---------- action=copilote-question & action=copilote-regle (Lot 4B-1, #18/#19) ---------- */

test('doPost action=copilote-question et action=copilote-regle : secret, validation, verrou, opération Cout, mémo requestId', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const cache = {};
  let lockOk = true;
  let releaseCalls = 0;
  let lockCalls = 0;
  let appelsQ = 0;
  let appelsR = 0;
  const ops = [];
  c.CacheService = { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) };
  c.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === 'DriveAI_WEBAPP_SECRET' ? 'SECRET' : null), setProperty: () => {} }) };
  c.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  c.LockService = { getScriptLock: () => ({ tryLock: () => { lockCalls++; return lockOk; }, releaseLock: () => { releaseCalls++; } }) };
  c.poserOperationCourante_ = (op) => ops.push(op);
  c.repondreQuestionCopilote_ = (p) => {
    appelsQ++;
    if (p.question === 'err') return { ok: false, erreur: 'erreur simulée' };
    return { ok: true, reponse: 'Voici la facture.', sources: [{ fileId: 'FICTIF_1', nom: 'Facture.pdf', chemin: '02 · Finances', lien: 'https://drive.google.com/file/d/FICTIF_1/view' }], llmUtilise: false };
  };
  c.executerRegleCopilote_ = (p) => {
    appelsR++;
    if (p.phrase === 'Si immigration alors déplacer') return { ok: false, erreur: 'zone protégée ou action interdite' };
    return { ok: true, regleId: p.regleId || 'cop-reg-1', auto: p.mode === 'basculer-auto', message: 'ok' };
  };

  const post = (action, secret, body) => JSON.parse(c.doPost({
    parameter: { action, secret },
    postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) },
  }));

  // copilote-question : secret, JSON invalide, validation question, sans LockService bloquant, mémo requestId
  assert.strictEqual(post('copilote-question', 'MAUVAIS', { question: 'Test ?' }).erreur, 'refusé');
  assert.strictEqual(post('copilote-question', 'SECRET', '{bad').erreur, 'corps JSON invalide');
  assert.strictEqual(post('copilote-question', 'SECRET', { question: '   ' }).erreur, 'question requise');
  assert.strictEqual(post('copilote-question', 'SECRET', { question: 'a'.repeat(601) }).erreur, 'question trop longue (max 600 car.)');
  assert.strictEqual(post('copilote-question', 'SECRET', { question: 'err', requestId: 'reqQuest01' }).ok, false);
  assert.strictEqual(Object.keys(cache).length, 0, 'ok:false non mémorisé');
  const q1 = post('copilote-question', 'SECRET', { question: 'Ma facture ?', requestId: 'reqQuest02' });
  const q2 = post('copilote-question', 'SECRET', { question: 'Ma facture ?', requestId: 'reqQuest02' });
  assert.strictEqual(q1.ok, true);
  assert.strictEqual(q2.memo, true);
  assert.strictEqual(appelsQ, 2);
  assert.strictEqual(post('copilote-question', 'SECRET', { question: 'a'.repeat(400) }).ok, true);
  assert.strictEqual(lockCalls, 0, 'copilote-question sans LockService bloquant');
  assert.ok(ops.includes('app:copilote-question'));

  // copilote-regle : secret, JSON invalide, validation mode/phrase/regleId, verrou, mémo requestId
  assert.strictEqual(post('copilote-regle', 'MAUVAIS', { mode: 'creer', phrase: 'Si facture alors Finances' }).erreur, 'refusé');
  assert.strictEqual(post('copilote-regle', 'SECRET', '{bad').erreur, 'corps JSON invalide');
  assert.strictEqual(post('copilote-regle', 'SECRET', { mode: 'inconnu' }).erreur, 'mode invalide');
  assert.strictEqual(post('copilote-regle', 'SECRET', { mode: 'creer', phrase: 'abc' }).erreur, 'phrase invalide');
  assert.strictEqual(post('copilote-regle', 'SECRET', { mode: 'basculer-auto', regleId: 'bad|id' }).erreur, 'regleId invalide');
  lockOk = false;
  assert.match(post('copilote-regle', 'SECRET', { mode: 'creer', phrase: 'Si facture alors 02 · Finances', requestId: 'reqReg01' }).erreur, /moteur occupé/);
  lockOk = true;
  assert.strictEqual(post('copilote-regle', 'SECRET', { mode: 'creer', phrase: 'Si immigration alors déplacer', requestId: 'reqReg02' }).ok, false);
  assert.strictEqual(Object.keys(cache).length, 1, 'seul q1 mémorisé');
  const r1 = post('copilote-regle', 'SECRET', { mode: 'creer', phrase: 'Si facture alors 02 · Finances', requestId: 'reqReg03' });
  const r2 = post('copilote-regle', 'SECRET', { mode: 'creer', phrase: 'Si facture alors 02 · Finances', requestId: 'reqReg03' });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r2.memo, true);
  assert.strictEqual(appelsR, 2);
  assert.strictEqual(releaseCalls, 2);
});

test('doPost action=copilote-question (#101) : relaie historique et retourne visuel / actions / modele', () => {
  const c = load(['Config.gs', 'WebApp.gs']);
  const cache = {};
  let recu = null;
  c.CacheService = { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) };
  c.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === 'DriveAI_WEBAPP_SECRET' ? 'SECRET' : null), setProperty: () => {} }) };
  c.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  c.poserOperationCourante_ = () => {};
  c.repondreQuestionCopilote_ = (p) => {
    recu = p;
    return {
      ok: true,
      reponse: 'Voici ton graphique.',
      llmUtilise: true,
      modele: 'gemini-4-hydrogen',
      sources: [],
      visuel: { type: 'graphique', titre: 'Documents par domaine', variante: 'barre-h', unite: 'docs', series: [{ label: '02 · Finances', valeur: 4, ton: 'accent' }] },
      actions: [{ type: 'ouvrir-vue', libelle: 'Voir Finances', params: { vue: 'etat', domaine: '02 · Finances' } }],
    };
  };

  const histo = [
    { role: 'user', texte: 'Bonjour' },
    { role: 'assistant', texte: 'Comment puis-je aider ?' },
  ];
  const rep = JSON.parse(c.doPost({
    parameter: { action: 'copilote-question', secret: 'SECRET' },
    postData: { contents: JSON.stringify({ question: 'Fais-moi un graphique par domaine', historique: histo, requestId: 'reqHistVis01' }) },
  }));
  assert.strictEqual(rep.ok, true);
  assert.strictEqual(rep.modele, 'gemini-4-hydrogen');
  assert.strictEqual(rep.visuel.type, 'graphique');
  assert.strictEqual(rep.actions.length, 1);
  assert.strictEqual(recu.question, 'Fais-moi un graphique par domaine');
  assert.deepStrictEqual(plat(recu.historique), histo);

  const rejeu = JSON.parse(c.doPost({
    parameter: { action: 'copilote-question', secret: 'SECRET' },
    postData: { contents: JSON.stringify({ question: 'Fais-moi un graphique par domaine', historique: histo, requestId: 'reqHistVis01' }) },
  }));
  assert.strictEqual(rejeu.memo, true);
  assert.strictEqual(rejeu.visuel.type, 'graphique');
});
