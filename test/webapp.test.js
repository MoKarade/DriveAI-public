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

/* ---------- Résumé hub purgé (Hubperso supprimé) ---------- */

test('WebApp.gs : hub-summary, actionHubSummary_ et majResumeHub_ sont purgés', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const corps = fs.readFileSync(path.join(__dirname, '..', 'src', 'WebApp.gs'), 'utf8');
  assert.strictEqual(corps.indexOf("'hub-summary'"), -1);
  assert.strictEqual(ctx.actionHubSummary_, undefined);
  assert.strictEqual(ctx.majResumeHub_, undefined);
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

/* ---------- Pont Drive & Réglages SSO Firebase (#unification) ---------- */

test('WebApp Drive + Réglages : drive-lister, drive-rechercher, drive-lire, drive-creer-dossier, drive-deplacer, reglage-tick et marquer-important-fait', () => {
  const c = load(['Config.gs', 'Maintenance.gs', 'WebApp.gs']);
  const cache = {};
  const indexAjouts = [];
  const actionsEnregistrees = [];
  const journalInfos = [];
  const dossiersCrees = [];
  const deplacements = [];
  let valeurTickEcrite = null;

  c.CacheService = { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) };
  c.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === 'DriveAI_WEBAPP_SECRET' ? 'SECRET' : null), setProperty: () => {} }) };
  c.ContentService = { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } };
  c.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
  c.poserOperationCourante_ = () => {};
  c.etatProfilPrive_ = () => ({ etat: 'ok' });
  c.CONFIG.DOMAINES = { '04 · Immigration': 'DOM_IMM_04', '02 · Finances': 'DOM_FIN_02' };
  c.CONFIG.DOMAINES_PROTEGES = ['04 · Immigration'];
  c.CONFIG.DOSSIERS = { A_TRIER: 'DIR_A_TRIER_00' };
  c.indexContient_ = (k) => k === 'drive|FILE_DEJA_INDEXE';
  c.indexAjouter_ = (k, d) => indexAjouts.push({ cle: k, ...d });
  c.journalInfo_ = (m, t) => journalInfos.push({ m, t });
  c.enregistrerAction_ = (type, id, av, ap, det) => actionsEnregistrees.push({ type, id, av, ap, det });
  c.feuille_ = () => ({
    getRange: () => ({
      setValues: (v) => { valeurTickEcrite = v; },
    }),
  });

  const makeIter = (arr) => {
    let i = 0;
    return { hasNext: () => i < arr.length, next: () => arr[i++] };
  };
  const dirRoot = {
    getId: () => 'DIR_ROOT_01',
    getName: () => 'Mon Drive',
    getUrl: () => 'https://drive.google.com/drive/folders/DIR_ROOT_01',
    getParents: () => makeIter([]),
    isTrashed: () => false,
    getFolders: () => makeIter([dirFin, dirImm, dirObs]),
    getFiles: () => makeIter([filePdf]),
  };
  const dirFin = {
    getId: () => 'DOM_FIN_02',
    getName: () => '02 · Finances',
    getUrl: () => 'https://drive.google.com/drive/folders/DOM_FIN_02',
    getParents: () => makeIter([dirRoot]),
    isTrashed: () => false,
    getFolders: () => makeIter([]),
    getFiles: () => makeIter([]),
    createFolder: (nom) => {
      const nouveau = {
        getId: () => 'DIR_NEW_99',
        getName: () => nom,
        getUrl: () => 'https://drive.google.com/drive/folders/DIR_NEW_99',
        getParents: () => makeIter([dirFin]),
      };
      dossiersCrees.push({ parent: 'DOM_FIN_02', nom });
      return nouveau;
    },
  };
  const dirImm = {
    getId: () => 'DOM_IMM_04',
    getName: () => '04 · Immigration',
    getParents: () => makeIter([dirRoot]),
    isTrashed: () => false,
    createFolder: () => { throw new Error('ne doit jamais être appelé'); },
  };
  const dirObs = {
    getId: () => 'DIR_OBS_001',
    getName: () => 'Observatoire IA — Sources Notebook',
    getParents: () => makeIter([dirRoot]),
    isTrashed: () => false,
    createFolder: () => { throw new Error('ne doit jamais être appelé'); },
  };
  const dirATrier = {
    getId: () => 'DIR_A_TRIER_00',
    getName: () => '00 · À trier',
    getParents: () => makeIter([dirRoot]),
  };
  const filePdf = {
    getId: () => 'FILE_PDF_01',
    getName: () => '2026-12-01_Facture_Exemple.pdf',
    getMimeType: () => 'application/pdf',
    getSize: () => 4096,
    getLastUpdated: () => new Date('2026-12-01T10:00:00Z'),
    getUrl: () => 'https://drive.google.com/file/d/FILE_PDF_01/view',
    getParents: () => makeIter([dirATrier]),
    isTrashed: () => false,
    moveTo: (cible) => deplacements.push({ id: 'FILE_PDF_01', cible: cible.getId() }),
  };
  const fileImm = {
    getId: () => 'FILE_IMM_01',
    getName: () => 'Document_Imm.pdf',
    getMimeType: () => 'application/pdf',
    getParents: () => makeIter([dirImm]),
    moveTo: () => { throw new Error('ne doit jamais être déplacé'); },
  };
  const fileDeja = {
    getId: () => 'FILE_DEJA_INDEXE',
    getName: () => 'Deja_Classe.pdf',
    getMimeType: () => 'application/pdf',
    getParents: () => makeIter([dirFin]),
    moveTo: () => { throw new Error('redépôt interdit'); },
  };

  const dirs = { DIR_ROOT_01: dirRoot, DOM_FIN_02: dirFin, DOM_IMM_04: dirImm, DIR_OBS_001: dirObs, DIR_A_TRIER_00: dirATrier };
  const files = { FILE_PDF_01: filePdf, FILE_IMM_01: fileImm, FILE_DEJA_INDEXE: fileDeja };
  c.DriveApp = {
    getRootFolder: () => dirRoot,
    getFolderById: (id) => {
      if (!dirs[id]) throw new Error('Dossier inconnu: ' + id);
      return dirs[id];
    },
    getFileById: (id) => {
      if (files[id]) return files[id];
      if (dirs[id]) return { ...dirs[id], getMimeType: () => 'application/vnd.google-apps.folder' };
      throw new Error('Fichier inconnu: ' + id);
    },
    searchFolders: () => makeIter([dirFin]),
    searchFiles: () => makeIter([filePdf]),
  };

  const appeler = (action, body) => JSON.parse(c.doPost({
    parameter: { action, secret: 'SECRET' },
    postData: { contents: JSON.stringify(body) },
  }));

  // 1. drive-lister
  const resList = appeler('drive-lister', { dossierId: 'root' });
  assert.strictEqual(resList.ok, true);
  assert.strictEqual(resList.rootId, 'DIR_ROOT_01');
  assert.strictEqual(resList.elements.length, 4);
  assert.strictEqual(resList.elements[0].mimeType, 'application/vnd.google-apps.folder');

  // 2. drive-rechercher
  const resSearch = appeler('drive-rechercher', { requete: 'Facture', dossierId: 'root' });
  assert.strictEqual(resSearch.ok, true);
  assert.strictEqual(resSearch.elements.length, 2);

  // 3. drive-lire
  const resLire = appeler('drive-lire', { fileId: 'FILE_PDF_01' });
  assert.strictEqual(resLire.ok, true);
  assert.strictEqual(resLire.fichier.name, '2026-12-01_Facture_Exemple.pdf');

  // 4. drive-creer-dossier (sanctuaire bloqué, normal ok)
  const resImm = appeler('drive-creer-dossier', { nom: 'Test', parentId: 'DOM_IMM_04' });
  assert.strictEqual(resImm.ok, false);
  const resObs = appeler('drive-creer-dossier', { nom: 'Test', parentId: 'DIR_OBS_001' });
  assert.strictEqual(resObs.ok, false);
  const resCreerOk = appeler('drive-creer-dossier', { nom: 'Hydro', parentId: 'DOM_FIN_02' });
  assert.strictEqual(resCreerOk.ok, true);
  assert.strictEqual(resCreerOk.dossier.id, 'DIR_NEW_99');
  assert.deepStrictEqual(dossiersCrees, [{ parent: 'DOM_FIN_02', nom: 'Hydro' }]);

  // 5. drive-deplacer (dossier refusé, sanctuaire refusé, redépôt refusé, fichier normal ok)
  assert.strictEqual(appeler('drive-deplacer', { fileId: 'DOM_FIN_02', nouveauParent: 'DIR_ROOT_01' }).ok, false);
  assert.strictEqual(appeler('drive-deplacer', { fileId: 'FILE_IMM_01', nouveauParent: 'DOM_FIN_02' }).ok, false);
  assert.strictEqual(appeler('drive-deplacer', { fileId: 'FILE_PDF_01', nouveauParent: 'DIR_OBS_001' }).ok, false);
  assert.strictEqual(appeler('drive-deplacer', { fileId: 'FILE_DEJA_INDEXE', nouveauParent: 'DIR_A_TRIER_00', nomCible: '00 · À trier' }).ok, false);
  const resDepOk = appeler('drive-deplacer', { fileId: 'FILE_PDF_01', nouveauParent: 'DOM_FIN_02', nomCible: '02 · Finances' });
  assert.strictEqual(resDepOk.ok, true);
  assert.strictEqual(resDepOk.deplace, true);
  assert.deepStrictEqual(deplacements, [{ id: 'FILE_PDF_01', cible: 'DOM_FIN_02' }]);
  assert.strictEqual(actionsEnregistrees[0].type, 'drive-deplacer');

  // 6. reglage-tick
  assert.strictEqual(appeler('reglage-tick', { minutes: '99' }).ok, false);
  assert.strictEqual(appeler('reglage-tick', { minutes: '15' }).ok, true);
  assert.deepStrictEqual(plat(valeurTickEcrite), [['TICK_MINUTES', '15']]);

  // 7. marquer-important-fait
  assert.strictEqual(appeler('marquer-important-fait', { cle: 'autre|123', fichier: 'x' }).ok, false);
  assert.strictEqual(appeler('marquer-important-fait', { cle: 'important|msg1', fichier: 'Avis impôt' }).ok, true);
  assert.ok(indexAjouts.some((a) => a.cle === 'important|msg1' && a.statut === 'important-fait'));
});
