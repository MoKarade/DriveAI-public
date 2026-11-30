/**
 * Migration.gs — Chantier #8 (ADR-0002) : migration de l'EXISTANT vers la nouvelle taxonomie.
 *
 * Les documents classés AVANT les chantiers #3-#6 (nommage par type, entités, 07·Santé, few-shot)
 * portent l'ancienne convention. Cette campagne — gatée par `CONFIG.MIGRATION_TAG`, une seule fois
 * par tag — les repasse au pipeline COMPLET (OCR → LLM → routage → renommage) pour qu'ils épousent
 * la taxonomie courante. Réutilise la mécanique éprouvée du grand rangement (page bornée, reprenable,
 * « terminé » seulement quand une passe complète ne collecte plus rien), avec 3 différences décisives :
 *
 *  1. EN PLACE, pas via `00·À trier` : un doc classé a déjà une clé Index (`drive|`/`messageId|`/`shared|`)
 *     — déposé dans la file, l'intake le SAUTERAIT (idempotence) et il y resterait à vie. On le traite
 *     directement avec `traiterDocument_` et un placement déplacement/renommage (jamais de copie).
 *  2. Clé d'idempotence DÉDIÉE `migre|<tag>|fileId` : purement ADDITIVE (aucune ligne d'Index supprimée,
 *     l'idempotence Gmail/dépôts/partages reste intacte) ; c'est AUSSI le prédicat de convergence de la
 *     collecte (un doc re-traité — ou en quarantaine — n'est jamais re-collecté dans la même campagne).
 *  3. `ignorerDoublon` : l'empreinte du doc est déjà dans l'Index (il est classé !) — sans bypass du
 *     fast-path, chaque doc migré serait « doublon de lui-même » et TOUT le Drive partirait en `_Doublons`.
 *
 * Garde-fous : zone protégée exclue de la collecte ET revérifiée (strict) avant mutation — un refus est
 * inscrit `zone protégée` sous la clé de migration (le fichier n'est PAS touché, mais la campagne converge
 * au lieu de le re-collecter à chaque passe). Déplacement/renommage seul, jamais de suppression (§2).
 */

/* ---------- Décision PURE (testée) ---------- */

var MIGRATION_PLAFOND_JOUR_MS_ = 10 * 60 * 1000; // plafond quotidien local (10 min/j) : évite de saturer les 78 min/j Google
var MIGRATION_REST_PAGES_MAX_ = 15;              // borne à 1 500 candidats par tick (< 5 s via Drive REST v3)
var MIGRATION_DOSSIERS_EXCLUS_ = [
  'données & exports', 'donnees & exports', 'takeout', 'sauvegardes',
  '_archive', '_technique', '_doublons', '_médias', '_medias',
  'restic-pc', 'univers', '00 · raccourcis', '00 · packs', 'anna'
];

/**
 * PURE — Vrai si un dossier doit être exclu de la collecte de migration (archives, exports, système, Anna).
 * @param {string} nom
 * @return {boolean}
 */
function estDossierExcluMigration_(nom) {
  var n = String(nom || '').trim().toLowerCase();
  if (!n) return false;
  if (n.indexOf('00 · raccourcis') === 0) return true;
  return MIGRATION_DOSSIERS_EXCLUS_.indexOf(n) !== -1;
}

/**
 * PURE — Vrai si une métadonnée Drive REST v3 est éligible à la campagne `tag` (« Inconnu »).
 * @param {Object} meta  { id, name, mimeType }
 * @param {string} tag
 * @return {boolean}
 */
function estCandidatMigrationRest_(meta, tag) {
  if (!meta || !meta.id) return false;
  if (indexContient_('epingle|' + meta.id)) return false;
  var mime = String(meta.mimeType || '');
  if (mime.indexOf('application/vnd.google-apps') === 0) return false;
  if (String(meta.name || '').toLowerCase().indexOf('inconnu') === -1) return false;
  return !indexContient_('migre|' + tag + '|' + meta.id);
}

/**
 * PURE — Consommation quotidienne (ms réelles) de la migration, format `AAAA/MM/JJ|ms`.
 * @param {Properties} props
 * @param {string} aujourdhui
 * @return {number}
 */
function budgetJourMigration_(props, aujourdhui) {
  var brut = String(props.getProperty('DriveAI_MIGRATION_JOUR_MS') || '');
  var sep = brut.indexOf('|');
  if (sep === -1) return 0;
  if (brut.slice(0, sep) !== aujourdhui) return 0;
  var v = Number(brut.slice(sep + 1));
  return isFinite(v) && v > 0 ? v : 0;
}

/**
 * Détecte si la recherche Drive REST v3 (`Doublons.gs` + `UrlFetchApp`) est disponible.
 * Préserve le repli `DriveApp` dans les tests unitaires isolés (`Config.gs` + `Migration.gs`).
 * @return {boolean}
 */
function peutUtiliserRechercheRestMigration_() {
  return typeof urlListeDrive_ === 'function' &&
    typeof pageListeDrive_ === 'function' &&
    typeof UrlFetchApp !== 'undefined';
}

/**
 * Un fichier est à migrer s'il porte « Inconnu » dans son NOM (héritage v1 — plan C28-21 : sous le
 * mur des ~90 min/j de runtime, le périmètre est RÉDUIT au vrai problème ; c26-08 rattrape ensuite
 * les mal-classés bien nommés de 03/08), s'il n'est ni Google natif/raccourci (pas de blob
 * exploitable), ni déjà re-traité dans CETTE campagne (clé `migre|<tag>|fileId` — convergence).
 * @param {File} f  (interface : getId, getMimeType, getName)
 * @param {string} tag  campagne courante (CONFIG.MIGRATION_TAG)
 * @return {boolean}
 */
function estAMigrer_(f, tag) {
  if (indexContient_('epingle|' + f.getId())) return false; // épinglé par Marc (chat) → immunisé (convergence, ADR-0026)
  var mime = f.getMimeType() || '';
  if (mime.indexOf('application/vnd.google-apps') === 0) return false; // natif ou raccourci
  if ((f.getName() || '').toLowerCase().indexOf('inconnu') === -1) return false; // hors périmètre m2
  return !indexContient_('migre|' + tag + '|' + f.getId());
}

/* ---------- Campagne (gatée par tag, une page par tick) ---------- */

/**
 * Applique une page de migration si la campagne courante n'est pas terminée. Appelé à chaque tick
 * (enveloppé + budget-gaté par l'appelant), APRÈS l'intake : le flux vivant garde la priorité.
 * Attend la fin du grand rangement (une seule campagne de masse à la fois — sinon les deux se
 * marcheraient dessus sur les mêmes arbres).
 * @param {function():boolean} estBudgetDepasse
 */
function appliquerMigrationTaxonomie_(estBudgetDepasse) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('DriveAI_MIGRATION') === CONFIG.MIGRATION_TAG) return; // campagne déjà terminée
  if (!rangementTermine_()) return; // le grand rangement d'abord (même famille d'arbres)
  if (estBudgetDepasse()) return;

  var aujourdhui = typeof dateGmail_ === 'function'
    ? dateGmail_(new Date())
    : new Date().toISOString().slice(0, 10).replace(/-/g, '/');
  var consommeJour = budgetJourMigration_(props, aujourdhui);
  if (consommeJour >= MIGRATION_PLAFOND_JOUR_MS_) return; // plafond quotidien atteint (reprise à minuit)

  // SOUS-budget propre à la migration (en plus du garde-temps du tick et du plafond quotidien) :
  // borné à MIGRATION_BUDGET_MS et au reliquat du jour pour ne jamais épuiser les ~90 min/j Google.
  var budgetRun = Math.min(CONFIG.MIGRATION_BUDGET_MS, MIGRATION_PLAFOND_JOUR_MS_ - consommeJour);
  var debutMigration = Date.now();
  var garde = function () {
    return estBudgetDepasse() || (Date.now() - debutMigration) > budgetRun;
  };

  try {
    // Nouveau tag = nouvelle campagne → barre VIERGE (leçon §7 « le seuil va dans la clé » : sans ce
    // reset, une future m2 hériterait de la barre figée à 100 % de m1 et sauterait son recensement).
    if (props.getProperty('DriveAI_MIGRATION_BARRE_TAG') !== CONFIG.MIGRATION_TAG) {
      props.deleteProperty('DriveAI_MIGRATION_BASE');
      props.deleteProperty('DriveAI_MIGRATION_TRAITES');
      props.deleteProperty('DriveAI_MIGRATION_RECENS');
      props.setProperty('DriveAI_MIGRATION_BARRE_TAG', CONFIG.MIGRATION_TAG);
    }

    // PHASE RECENSEMENT (C28-18, leçon « barre de masse ») : la BASE de la barre se pose dans des
    // ticks DÉDIÉS (ce tick ne migre pas — un comptage en concurrence du traitement ne finirait
    // jamais). Filet : après RANGEMENT_RECENS_ESSAIS_MAX passes incomplètes, le compte PARTIEL est
    // accepté — la campagne n'est JAMAIS bloquée par sa barre (re-base + finalisation corrigent).
    if (props.getProperty('DriveAI_MIGRATION_BASE') === null) {
      var essaisRecens = Number(props.getProperty('DriveAI_MIGRATION_RECENS')) || 0;
      var rec = compterRestantMigration_(garde);
      if (!rec.complet && essaisRecens + 1 < CONFIG.RANGEMENT_RECENS_ESSAIS_MAX) {
        props.setProperty('DriveAI_MIGRATION_RECENS', String(essaisRecens + 1)); // partiel → réessai
        return;
      }
      props.setProperty('DriveAI_MIGRATION_BASE', String(rec.n || 0)); // complet, ou partiel accepté
      props.setProperty('DriveAI_MIGRATION_TRAITES', '0');
      props.deleteProperty('DriveAI_MIGRATION_RECENS'); // compteur d'essais soldé avec le recensement
      return; // tick dédié : la migration reprend au tick suivant
    }

    var r = migrerUnePage_(garde, ensembleDomainesProteges_());
    if (r.traites) {
      majCompteurCampagne_('DriveAI_MIGRATION', r.traites); // barre (C28-18) — Properties seules
      journalInfo_('Migration', r.traites + ' document(s) re-classé(s) vers la nouvelle taxonomie (campagne « ' +
        CONFIG.MIGRATION_TAG + ' »).');
    }
    // Terminé SEULEMENT quand une passe complète (non interrompue, sans erreur) ne collecte plus rien.
    if (!r.reste && r.collectes === 0) {
      props.setProperty('DriveAI_MIGRATION', CONFIG.MIGRATION_TAG);
      finaliserCompteurCampagne_('DriveAI_MIGRATION'); // barre à 100 % sur le VRAI signal de fin
      journalInfo_('Migration', 'Migration vers la nouvelle taxonomie terminée (tag « ' + CONFIG.MIGRATION_TAG + ' »).');
    }
  } finally {
    try {
      props.setProperty('DriveAI_MIGRATION_JOUR_MS',
        aujourdhui + '|' + (consommeJour + (Date.now() - debutMigration)));
    } catch (e) { /* blip Properties : ne jamais avorter le tick */ }
  }
}

/**
 * Recense (compte, sans rien toucher) les documents RESTANT à migrer — même périmètre exact que
 * `migrerUnePage_` (domaines fixes non protégés, hors cibles C26-08), même prédicat (REST v3 si
 * disponible, repli `DriveApp` en test unitaire isolé). Borné par le garde.
 * @param {function():boolean} estBudgetDepasse
 * @return {{n:number, complet:boolean}}
 */
function compterRestantMigration_(estBudgetDepasse) {
  if (peutUtiliserRechercheRestMigration_()) {
    var recRest = collecterMigrationRest_(20000, estBudgetDepasse, null);
    return { n: recRest.ids.length, complet: recRest.complet && !recRest.erreur };
  }
  var etat = { n: 0, complet: true };
  var domaines = Object.keys(CONFIG.DOMAINES);
  for (var d = 0; d < domaines.length; d++) {
    if (estBudgetDepasse()) { etat.complet = false; break; }
    var dom = domaines[d];
    if (CONFIG.DOMAINES_PROTEGES.indexOf(dom) !== -1) continue;
    if ((CONFIG.REANALYSE_CIBLES || []).indexOf(dom) !== -1) continue;
    try {
      compterCampagneDossier_(DriveApp.getFolderById(CONFIG.DOMAINES[dom]), etat, estBudgetDepasse,
        function (f) { return estAMigrer_(f, CONFIG.MIGRATION_TAG); });
    } catch (e) {
      etat.complet = false; // domaine illisible → compte non fiable, on réessaiera (ou filet partiel)
    }
  }
  return etat;
}

/**
 * Recense les documents RESTANT à re-analyser (C26-08) — même périmètre que `reanalyserUnePage_`
 * (les seuls domaines de REANALYSE_CIBLES), même prédicat `estAReanalyser_`.
 * @param {function():boolean} estBudgetDepasse
 * @return {{n:number, complet:boolean}}
 */
function compterRestantReanalyse_(estBudgetDepasse) {
  var etat = { n: 0, complet: true };
  var cibles = CONFIG.REANALYSE_CIBLES;
  for (var d = 0; d < cibles.length; d++) {
    if (estBudgetDepasse()) { etat.complet = false; break; }
    if (CONFIG.DOMAINES_PROTEGES.indexOf(cibles[d]) !== -1) continue; // défense en profondeur
    try {
      // MÊME périmètre que `collecterAReanalyser_` — sinon la barre de progression compte une
      // population que la campagne ne traitera jamais, et « terminé » arrive à 30 %.
      compterCampagneDossier_(DriveApp.getFolderById(CONFIG.DOMAINES[cibles[d]]), etat, estBudgetDepasse,
        function (f) { return estAReanalyser_(f, CONFIG.REANALYSE_TAG); },
        !CONFIG.REANALYSE_RACINE_SEULE);
    } catch (e) {
      etat.complet = false;
    }
  }
  return etat;
}

/**
 * Compte récursif des fichiers d'un dossier qui matchent `predicat` (lecture seule, borné —
 * même squelette que `compterVracDossier_` du rangement). Un fichier illisible n'est pas compté
 * et n'avorte jamais le comptage.
 * @param {Folder} dossier
 * @param {{n:number, complet:boolean}} etat  muté en place
 * @param {function():boolean} estBudgetDepasse
 * @param {function(File):boolean} predicat
 */
function compterCampagneDossier_(dossier, etat, estBudgetDepasse, predicat, recursif) {
  if (etat.n > 20000) { etat.complet = false; return; } // plafond dur de sécurité
  var fi = dossier.getFiles();
  while (fi.hasNext()) {
    if (estBudgetDepasse()) { etat.complet = false; return; }
    try { if (predicat(fi.next())) etat.n++; } catch (e) { /* illisible : pas compté */ }
  }
  // `recursif` par DÉFAUT vrai : l'appelant historique (migration m1) ne passe pas l'argument et
  // garde exactement son comportement. Seule la re-analyse, qui vise une population À PLAT, le
  // passe à `false` (ADR-0056).
  if (recursif === false) return;
  var fo = dossier.getFolders();
  while (fo.hasNext()) {
    if (estBudgetDepasse()) { etat.complet = false; return; }
    var sub = fo.next();
    try {
      if (sub && typeof sub.getName === 'function' && estDossierExcluMigration_(sub.getName())) continue;
    } catch (e) { /* illisible : ignoré */ }
    compterCampagneDossier_(sub, etat, estBudgetDepasse, predicat, recursif);
    if (!etat.complet) return;
  }
}

/**
 * Vérifie si un fichier (via ses `parents` REST) appartient à au moins un domaine autorisé
 * tout en n'ayant AUCUN ancêtre protégé ou exclu (multi-parents strict, fail-closed, mémoïsé).
 * @param {string[]} parents
 * @param {Object} idsAutorises
 * @param {Object} idsProteges
 * @param {Object} memo  cache `{ folderId: { autorise: boolean, interdit: boolean } }`
 * @return {boolean}
 */
function estSousDomaineMigrationAutorise_(parents, idsAutorises, idsProteges, memo) {
  if (!parents || !parents.length) return false;
  function analyserDossier_(fid, pile, profondeur) {
    if (memo[fid]) return memo[fid];
    if (profondeur > 20 || pile[fid]) return { autorise: false, interdit: true };
    if (idsProteges[fid]) {
      memo[fid] = { autorise: false, interdit: true };
      return memo[fid];
    }
    if (idsAutorises[fid]) {
      memo[fid] = { autorise: true, interdit: false };
      return memo[fid];
    }
    pile[fid] = true;
    var autorise = false;
    var interdit = false;
    try {
      var dossier = DriveApp.getFolderById(fid);
      if (typeof dossier.getName === 'function' && estDossierExcluMigration_(dossier.getName())) {
        memo[fid] = { autorise: false, interdit: true };
        delete pile[fid];
        return memo[fid];
      }
      var iter = dossier.getParents();
      while (iter.hasNext()) {
        var parent = iter.next();
        var pid = parent && typeof parent.getId === 'function' ? parent.getId() : '';
        if (!pid) { interdit = true; break; }
        var res = analyserDossier_(pid, pile, profondeur + 1);
        if (res.interdit) { interdit = true; break; }
        if (res.autorise) autorise = true;
      }
    } catch (e) {
      interdit = true; // fail-closed : parent illisible → jamais touché
    }
    delete pile[fid];
    memo[fid] = { autorise: autorise && !interdit, interdit: interdit };
    return memo[fid];
  }

  var auMoinsUnAutorise = false;
  for (var i = 0; i < parents.length; i++) {
    var r = analyserDossier_(parents[i], {}, 0);
    if (r.interdit) return false;
    if (r.autorise) auMoinsUnAutorise = true;
  }
  return auMoinsUnAutorise;
}

/**
 * Collecte bornée des candidats `m2-inconnu` via recherche Drive REST v3 (`name contains 'Inconnu'`),
 * en filtrant strictement par périmètre de domaines autorisés et exclusions.
 * @param {number} max
 * @param {function():boolean} estBudgetDepasse
 * @param {Object|null} proteges
 * @return {{ids:string[], complet:boolean, erreur:boolean}}
 */
function collecterMigrationRest_(max, estBudgetDepasse, proteges) {
  var idsAutorises = {};
  var idsProteges = {};
  if (proteges) {
    Object.keys(proteges).forEach(function (k) { if (proteges[k]) idsProteges[k] = true; });
  } else if (typeof ensembleDomainesProteges_ === 'function') {
    var def = ensembleDomainesProteges_();
    Object.keys(def).forEach(function (k) { if (def[k]) idsProteges[k] = true; });
  }
  var ciblesReanalyse = CONFIG.REANALYSE_CIBLES || [];
  var domaines = Object.keys(CONFIG.DOMAINES);
  for (var d = 0; d < domaines.length; d++) {
    var dom = domaines[d];
    var domId = CONFIG.DOMAINES[dom];
    if (!domId) continue;
    if (CONFIG.DOMAINES_PROTEGES.indexOf(dom) !== -1) {
      idsProteges[domId] = true;
    } else if (ciblesReanalyse.indexOf(dom) === -1) {
      idsAutorises[domId] = true;
    }
  }

  var q = "name contains 'Inconnu' and trashed = false and mimeType != 'application/vnd.google-apps.folder'";
  var champs = 'nextPageToken,files(id,name,mimeType,parents)';
  var ids = [];
  var vus = {};
  var memo = {};
  var jeton = '';
  var pages = 0;
  var interrompue = false;

  try {
    do {
      if (estBudgetDepasse()) { interrompue = true; break; }
      var url = urlListeDrive_(q, champs, jeton, 100);
      var page = pageListeDrive_(url);
      var fichiers = page.files || [];
      for (var i = 0; i < fichiers.length && ids.length < max; i++) {
        if (estBudgetDepasse()) { interrompue = true; break; }
        var item = fichiers[i];
        if (!item || !item.id || vus[item.id]) continue;
        vus[item.id] = true;
        if (!estCandidatMigrationRest_(item, CONFIG.MIGRATION_TAG)) continue;
        if (estSousDomaineMigrationAutorise_(item.parents, idsAutorises, idsProteges, memo)) {
          ids.push(item.id);
        }
      }
      jeton = page.nextPageToken || '';
      pages++;
    } while (jeton && pages < MIGRATION_REST_PAGES_MAX_ && ids.length < max && !interrompue);
  } catch (e) {
    journalErreur_('Migration', 'Recherche REST migration : ' + e);
    return { ids: ids, complet: false, erreur: true };
  }

  return { ids: ids, complet: !interrompue && !jeton && ids.length < max, erreur: false };
}

/**
 * Une page de migration : collecte jusqu'à `MIGRATION_MAX_PAR_RUN` documents à re-traiter dans les
 * domaines fixes NON protégés, puis les repasse au pipeline. Même discipline anti-« faux terminé »
 * que le rangement (cf. P1-17) : une collecte en erreur force `reste = true`.
 * @param {function():boolean} estBudgetDepasse
 * @param {Object} proteges  ensemble {idDossierProtégé: true}
 * @return {{traites:number, collectes:number, reste:boolean}}
 */
function migrerUnePage_(estBudgetDepasse, proteges) {
  var ids = [];
  var erreurCollecte = false;
  var interrompue = false;

  if (peutUtiliserRechercheRestMigration_()) {
    var col = collecterMigrationRest_(CONFIG.MIGRATION_MAX_PAR_RUN, estBudgetDepasse, proteges);
    ids = col.ids;
    erreurCollecte = col.erreur;
    interrompue = estBudgetDepasse() || !col.complet;
  } else {
    // Domaines FIXES non protégés seulement. Les domaines AUTO (07·Santé) sont nés du pipeline
    // post-refonte : leur contenu est déjà à la nouvelle taxonomie (et `getFolderById(undefined)`
    // lèverait — même piège que le rangement, cf. P1-17). `_Doublons`/`_Technique`/files d'attente
    // ne sont pas des domaines : jamais parcourus.
    var domaines = Object.keys(CONFIG.DOMAINES);
    for (var d = 0; d < domaines.length && ids.length < CONFIG.MIGRATION_MAX_PAR_RUN; d++) {
      if (estBudgetDepasse()) break;
      var dom = domaines[d];
      if (CONFIG.DOMAINES_PROTEGES.indexOf(dom) !== -1) continue; // zone protégée : intouchée
      // Territoires C26-08 (ADR-0018) : ces domaines sont re-analysés en V2 par la campagne dédiée —
      // les laisser à m1 paierait DEUX analyses (v1 puis v2) sur les mêmes fichiers.
      if ((CONFIG.REANALYSE_CIBLES || []).indexOf(dom) !== -1) continue;
      try {
        collecterAMigrer_(DriveApp.getFolderById(CONFIG.DOMAINES[dom]), ids, CONFIG.MIGRATION_MAX_PAR_RUN, estBudgetDepasse);
      } catch (e) {
        erreurCollecte = true;
        journalErreur_('Migration', 'Domaine inaccessible (' + dom + ') : ' + e);
      }
    }
    interrompue = estBudgetDepasse();
  }

  var n = 0;
  for (var i = 0; i < ids.length; i++) {
    if (estBudgetDepasse()) { interrompue = true; break; }
    // Try PAR ITEM (ceinture-bretelles) : un item empoisonné ne doit jamais avorter le reste de la
    // page — sinon les fichiers collectés APRÈS lui sont affamés à chaque tick (même ordre de collecte).
    try {
      if (migrerFichier_(ids[i], proteges)) n++;
    } catch (e) {
      journalErreur_('Migration', 'Item sauté (' + ids[i] + ') : ' + e);
    }
  }

  return {
    traites: n,
    collectes: ids.length,
    reste: interrompue || erreurCollecte || ids.length >= CONFIG.MIGRATION_MAX_PAR_RUN
  };
}

/**
 * Collecte récursive des fichiers à migrer d'un dossier (IDs seuls — le déplacement pendant
 * l'itération invaliderait l'itérateur). Un fichier illisible ne doit JAMAIS avorter la collecte
 * (cf. incident r2/P1-17) : sauté, les autres continuent.
 * @param {Folder} dossier
 * @param {string[]} ids  accumulateur
 * @param {number} max
 * @param {function():boolean} estBudgetDepasse
 */
function collecterAMigrer_(dossier, ids, max, estBudgetDepasse) {
  var fi = dossier.getFiles();
  while (fi.hasNext() && ids.length < max) {
    if (estBudgetDepasse()) return;
    var f = fi.next();
    try {
      if (estAMigrer_(f, CONFIG.MIGRATION_TAG)) ids.push(f.getId());
    } catch (e) {
      journalErreur_('Migration', 'Fichier ignoré à la collecte (' + e + ')');
    }
  }
  var fo = dossier.getFolders();
  while (fo.hasNext() && ids.length < max) {
    if (estBudgetDepasse()) return;
    var sub = fo.next();
    try {
      if (sub && typeof sub.getName === 'function' && estDossierExcluMigration_(sub.getName())) continue;
    } catch (e) { /* illisible : ignoré */ }
    collecterAMigrer_(sub, ids, max, estBudgetDepasse);
  }
}

/**
 * Exécute le placement en place d'un document déjà classé (renommage seul ou déplacement+renommage)
 * et consigne l'opération réversible dans l'onglet `Actions` (ADR-0081, vague 4b).
 * @param {string} fileId
 * @param {string} parentId
 * @param {string} nomAvant
 * @param {string} dossierId
 * @param {string} nouveauNom
 * @param {string} source
 * @return {string} fileId si réussi, sinon ''
 */
function placerAvecJournalAction_(fileId, parentId, nomAvant, dossierId, nouveauNom, source) {
  if (dossierId === parentId && nouveauNom === nomAvant) return fileId;
  var ok = false;
  var typeAction = '';
  var avant = null;
  var apres = null;
  if (dossierId === parentId) {
    ok = !!renommer_(fileId, nouveauNom);
    typeAction = 'drive-renommer';
    avant = { nom: nomAvant };
    apres = { nom: nouveauNom };
  } else {
    ok = !!deplacerEtRenommer_(fileId, dossierId, parentId, nouveauNom);
    typeAction = 'drive-deplacer';
    avant = { parentId: parentId, nom: nomAvant };
    apres = { parentId: dossierId, nom: nouveauNom };
  }
  if (!ok) return '';
  if (typeof enregistrerAction_ === 'function') {
    enregistrerAction_(typeAction, fileId, avant, apres, source || '');
  }
  return fileId;
}

/**
 * Re-passe UN document classé au pipeline complet. Défense en profondeur (§1) : la zone protégée
 * est revérifiée en STRICT juste avant — un fichier multi-parents accroché à `04 · Immigration`
 * n'est JAMAIS touché ; on l'inscrit « zone protégée » sous la clé de migration pour que la
 * campagne converge (sinon il serait re-collecté à chaque passe, à vie).
 * Le nom COURANT (`AAAA-MM-JJ_Type_Émetteur`) est passé au LLM : c'est un excellent signal
 * (deviner-du-nom, chantier #3). Blob téléchargé 1× (mémoïsé), comme pour les partages.
 * @param {string} fileId
 * @param {Object} proteges
 * @return {boolean} vrai si le document a été soumis au pipeline.
 */
function migrerFichier_(fileId, proteges) {
  var cle = 'migre|' + CONFIG.MIGRATION_TAG + '|' + fileId;
  var f, nom, parentId, taille, date;
  try {
    f = DriveApp.getFileById(fileId);
    nom = f.getName();
    if (aParentProtege_(f, proteges, true)) { // STRICT : abstention si indéterminable (jamais détacher, §1)
      indexAjouter_(cle, { statut: 'zone protégée', nom: nom, domaine: '', chemin: '' }, '');
      journalInfo_('Migration', 'Fichier en zone protégée ignoré (non touché) : ' + nom);
      return false;
    }
    var parents = f.getParents();
    parentId = parents.hasNext() ? parents.next().getId() : '';
    // TOUTES les lectures de métadonnées restent DANS le try : un fichier devenu illisible entre la
    // collecte et ici doit être sauté (journalisé), jamais avorter la page ni bloquer la campagne.
    taille = f.getSize();
    date = f.getLastUpdated();
  } catch (e) {
    // Passe par la QUARANTAINE (compteur d'échecs) et non un simple log : un doc durablement
    // illisible finirait sinon re-collecté à chaque passe, à vie — `collectes` ne retomberait
    // jamais à 0 et la campagne ne se figerait JAMAIS (même filet que les échecs pipeline).
    gererEchec_({ cle: cle, nom: nom || fileId }, 'document illisible (migration) : ' + e);
    return false;
  }

  var blobMemo = null;
  function blobUneFois_() {
    if (blobMemo === null) blobMemo = f.getBlob();
    return blobMemo;
  }
  traiterDocument_({
    cle: cle,
    fileId: fileId, // DriveAI#898 : empreinte et taille lues par REST (ADR-0077), le blob n'est matérialisé que pour l'OCR
    nom: nom,
    taille: taille,
    expediteur: '',
    sujet: 'Reclassement (migration taxonomie)',
    date: date,
    ignorerDoublon: true, // son empreinte est déjà dans l'Index (il est classé) — pas « doublon de lui-même »
    blob: blobUneFois_,
    placer: function (dossierId, nouveauNom) {
      return placerAvecJournalAction_(fileId, parentId, nom, dossierId, nouveauNom, 'migration-taxonomie');
    }
  });
  return true;
}

/* ---------- C26-08 (ADR-0018) : campagne de RE-ANALYSE v2 CIBLÉE ---------- */

/**
 * Un fichier est à re-analyser s'il n'est ni Google natif/raccourci, ni déjà re-traité dans CETTE
 * campagne (clé `reanalyse|<tag>|fileId` — convergence). Pas de filtre par nom : les documents des
 * domaines ciblés sont DÉJÀ au format `AAAA-MM-JJ_…` (le prédicat du grand rangement ne s'applique
 * pas), c'est la clé de campagne SEULE qui porte la convergence.
 * @param {File} f  (interface : getId, getMimeType)
 * @param {string} tag  campagne courante (CONFIG.REANALYSE_TAG)
 * @return {boolean}
 */
function estAReanalyser_(f, tag) {
  if (indexContient_('epingle|' + f.getId())) return false; // épinglé par Marc (chat) → immunisé (convergence, ADR-0026)
  var mime = f.getMimeType() || '';
  if (mime.indexOf('application/vnd.google-apps') === 0) return false; // natif ou raccourci
  return !indexContient_('reanalyse|' + tag + '|' + f.getId());
}

/**
 * Applique une page de re-analyse v2 si la campagne n'est pas terminée. Appelé à chaque tick
 * (enveloppé + budget-gaté par l'appelant), APRÈS la migration : UNE SEULE campagne de masse à la
 * fois — C26-08 ne démarre qu'après la FIN de m1 (Property `DriveAI_MIGRATION` posée), sinon les
 * deux collecteurs se marcheraient dessus et paieraient double sur les arbres partagés.
 * @param {function():boolean} estBudgetDepasse
 */
function appliquerReanalyseCiblee_(estBudgetDepasse) {
  // ⚠️ C49-20 — L'INTERRUPTEUR EN PREMIER. Il passe AVANT la Property de fin de campagne :
  // arrêter une campagne EN COURS est précisément ce qu'on demande ici, et un flag placé
  // après un `return` qui le précède ne servirait qu'aux campagnes déjà finies.
  if (!CONFIG.REANALYSE_ACTIF) return;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('DriveAI_REANALYSE') === CONFIG.REANALYSE_TAG) return; // campagne déjà terminée
  if (!rangementTermine_()) return; // le grand rangement d'abord (même famille d'arbres)
  if (props.getProperty('DriveAI_MIGRATION') !== CONFIG.MIGRATION_TAG) return; // m1 d'abord (une campagne à la fois)
  if (estBudgetDepasse()) return;

  // BUDGET QUOTIDIEN (ADR-0056) — la campagne n'en avait AUCUN : seulement un sous-budget PAR TICK.
  // « Un plafond par RUN ne borne pas la JOURNÉE » (leçon §9, C28-42) : à 288 ticks × 2 min, elle
  // pouvait à elle seule dépasser le mur runtime d'Apps Script (~90 min/j) et geler TOUS les
  // déclencheurs, chien de garde compris (C28-29). Elle était aussi INVISIBLE de l'invariant
  // d'enveloppe, qui ne somme que les constantes `*_BUDGET_JOUR_MS` — le test restait vert pendant
  // que l'enveloppe croissait. Les deux trous se ferment ici (C28-86 le signalait depuis le 12/09).
  var aujourdhui = dateGmail_(new Date());
  var consommeJour = budgetJourReanalyse_(props, aujourdhui);
  if (consommeJour >= CONFIG.REANALYSE_BUDGET_JOUR_MS) return; // repris demain
  // SOUS-budget propre (même raison que MIGRATION_BUDGET_MS) : sans lui, chaque tick de campagne
  // consommerait ~tout le budget en OCR + Sonnet ×2 et épuiserait le quota JOURNALIER des triggers.
  // Borné AUSSI par le reliquat du jour : le dernier run de la journée ne déborde pas.
  var budgetRun = Math.min(CONFIG.REANALYSE_BUDGET_MS,
    CONFIG.REANALYSE_BUDGET_JOUR_MS - consommeJour);
  // ⚠️ RELIQUAT PLUS PETIT QU'UN DOCUMENT ⇒ on ne commence pas (🟠 revues code ET quotas ADR-0056).
  // Sans cette sortie, `murDemarrage` ci-dessous est CLAMPÉ À 0 par le `Math.max` : la garde devient
  // « elapsed > 0 », fausse au premier appel, et un document Sonnet ×2 (1 à 3 min) démarre quand
  // même avec quelques secondes de budget. La marge ne protège donc RIEN sur le dernier run de la
  // journée — celui, justement, où le mur DUR de 6 min tue l'exécution et fait fuir le budget.
  // Le reliquat perdu est borné par la marge elle-même (≤ 1 min sur 8), et il est REPRIS demain.
  if (budgetRun <= CONFIG.PILOTE_MARGE_DOC_MS) return;
  var debutReanalyse = Date.now();
  // ⚠️ MARGE DE DÉMARRAGE (revue quotas ADR-0056, patron `DocumentsID.gs`/`Reset.gs`) : le garde
  // n'est évalué qu'ENTRE deux documents. Sans marge, un document PRIS à la dernière seconde du
  // budget coûte encore 1 à 3 min (OCR + Sonnet ×2 + un retry) et peut pousser le tick au-delà du
  // mur DUR de 6 min d'Apps Script — où l'exécution est TUÉE : le `finally` ne tourne pas, les ms
  // du run ne sont pas inscrites (la fuite de budget se produit dans le run qui en a le plus
  // consommé), et le heartbeat du tick saute avec. La marge ferme la fuite ET le dépassement.
  var murDemarrage = budgetRun - CONFIG.PILOTE_MARGE_DOC_MS; // > 0 : garanti par la sortie ci-dessus
  var garde = function () {
    return estBudgetDepasse() || (Date.now() - debutReanalyse) > murDemarrage;
  };
  // ⚠️ DEUX MURS, comme `Reset.gs` (🟡 revues quotas ET sécurité ADR-0056). La marge existe pour ne
  // pas LANCER UN DOCUMENT LLM dans la dernière minute — le recensement, lui, est du pur comptage
  // Drive : lui imposer la même marge ampute sa fenêtre de moitié, et une fenêtre trop courte le
  // fait rendre `{n:0, complet:false}` trois fois de suite, après quoi le filet du compte partiel
  // ACCEPTE une base à 0, écrite une fois pour toutes (la barre dirait « 5 / 0 documents »).
  var gardeIO = function () {
    return estBudgetDepasse() || (Date.now() - debutReanalyse) > budgetRun;
  };
  try {

    // Nouveau tag = nouvelle campagne → barre VIERGE (même patron BARRE_TAG que m1/rangement).
    if (props.getProperty('DriveAI_REANALYSE_BARRE_TAG') !== CONFIG.REANALYSE_TAG) {
      props.deleteProperty('DriveAI_REANALYSE_BASE');
      props.deleteProperty('DriveAI_REANALYSE_TRAITES');
      props.deleteProperty('DriveAI_REANALYSE_RECENS');
      props.setProperty('DriveAI_REANALYSE_BARRE_TAG', CONFIG.REANALYSE_TAG);
    }

    // PHASE RECENSEMENT (C28-18) : même mécanique que m1 — ticks dédiés, filet du compte partiel.
    if (props.getProperty('DriveAI_REANALYSE_BASE') === null) {
      var essaisRecens = Number(props.getProperty('DriveAI_REANALYSE_RECENS')) || 0;
      var rec = compterRestantReanalyse_(gardeIO);
      if (!rec.complet && essaisRecens + 1 < CONFIG.RANGEMENT_RECENS_ESSAIS_MAX) {
        props.setProperty('DriveAI_REANALYSE_RECENS', String(essaisRecens + 1)); // partiel → réessai
        return;
      }
      props.setProperty('DriveAI_REANALYSE_BASE', String(rec.n || 0)); // complet, ou partiel accepté
      props.setProperty('DriveAI_REANALYSE_TRAITES', '0');
      props.deleteProperty('DriveAI_REANALYSE_RECENS'); // compteur d'essais soldé avec le recensement
      return; // tick dédié : la re-analyse reprend au tick suivant
    }

    var r = reanalyserUnePage_(garde, ensembleDomainesProteges_());
    if (r.traites) {
      majCompteurCampagne_('DriveAI_REANALYSE', r.traites); // barre (C28-18) — Properties seules
      journalInfo_('Réanalyse', r.traites + ' document(s) soumis à la re-analyse v2 (campagne « ' +
        CONFIG.REANALYSE_TAG + ' »).');
    }
    // Terminé SEULEMENT quand une passe complète (non interrompue, sans erreur) ne collecte plus rien.
    if (!r.reste && r.collectes === 0) {
      props.setProperty('DriveAI_REANALYSE', CONFIG.REANALYSE_TAG);
      // ⚠️ LE COMPTEUR N'EST PAS FIGÉ À 100 % (🔴 revue code ADR-0056). Depuis `RACINE_SEULE`, la
      // convergence est TOPOLOGIQUE : « plus rien à la racine de `06` ». Or cette racine n'est pas
      // drainée que par nous — la consolidation tourne AVANT, avec 24 min/j contre 8, en pure I/O,
      // et D8 ne protège explicitement PAS les fichiers à plat (c'est le but d'ADR-0052). Elle peut
      // donc emporter le stock, par son NOM et sa date FAUSSE, avant que nous l'ayons re-daté :
      // la passe suivante collecte 0, et la campagne se déclare finie sans avoir fait son travail.
      // `finaliserCompteurCampagne_` écrivait alors TRAITES = BASE — il EFFAÇAIT le seul chiffre qui
      // aurait dit « 41 re-datés sur 328 », à l'instant même où il fallait le lire (§1.6 : « une
      // campagne déclarée terminée qui ne l'est pas ne se signale pas »). On garde donc le compte
      // RÉEL : une barre à 41/328 marquée « terminé » se voit, un « terminée ✅ » nu, non.
      var traitesReels = Number(props.getProperty('DriveAI_REANALYSE_TRAITES')) || 0;
      var baseReelle = Number(props.getProperty('DriveAI_REANALYSE_BASE')) || 0;
      var ecart = baseReelle > 0 && traitesReels < baseReelle
        ? ' ⚠️ seulement ' + traitesReels + ' des ' + baseReelle +
          ' recensés ont été re-datés — le reste a quitté la racine avant nous'
        : '';
      journalInfo_('Réanalyse', 'Re-analyse v2 ciblée terminée (tag « ' + CONFIG.REANALYSE_TAG +
        ' ») : ' + traitesReels + ' / ' + baseReelle + ' documents.' + ecart);
    }
  } finally {
    // ms RÉELLEMENT consommées, écrites MÊME sur exception (jamais de fuite de budget) — patron
    // `DriveAI_MISSIONS_JOUR`. Le `try/catch` interne : un blip Properties ne doit pas avorter le tick.
    try {
      props.setProperty('DriveAI_REANALYSE_JOUR',
        aujourdhui + '|' + (consommeJour + (Date.now() - debutReanalyse)));
    } catch (e) { }
  }
}

/**
 * ms de re-analyse consommées AUJOURD'HUI (0 si l'enregistrement date d'un autre jour). PURE de
 * décision, lecture de Property. Jumeau de `budgetJourMissions_`.
 * @param {Properties} props @param {string} aujourdhui @return {number}
 */
function budgetJourReanalyse_(props, aujourdhui) {
  var brut = String(props.getProperty('DriveAI_REANALYSE_JOUR') || '');
  var sep = brut.indexOf('|');
  if (sep === -1) return 0;
  return brut.slice(0, sep) === aujourdhui ? (Number(brut.slice(sep + 1)) || 0) : 0;
}

/**
 * Une page de re-analyse : collecte jusqu'à `MIGRATION_MAX_PAR_RUN` documents (même unité de coût :
 * OCR + LLM lourds) dans les SEULS domaines de `REANALYSE_CIBLES`, puis les repasse au pipeline v2.
 * Même discipline anti-« faux terminé » que la migration : une collecte en erreur force `reste = true`.
 * @param {function():boolean} estBudgetDepasse
 * @param {Object} proteges  ensemble {idDossierProtégé: true}
 * @return {{traites:number, collectes:number, reste:boolean}}
 */
function reanalyserUnePage_(estBudgetDepasse, proteges) {
  var ids = [];
  var erreurCollecte = false;

  var cibles = CONFIG.REANALYSE_CIBLES;
  for (var d = 0; d < cibles.length && ids.length < CONFIG.MIGRATION_MAX_PAR_RUN; d++) {
    if (estBudgetDepasse()) break;
    var dom = cibles[d];
    if (CONFIG.DOMAINES_PROTEGES.indexOf(dom) !== -1) continue; // défense en profondeur (cibles fixes non protégées, verrouillé par test)
    try {
      collecterAReanalyser_(DriveApp.getFolderById(CONFIG.DOMAINES[dom]), ids, CONFIG.MIGRATION_MAX_PAR_RUN, estBudgetDepasse);
    } catch (e) {
      erreurCollecte = true;
      journalErreur_('Réanalyse', 'Domaine inaccessible (' + dom + ') : ' + e);
    }
  }

  var interrompue = estBudgetDepasse();
  var n = 0;
  for (var i = 0; i < ids.length; i++) {
    if (estBudgetDepasse()) { interrompue = true; break; }
    // Try PAR ITEM : un item empoisonné ne doit jamais avorter le reste de la page (même ordre de
    // collecte à chaque tick → les suivants seraient affamés à vie).
    try {
      if (reanalyserFichier_(ids[i], proteges)) n++;
    } catch (e) {
      journalErreur_('Réanalyse', 'Item sauté (' + ids[i] + ') : ' + e);
    }
  }

  return {
    traites: n,
    collectes: ids.length,
    reste: interrompue || erreurCollecte || ids.length >= CONFIG.MIGRATION_MAX_PAR_RUN
  };
}

/**
 * Ce domaine est-il en cours de RE-DATATION ? (ADR-0056 D11 — lu par la consolidation.)
 *
 * Vrai tant que le domaine figure dans `REANALYSE_CIBLES` ET que la campagne n'a pas convergé.
 * Échec FERMÉ inversé, volontairement : une lecture de Property qui lève rend `false`, donc la
 * consolidation reprend son comportement normal. Le pire cas est alors ce qui se passait AVANT ce
 * lot (des fichiers classés sur une date fausse, récupérables), jamais un blocage définitif du
 * rangement sur une panne transitoire — le mode de panne que §9 décrit comme le plus coûteux.
 * @param {string} domaine
 * @return {boolean}
 */
var _reDatationCache = null; // par EXÉCUTION Apps Script (une page de conso = des dizaines d'items)
function reDatationEnCours_(domaine) {
  try {
    if ((CONFIG.REANALYSE_CIBLES || []).indexOf(String(domaine)) === -1) return false;
    if (_reDatationCache === null) {
      _reDatationCache = PropertiesService.getScriptProperties().getProperty('DriveAI_REANALYSE')
        !== CONFIG.REANALYSE_TAG;
    }
    return _reDatationCache;
  } catch (e) {
    return false;
  }
}

/**
 * Collecte récursive des fichiers à re-analyser d'un dossier (IDs seuls — le déplacement pendant
 * l'itération invaliderait l'itérateur). Un fichier illisible ne doit JAMAIS avorter la collecte :
 * sauté, les autres continuent.
 * @param {Folder} dossier
 * @param {string[]} ids  accumulateur
 * @param {number} max
 * @param {function():boolean} estBudgetDepasse
 */
function collecterAReanalyser_(dossier, ids, max, estBudgetDepasse) {
  var fi = dossier.getFiles();
  while (fi.hasNext() && ids.length < max) {
    if (estBudgetDepasse()) return;
    var f = fi.next();
    try {
      if (estAReanalyser_(f, CONFIG.REANALYSE_TAG)) ids.push(f.getId());
    } catch (e) {
      journalErreur_('Réanalyse', 'Fichier ignoré à la collecte (' + e + ')');
    }
  }
  // ⚠️ RACINE SEULE (ADR-0056, 🔴 revue sécurité) — la descente récursive est CONDITIONNELLE.
  // La campagne c28-92 vise « les fichiers à plat à la racine de `06` », et c'est la population
  // que Marc a chiffrée en disant oui. Récursive, elle ramassait AUSSI tout ce que C28-90/C28-105
  // venaient de ranger — y compris les dossiers que Marc a construits lui-même — et les faisait
  // repasser par `planRoutageV2_`, qui calcule la cible DEPUIS LE SEUL NOM. Or les trois gardes
  // qui protègent le déjà-rangé (D8 cible faible, D9 ancêtre, D10 structure de Marc) vivent dans
  // `decisionConsolidation_`, PAS dans le flux : un document dont le nom n'apprend rien serait
  // reparti À PLAT à la racine du domaine — exactement le défaut que la contre-revue de C28-90
  // avait mesuré (332 des 475) et fermé, ré-ouvert par une autre porte.
  if (CONFIG.REANALYSE_RACINE_SEULE) return;
  var fo = dossier.getFolders();
  while (fo.hasNext() && ids.length < max) {
    if (estBudgetDepasse()) return;
    collecterAReanalyser_(fo.next(), ids, max, estBudgetDepasse);
  }
}

/**
 * Re-passe UN document classé au pipeline v2. Défense en profondeur (§1) : la zone protégée est
 * revérifiée en STRICT juste avant — un fichier multi-parents accroché à `04 · Immigration` n'est
 * JAMAIS touché ; on l'inscrit « zone protégée » sous la clé de campagne pour que la collecte
 * converge. Le nom COURANT (déjà `AAAA-MM-JJ_Type_Émetteur`) est passé au LLM : excellent signal.
 * Blob téléchargé 1× (mémoïsé). Échec de PLATEFORME (panne de compte) : `traiterDocument_` échoue
 * SANS inscrire la clé — le document est re-soumis au tick suivant, jamais mis en quarantaine à tort.
 * @param {string} fileId
 * @param {Object} proteges
 * @return {boolean} vrai si le document a été soumis au pipeline.
 */
/**
 * Date de référence d'une re-analyse : le préfixe `AAAA-MM[-JJ]` du nom COURANT s'il existe,
 * sinon la date Drive. PURE (testée).
 *
 * Pourquoi le nom prime : un document déjà classé porte dans son nom la date que le pipeline a
 * retenue la fois précédente — souvent la BONNE (lue dans l'en-tête du document). La date Drive,
 * elle, est la date de dernière modification du fichier, donc la date de l'import : c'est
 * exactement la valeur fausse que C28-92 vient corriger. La prendre comme référence ferait
 * REMPLACER une bonne date par une mauvaise chaque fois que la passe 2 échoue à relire la date.
 * @param {string} nom  nom courant du fichier
 * @param {Date} dateDrive  repli (getLastUpdated)
 * @return {Date}
 */
function dateReferenceReanalyse_(nom, dateDrive) {
  var m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(nom || ''));
  if (!m) return dateDrive;
  var an = Number(m[1]), mois = Number(m[2]), jour = Number(m[3] || 15);
  // Garde-fou de plausibilité : un préfixe absurde (`0000-99`) ne doit pas remplacer une date
  // réelle. Bornes larges — on refuse l'impossible, jamais le simplement ancien.
  if (!(an >= 1900 && an <= 2200 && mois >= 1 && mois <= 12 && jour >= 1 && jour <= 31)) return dateDrive;
  var d = new Date(an, mois - 1, jour);
  return isNaN(d.getTime()) ? dateDrive : d;
}

function reanalyserFichier_(fileId, proteges) {
  var cle = 'reanalyse|' + CONFIG.REANALYSE_TAG + '|' + fileId;
  var f, nom, parentId, taille, date;
  try {
    f = DriveApp.getFileById(fileId);
    nom = f.getName();
    if (aParentProtege_(f, proteges, true)) { // STRICT : abstention si indéterminable (jamais détacher, §1)
      indexAjouter_(cle, { statut: 'zone protégée', nom: nom, domaine: '', chemin: '' }, '');
      journalInfo_('Réanalyse', 'Fichier en zone protégée ignoré (non touché) : ' + nom);
      return false;
    }
    var parents = f.getParents();
    parentId = parents.hasNext() ? parents.next().getId() : '';
    // TOUTES les lectures de métadonnées restent DANS le try : un fichier devenu illisible entre la
    // collecte et ici doit être sauté (quarantaine), jamais avorter la page ni bloquer la campagne.
    taille = f.getSize();
    // ⚠️ DATE DE RÉFÉRENCE : le préfixe du NOM d'abord, `getLastUpdated()` seulement en repli
    // (🟠 revue sécurité ADR-0056). `dateNormalisee_` retombe sur la date de référence quand la
    // passe 2 rend `date_doc: null` — un scan mal OCRisé, par exemple. Avec `getLastUpdated()`,
    // `2015-06-12_Bulletin_Lyceea.pdf` serait renommé `2026-09-14_…` : il SORTIRAIT de la fenêtre
    // de scolarité, retomberait à plat, et la clé de campagne étant inscrite il ne serait PLUS
    // JAMAIS re-collecté (§9, « un verdict POSITIF qui déplace l'item est DÉFINITIF DE FAIT »).
    // C'est l'inverse exact du but de C28-92 : la campagne existe pour RÉPARER les dates, jamais
    // pour en détruire une bonne. Les ~89 fichiers des 328 qui ne portent PAS `2026` sont
    // précisément la population exposée. Repli inchangé pour un nom sans préfixe de date.
    date = dateReferenceReanalyse_(nom, f.getLastUpdated());
  } catch (e) {
    // Quarantaine (compteur d'échecs) et non simple log : un doc durablement illisible serait sinon
    // re-collecté à chaque passe, à vie — `collectes` ne retomberait jamais à 0.
    gererEchec_({ cle: cle, nom: nom || fileId }, 'document illisible (re-analyse v2) : ' + e);
    return false;
  }

  var blobMemo = null;
  function blobUneFois_() {
    if (blobMemo === null) blobMemo = f.getBlob();
    return blobMemo;
  }
  traiterDocument_({
    cle: cle,
    fileId: fileId, // DriveAI#898 : empreinte et taille lues par REST (ADR-0077), le blob n'est matérialisé que pour l'OCR
    nom: nom,
    taille: taille,
    expediteur: '',
    sujet: 'Re-analyse v2 ciblée (C26-08)',
    date: date,
    ignorerDoublon: true, // son empreinte est déjà dans l'Index (il est classé) — pas « doublon de lui-même »
    blob: blobUneFois_,
    placer: function (dossierId, nouveauNom) {
      return placerAvecJournalAction_(fileId, parentId, nom, dossierId, nouveauNom, 'reanalyse-ancien');
    }
  });
  return true;
}
