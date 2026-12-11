'use strict';
/**
 * ADR-0082 — Règle absolue « Veille-IA » (silence total, zéro boîte de réception, zéro Drive).
 * Données 100 % fictives (@exemple.test) — aucune donnée personnelle dans le dépôt.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { load } = require('./harness');

const plain = (o) => JSON.parse(JSON.stringify(o));

function filFacticeVeille(trace, opts) {
  opts = opts || {};
  const id = opts.id || 'FV1';
  let inInbox = opts.inInbox !== undefined ? !!opts.inInbox : true;
  let unread = opts.unread !== undefined ? !!opts.unread : true;
  let important = opts.important !== undefined ? !!opts.important : true;
  let starred = opts.starred !== undefined ? !!opts.starred : true;
  const labels = (opts.labels || []).map((n) => ({ getName: () => n }));
  const messages = (opts.messages || [{
    id: 'M_' + id,
    from: opts.from || 'AlphaSignal <news@alphasignal.ai>',
    to: opts.to || 'lecteur+veilleia@exemple.test',
    cc: opts.cc || '',
    deliveredTo: opts.deliveredTo || '',
    originalTo: opts.originalTo || '',
    listId: opts.listId || '',
    subject: opts.subject || 'OpenAI + Mazda digest',
    pjs: opts.pjs || [],
  }]).map((m) => ({
    getId: () => m.id || 'M1',
    getFrom: () => m.from || '',
    getTo: () => m.to || '',
    getCc: () => m.cc || '',
    getSubject: () => m.subject || '',
    getPlainBody: () => m.body || 'Corps newsletter IA',
    getHeader: (h) => {
      if (h === 'Delivered-To') return m.deliveredTo || '';
      if (h === 'X-Original-To') return m.originalTo || '';
      if (h === 'List-Id') return m.listId || '';
      if (h === 'List-Unsubscribe') return opts.unsub ? '<https://exemple.test/unsub>' : '';
      if (h === 'List-Unsubscribe-Post') return opts.unsub ? 'List-Unsubscribe=One-Click' : '';
      return '';
    },
    getAttachments: () => (m.pjs || []).map((nom) => ({
      getName: () => nom,
      getSize: () => 2048,
      copyBlob: () => { trace.push('copyBlob:' + nom); return {}; },
    })),
    isStarred: () => starred,
    unstar: () => { starred = false; trace.push('unstarMsg:' + id); },
  }));

  return {
    getId: () => id,
    getLastMessageDate: () => new Date(opts.ts || 1_780_000_000_000),
    isInInbox: () => inInbox,
    isUnread: () => unread,
    isImportant: () => important,
    hasStarredMessages: () => starred,
    getLabels: () => labels.slice(),
    getMessages: () => messages,
    moveToArchive: () => { inInbox = false; trace.push('moveToArchive:' + id); },
    markRead: () => { unread = false; trace.push('markRead:' + id); },
    markUnimportant: () => { important = false; trace.push('markUnimportant:' + id); },
    etat: () => ({ inInbox, unread, important, starred, labels: labels.map((l) => l.getName()) }),
    _labels: labels,
  };
}

function creerCtxVeille(trace, filsMap) {
  const index = {};
  const ajouts = [];
  const appelsLlm = [];
  const actionsJournal = [];
  const propsStore = {};
  const labelNames = ['Finance', 'Sécurité/Validation', 'À vérifier', '⚠️ Suspect', '⏰ À traiter', 'Veille-IA'];
  const c = load([
    'Config.gs', 'Prefiltre.gs', 'Gmail.gs', 'Libelles.gs', 'TriGmail.gs',
    'Main.gs', 'Fiche.gs', 'Resume.gs',
  ]);
  c.PROPRIETAIRE_EMAIL = 'proprio@exemple.test';
  c.CONFIG.PROPRIETAIRE_EMAIL = 'proprio@exemple.test';
  c.indexContient_ = (k) => !!index[k];
  c.indexAjouter_ = (k, d) => { index[k] = d; ajouts.push({ cle: k, ...d }); };
  c.lireLigneIndex_ = (k) => (index[k] ? { cle: k, ...index[k] } : null);
  c.journalInfo_ = () => {};
  c.journalErreur_ = (m, t) => trace.push('erreur:' + m + ':' + t);
  c.enregistrerAction_ = (type, cible) => actionsJournal.push({ type, cible });
  c.budgetCampagnesAtteint_ = () => false;
  c.reinitialiserTriApprisCache_ = () => {};
  c.apprendreTri_ = (adr, cat) => trace.push('apprendreTri:' + adr + ':' + cat);
  c.triApprisCache_ = () => ({});
  c.confianceCache_ = () => ({});
  c.creerRappelEcheanceAgenda_ = () => trace.push('agenda');
  c.analyserFil_ = () => { appelsLlm.push('llm'); return { categorie: 'Finance', suspect: false, aTraiter: true }; };
  c.dateGmail_ = () => '2026/12/10';
  c.estPannePlateforme_ = () => false;
  c.traiterPjGmail_ = () => trace.push('traiterPjGmail');
  c.cleAttachement_ = (m, i, p) => m.getId() + '|' + i + '|' + p.getName();
  c.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k) => (k in propsStore ? propsStore[k] : null),
      setProperty: (k, v) => { propsStore[k] = String(v); },
      deleteProperty: (k) => { delete propsStore[k]; },
    }),
  };

  const labelsObjs = labelNames.map((name) => ({
    getName: () => name,
    addToThread: (fil) => {
      trace.push('addLabel:' + name + ':' + fil.getId());
      if (fil._labels) fil._labels.push({ getName: () => name });
    },
    getThreads: () => [],
  }));
  const parNom = Object.fromEntries(labelsObjs.map((l) => [l.getName(), l]));

  c.GmailApp = {
    getUserLabels: () => labelsObjs,
    getUserLabelByName: (n) => parNom[n] || null,
    search: (q) => (filsMap && filsMap[q]) ? filsMap[q] : [],
    unstarMessages: (msgs) => {
      trace.push('unstarMessages:' + (msgs || []).length);
      for (const m of msgs || []) { if (typeof m.unstar === 'function') m.unstar(); }
    },
  };
  return { c, ajouts, appelsLlm, actionsJournal, parNom };
}

test('Veille-IA (pure) : détecte +veilleia@ sur To/Cc/Delivered-To/X-Original-To, insensible à la casse', () => {
  const c = load(['Config.gs', 'Prefiltre.gs', 'TriGmail.gs']);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'Lecteur+VEILLEIA@exemple.test', from: 'inconnu@site.test', subject: 'Welcome!' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ deliveredTo: 'lecteur+veilleia@exemple.test', from: 'hello@mail.alphasignal.ai', subject: '420754 is your code' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ cc: 'Archive <lecteur+veilleia@exemple.test>', from: 'info@site.test', subject: 'Confirmation' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ originalTo: 'lecteur+veilleia@exemple.test', from: 'x@y.test', subject: 'Bienvenue' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ dejaLibelleVeilleIa: true, from: 'x@y.test', subject: 'Ancien' }), true);
});

test('Veille-IA (pure) : détecte les sources nommées & Substacks IA, et rejette ≥ 4 faux positifs réels', () => {
  const c = load(['Config.gs', 'Prefiltre.gs', 'TriGmail.gs']);
  // Positifs sur adresse principale sans +veilleia
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Epoch AI <newsletter@epoch.ai>', subject: 'Compute trends' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Jack Clark <importai@substack.com>', subject: 'Import AI 402' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'TLDR <dan@tldrnewsletter.com>', subject: 'TLDR AI - Edition' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Stratechery <email@stratechery.com>', subject: 'Weekly Article' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'a16z <a16z@substack.com>', subject: 'News' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'MIT Technology Review <news@technologyreview.com>', subject: 'The Algorithm' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Nature Briefing <briefing@nature.com>', subject: 'Daily briefing' }), true);
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Chercheur <auteur@substack.com>', subject: 'LLM Agents in 2026', listId: '<auteur.substack.com>' }), true);

  // Non-régression faux positifs (≥ 4 cas)
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Chef Pierre <chefpierre@substack.com>', subject: 'Recette de gratin mardi', listId: '<chefpierre.substack.com>' }), false, 'Substack cuisine hors IA');
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'proprio@exemple.test', subject: 'Note sur Stratechery', estMoi: true }), false, 'envoi du propriétaire');
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'IRCC <ne-pas-repondre@canada.ca>', subject: 'Statut visa et Stratechery', zoneProtegee: true }), false, 'zone protégée prioritaire');
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'firebase-noreply@google.com', subject: '[Firebase] Alerte projet' }), false, 'alerte Firebase normale');
  assert.strictEqual(c.estMessageVeilleIa_({ to: 'lecteur@exemple.test', from: 'Hydro <facturation@hydro.exemple>', subject: 'Relevé mensuel disponible' }), false, 'facture normale');
});

test('trierFil_ + scanVeilleIa_ : ordre strict (Veille-IA → archiver → lu → non important → unstar), zéro LLM/⏰/À vérifier/Suspect/brouillon', () => {
  const trace = [];
  const filCode = filFacticeVeille(trace, {
    id: 'FCODE',
    from: 'AlphaSignal <hello@mail.alphasignal.ai>',
    to: 'lecteur+veilleia@exemple.test',
    subject: '420754 is your AlphaSignal code',
    inInbox: true,
    unread: true,
    important: true,
    starred: true,
    unsub: true,
  });
  const filSub = filFacticeVeille(trace, {
    id: 'FSUB',
    from: 'Forward Future <ff@example.com>',
    deliveredTo: 'lecteur+veilleia@exemple.test',
    subject: 'Welcome to Forward Future!',
    inInbox: false, // déjà hors boîte mais resté non-lu + important + étoilé
    unread: true,
    important: true,
    starred: true,
  });
  const { c, ajouts, appelsLlm, actionsJournal, parNom } = creerCtxVeille(trace, {
    [cPlaceholder()]: [],
  });
  function cPlaceholder() { return 'unused'; }

  c.GmailApp.search = (q) => {
    if (q === c.CONFIG.VEILLE_IA_REQUETE) return [filCode, filSub];
    return [];
  };

  c.trierFilsGmail_(() => false);

  assert.strictEqual(appelsLlm.length, 0, 'aucun appel LLM');
  assert.strictEqual(actionsJournal.length, 0, 'aucune entrée gmail-infolettre');
  assert.deepStrictEqual(filCode.etat(), { inInbox: false, unread: false, important: false, starred: false, labels: ['Veille-IA'] });
  assert.deepStrictEqual(filSub.etat(), { inInbox: false, unread: false, important: false, starred: false, labels: ['Veille-IA'] });

  // Ordre strict vérifié sur FCODE : Veille-IA avant archivage/marquage lu avant markUnimportant
  const iLab = trace.indexOf('addLabel:Veille-IA:FCODE');
  const iArch = trace.indexOf('moveToArchive:FCODE');
  const iRead = trace.indexOf('markRead:FCODE');
  const iUnimp = trace.indexOf('markUnimportant:FCODE');
  const iUnstar = trace.indexOf('unstarMsg:FCODE');
  assert.ok(iLab !== -1 && iArch > iLab && iRead > iArch && iUnimp > iRead && iUnstar > iUnimp,
    'ordre strict respecté : ' + trace.join(' -> '));

  // Jamais À traiter / À vérifier / Suspect / important| / agenda / TriAppris
  assert.ok(!trace.some((e) => /À traiter|À vérifier|Suspect|agenda|apprendreTri/.test(e)));
  assert.ok(!ajouts.some((a) => a.cle.startsWith('important|') || a.cle.startsWith('brouillon|') || a.cle.startsWith('tri|unsub|')));
  assert.ok(ajouts.some((a) => a.domaine === 'Veille-IA' && a.statut === 'trié'));

  // Appel direct de trierFil_ même sur adresse principale sans +veilleia (Epoch AI)
  trace.length = 0;
  const filDirect = filFacticeVeille(trace, {
    id: 'FEPOCH',
    from: 'Epoch AI <news@epoch.ai>',
    to: 'lecteur@exemple.test',
    subject: 'New benchmark report',
    inInbox: true,
    unread: true,
    important: true,
    starred: false,
  });
  const verdict = c.trierFil_(filDirect, ['Finance', 'Veille-IA'], parNom, false, false);
  assert.strictEqual(verdict, 'archive');
  assert.deepStrictEqual(filDirect.etat(), { inInbox: false, unread: false, important: false, starred: false, labels: ['Veille-IA'] });
});

test('ZÉRO DRIVE, ZÉRO FICHE, ZÉRO RÉSUMÉ et protection libellé Veille-IA', () => {
  const trace = [];
  const filPj = filFacticeVeille(trace, {
    id: 'FPJ',
    from: 'SemiAnalysis <semianalysis@substack.com>',
    to: 'lecteur+veilleia@exemple.test',
    subject: 'AI Datacenter Report',
    pjs: ['rapport-ia.pdf'],
  });
  const { c } = creerCtxVeille(trace, {});

  // 1. Intake PJ vivant (traiterFil_) → 0 PJ extraite
  const n = c.traiterFil_(filPj, () => false);
  assert.strictEqual(n, 0);
  assert.strictEqual(trace.includes('traiterPjGmail'), false, 'zéro enregistrement Drive dans traiterFil_');

  // 2. Campagne historique PJ (traiterGmailHistorique_) → zéro traitement PJ
  c.pageFilsHisto_ = () => [filPj];
  c.traiterGmailHistorique_(() => false);
  assert.strictEqual(trace.includes('traiterPjGmail'), false, 'zéro enregistrement Drive dans traiterGmailHistorique_');

  // 3. Fiche (apprendreFiche_) → ignore le fil Veille-IA
  const ecrituresFiche = [];
  c.feuille_ = () => ({ getLastRow: () => 1, getRange: () => ({ setValues: (v) => ecrituresFiche.push(v) }) });
  c.GmailApp.search = () => [filPj];
  const appris = c.apprendreFiche_(() => false);
  assert.strictEqual(appris, 0);
  assert.strictEqual(ecrituresFiche.length, 0);

  // 4. Résumé hebdo (newslettersJamaisLues_) → ignore les fils Veille-IA
  c.GmailApp.search = (q) => (q.indexOf('is:unread') !== -1 ? [filPj, filPj, filPj, filPj] : []);
  assert.deepStrictEqual(plain(c.newslettersJamaisLues_()), []);

  // 5. Libelles.gs : Veille-IA ne peut pas être remplacé ni supprimé
  const val = c.validerPreuveRemplacement_('Veille-IA', 'Finance', { motif: 'consolidation test', filsObserves: 10 }, ['Veille-IA', 'Finance']);
  assert.strictEqual(val.ok, false);
});

test('Infolettres Google IA/Tech (@blog.google, @deepmind.com, @google.com) : positifs et ≥ 7 faux-positifs transactionnels/alertes (#113)', () => {
  const c = load(['Config.gs', 'Prefiltre.gs', 'TriGmail.gs']);

  // Positifs sur l'adresse principale sans +veilleia
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'The Keyword <keyword@blog.google>',
    subject: 'Our latest AI updates',
    listUnsubscribe: '<https://blog.google/unsub>',
  }), true, 'The Keyword @blog.google');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Blog <updates@info.blog.google>',
    subject: 'Weekly digest from Google Blog',
  }), true, 'sous-domaine blog.google');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google DeepMind <newsletter@deepmind.com>',
    subject: 'Google DeepMind Newsletter — Gemini advances',
    listId: '<newsletter.deepmind.com>',
  }), true, 'Google DeepMind newsletter');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google AI <google-ai@google.com>',
    subject: 'Google AI Monthly Newsletter',
    listUnsubscribe: '<https://ai.google/unsub>',
  }), true, 'Google AI newsletter @google.com');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Cloud AI <cloud-ai-digest@google.com>',
    subject: 'Google Cloud AI Digest — Edition 12',
    listId: '<cloud-ai.google.com>',
  }), true, 'Google Cloud AI digest @google.com');

  // Non-régression : jamais d'archivage silencieux sur alertes/sécurité/factures/rapports demandés/1-à-1
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google <no-reply@accounts.google.com>',
    subject: 'Alerte de sécurité critique',
  }), false, 'accounts.google.com sécurité');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Firebase <firebase-noreply@google.com>',
    subject: '[Firebase] Alerte projet',
  }), false, 'Firebase');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Cloud Billing <CloudBilling-noreply@google.com>',
    subject: '50% of budget reached',
  }), false, 'Billing budget alert');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Play Console <noreply-play@google.com>',
    subject: 'Votre identité a été validée',
  }), false, 'Google Play Console');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Cloud <cloudplatform-noreply@google.com>',
    subject: '[Product Update] Cloud Storage client library newsletter',
  }), false, 'CloudPlatform noreply exclu');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Deep Research <workspace-deepresearch-noreply@google.com>',
    subject: 'Deep Research report ready: Google DeepMind news',
  }), false, 'Deep Research demandé');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Gemini <no-reply@gemini.google.com>',
    subject: 'Your report: Actualités IA (newsletter summary)',
  }), false, 'rapport Gemini demandé');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Chercheuse <chercheuse@deepmind.com>',
    subject: 'Re: Invitation café semaine prochaine',
  }), false, 'mail humain 1-à-1 @deepmind.com sans signal infolettre');
  assert.strictEqual(c.estMessageVeilleIa_({
    to: 'lecteur@exemple.test',
    from: 'Google Workspace <calendar-notification@google.com>',
    subject: 'Rappel événement AI',
  }), false, 'notification Agenda Google');
});

test('Infolettre Google IA dans trierFil_ et traiterFil_ : Veille-IA, archivé, lu, zéro tâche et zéro Drive', () => {
  const trace = [];
  const filGoogle = filFacticeVeille(trace, {
    id: 'FGOOGLE1',
    from: 'The Keyword <thekeyword@blog.google>',
    to: 'lecteur@exemple.test',
    subject: 'This week on The Keyword: AI research',
    pjs: ['keyword-brief.pdf'],
    inInbox: true,
    unread: true,
    important: true,
    starred: false,
  });
  const { c, ajouts, appelsLlm, parNom } = creerCtxVeille(trace, {});
  const verdict = c.trierFil_(filGoogle, ['Finance', 'Veille-IA'], parNom, false, false);
  assert.strictEqual(verdict, 'archive');
  assert.strictEqual(appelsLlm.length, 0);
  assert.deepStrictEqual(filGoogle.etat(), { inInbox: false, unread: false, important: false, starred: false, labels: ['Veille-IA'] });
  assert.ok(!ajouts.some((a) => a.cle.startsWith('important|') || a.cle.startsWith('brouillon|')));

  const nbPj = c.traiterFil_(filGoogle, () => false);
  assert.strictEqual(nbPj, 0);
  assert.strictEqual(trace.includes('traiterPjGmail'), false);
});

test('Sanctuaire Drive « Observatoire IA — Sources Notebook » : intouché par Maintenance, Reset et VeilleDrive (#113)', () => {
  const c = load(['Config.gs', 'Maintenance.gs', 'Reset.gs', 'VeilleDrive.gs']);
  assert.strictEqual(c.estDossierIntactDrive_('Observatoire IA — Sources Notebook'), true);
  assert.strictEqual(c.estDossierIntactDrive_('observatoire ia - sources notebook'), true);
  assert.strictEqual(c.estDossierIntactDrive_('02 · Finances'), false);

  assert.strictEqual(c.estExcluDuReset_('Observatoire IA — Sources Notebook'), true);
  assert.strictEqual(c.estDossierExcluRacineVeille_('Observatoire IA — Sources Notebook'), true);
  assert.strictEqual(c.estSousZoneSystemeVeille_(['Mon Drive', 'Observatoire IA — Sources Notebook', 'Sous-dossier']), true);

  // aParentProtege_ protège les fichiers placés directement ou en sous-dossier sous « Observatoire IA — Sources Notebook »
  const dossierObs = {
    getId: () => 'OBS_ID',
    getName: () => 'Observatoire IA — Sources Notebook',
    getParents: () => ({ hasNext: () => false }),
  };
  const sousDossierObs = {
    getId: () => 'OBS_SUB',
    getName: () => 'Notes Gemini',
    getParents: () => {
      let lu = false;
      return { hasNext: () => !lu, next: () => { lu = true; return dossierObs; } };
    },
  };
  const fichierObs = {
    getId: () => 'F_OBS_1',
    getName: () => 'Source brute.pdf',
    getParents: () => {
      let lu = false;
      return { hasNext: () => !lu, next: () => { lu = true; return sousDossierObs; } };
    },
  };
  assert.strictEqual(c.aParentProtege_(fichierObs, {}, true), true);
  assert.strictEqual(c.cibleDossierRacineVeille_('Observatoire IA — Sources Notebook', []), null);
});
