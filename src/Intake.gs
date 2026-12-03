/**
 * Intake.gs — Dépôt manuel : scan du dossier `00 · À trier` (Phase 2).
 *
 * Seconde source d'intake, à parité avec Gmail : chaque fichier déposé est
 * OCRisé, analysé et routé par le même pipeline (Pipeline.gs / Router.gs).
 *
 * Différence clé : un dépôt est explicitement là POUR être trié → on le DÉPLACE
 * (jamais de copie, jamais de suppression) vers sa destination finale. Le déplacement préserve l'ID Drive, donc la clé d'idempotence
 * `drive|fileId` reste valable et le fichier n'est pas re-traité — SAUF si Marc le REMET dans le dossier (ADR-0071) :
 * la dernière ligne d'Index du fichier dit alors qu'il a été placé ailleurs, et il est re-traité UNE fois (clé `redepot|id|n`).
 *
 * ÉQUITÉ (R3, correctif « file affamée » 2026-07-07) : le grand rangement re-alimente ce même
 * dossier en continu et l'itérateur Drive sert les plus RÉCENTS d'abord — sans tri, un dépôt
 * manuel coulait indéfiniment derrière les arrivages (vécu : un PDF déposé un soir, toujours
 * pas traité 11 h et ~130 ticks plus tard). La page est donc (a) COMPOSÉE de fichiers
 * TRAITABLES seulement (les déjà-indexés ne la remplissent plus — quarantaine ET natifs sans
 * export inclus, ces derniers étant inscrits à l'Index avec le statut `natif` : un mur de skips
 * n'affame plus le reste) et (b) TRIÉE du plus ANCIEN au plus récent APRÈS collecte complète
 * (tronquer avant le tri garderait les plus récents — l'inverse de l'équité).
 */

/**
 * Traite un lot de fichiers de `00 · À trier`.
 * @param {function():boolean} estBudgetDepasse  garde-temps partagé du run
 * @param {Object=} options  `{ sauterVeille?: boolean }` sous coupe-circuit quotidien
 */
function traiterDepots_(estBudgetDepasse, options) {
  if (typeof veillerDrive_ === 'function' && !(options && options.sauterVeille)) {
    try { veillerDrive_(estBudgetDepasse); }
    catch (e) { journalErreur_('VeilleDrive', String(e)); }
  }
  var dossier = DriveApp.getFolderById(CONFIG.DOSSIERS.A_TRIER);

  // Collecte LECTURE SEULE (le déplacement pendant l'itération invaliderait l'itérateur),
  // bornée par INTAKE_SCAN_MAX (parcours) + le garde-temps (leçon : garde-temps sur TOUT lot Drive).
  var it = dossier.getFiles();
  var candidats = [];
  var parcourus = 0;
  while (it.hasNext() && parcourus < CONFIG.INTAKE_SCAN_MAX && !estBudgetDepasse()) {
    parcourus++;
    var f = it.next();
    var id = f.getId();
    var cleRedepot = '';
    if (indexContient_('drive|' + id)) {
      // Déjà traité/quarantainé/natif : jamais dans la page — SAUF remise par Marc (ADR-0071), jugée sur l'Index.
      cleRedepot = cleRedepot_(id);
      if (!cleRedepot) continue;
    }
    // NB. l'intake filtre SUR `drive|`, PAS `epingle|` (C28-30) — VOLONTAIRE : un fichier épinglé ne
    // peut atterrir ici que par un RE-DÉPÔT MANUEL de Marc (le moteur refuse cible=00·À trier), et là
    // le re-tri est le comportement VOULU ; un skip `epingle|` le coincerait à vie dans À trier.
    var date = 0;
    try { date = f.getLastUpdated().getTime(); } catch (e) { /* date illisible → tête de file */ }
    candidats.push({ id: id, date: date, cle: cleRedepot });
  }

  // Tri AVANT troncature : la page = les INTAKE_PAGE plus ANCIENS parmi tous les collectés
  // (tronquer à la collecte prendrait les premiers servis par l'itérateur = les plus récents).
  ordonnerDepots_(candidats);
  if (candidats.length > CONFIG.INTAKE_PAGE) candidats.length = CONFIG.INTAKE_PAGE;

  for (var i = 0; i < candidats.length; i++) {
    if (estBudgetDepasse()) {
      journalInfo_('Intake', 'Budget temps atteint — reprise au prochain tick.');
      return;
    }
    // Try PAR ITEM : un fichier empoisonné (métadonnée illisible…) trié en tête de FIFO ne doit
    // JAMAIS geler la boucle ni le reste du tick (il serait re-servi premier à chaque tick).
    try { traiterFichierDepose_(candidats[i].id, candidats[i].cle); }
    catch (e) { journalErreur_('Intake', 'Dépôt en échec (' + candidats[i].id + ') : ' + e); }
  }
}

/**
 * ADR-0071 — statuts d'Index posés par le pipeline quand il PLACE un fichier ailleurs que dans `00 · À trier`.
 * Un résident légitime du dossier (`quarantaine`, `natif`, `zone protégée`) n'en fait pas partie : il reste en place.
 */
var REDEPOT_STATUTS_PLACEMENT = ['classé', 'à vérifier', 'doublon', 'technique', 'média'];
/** Remises d'un même fichier au plus (au-delà : plus de re-traitement, signalé). */
var REDEPOT_CLES_MAX = 20;
var REDEPOT_MEMO_PROP = 'DriveAI_REDEPOT_RESIDENTS';

/**
 * Clés d'Index d'un fichier qui a peut-être été remis : la DERNIÈRE ligne connue (`drive|id`, puis `redepot|id|1`…)
 * et la clé de la PROCHAINE remise (première `redepot|id|n` absente). PURE : `existe(cle)` est injecté.
 * @param {string} fileId
 * @param {function(string):boolean} existe
 * @return {?{derniere:string, suivante:string}} null si le plafond de remises est atteint
 */
function clesRedepot_(fileId, existe) {
  var derniere = 'drive|' + fileId;
  for (var n = 1; n <= REDEPOT_CLES_MAX; n++) {
    var cle = 'redepot|' + fileId + '|' + n;
    if (!existe(cle)) return { derniere: derniere, suivante: cle };
    derniere = cle;
  }
  return null;
}

/**
 * Une ligne d'Index dit-elle « placé ailleurs » ? PURE. Statut de placement ET chemin non vide : un statut inconnu ou
 * une ligne sans chemin n'est jamais une remise (échec fermé).
 * @param {?{statut:string, chemin:string}} ligne
 * @return {boolean}
 */
function ligneEstUnPlacement_(ligne) {
  if (!ligne) return false;
  return REDEPOT_STATUTS_PLACEMENT.indexOf(ligne.statut) !== -1 && String(ligne.chemin || '') !== '';
}

/** Résidents de `00 · À trier` déjà jugés (`id:ligne`), lus UNE fois par run. Ne lève jamais. */
function memoResidentsRedepot_() {
  if (_redepotMemoRun !== null) return _redepotMemoRun;
  var liste = [];
  try {
    var brut = PropertiesService.getScriptProperties().getProperty(REDEPOT_MEMO_PROP);
    var lu = brut ? JSON.parse(brut) : [];
    if (Array.isArray(lu)) liste = lu;
  } catch (e) {
    journalErreur_('Intake', 'Mémo des résidents de 00·À trier illisible (re-jugés, au plus ' +
      CONFIG.REDEPOT_VERIF_MAX_RUN + ' par run) : ' + e);
  }
  _redepotMemoRun = liste;
  return liste;
}

/** Mémorise un résident jugé (borné aux REDEPOT_MEMO_MAX plus récents). Ne lève jamais. */
function memoriserResidentRedepot_(entree) {
  var liste = memoResidentsRedepot_();
  liste.push(entree);
  if (liste.length > CONFIG.REDEPOT_MEMO_MAX) liste.splice(0, liste.length - CONFIG.REDEPOT_MEMO_MAX);
  try { PropertiesService.getScriptProperties().setProperty(REDEPOT_MEMO_PROP, JSON.stringify(liste)); }
  catch (e) { journalErreur_('Intake', 'Mémo des résidents de 00·À trier non écrit : ' + e); }
}

/**
 * ADR-0071 — un fichier de `00 · À trier` DÉJÀ à l'Index (`drive|id`) a-t-il été REMIS par Marc ?
 * Oui si la dernière ligne d'Index du fichier dit qu'il a été placé ailleurs (`ligneEstUnPlacement_`) : on rend alors la
 * clé de CETTE remise (`redepot|id|n`), à passer au pipeline. Non (`''`) pour un résident légitime, pour un fichier à
 * juger plus tard (plafond de lectures du run) et dans tout cas douteux. Ne lève jamais : un contrôle qui casse ne doit
 * pas geler l'intake (le fichier reste en place, comme avant).
 * @param {string} fileId
 * @return {string} clé de remise, ou '' pour ne rien faire
 */
function cleRedepot_(fileId) {
  try {
    var cles = clesRedepot_(fileId, indexContient_);
    if (!cles) {
      journalErreur_('Intake', 'Fichier remis ' + REDEPOT_CLES_MAX + ' fois dans 00·À trier : laissé en place (' + fileId + ').');
      return '';
    }
    var ligneN = indexLigneDe_(cles.derniere);
    if (!ligneN) return ''; // ligne inconnue (ajoutée dans ce run, cache incertain) : on ne décide pas
    var entree = fileId + ':' + ligneN;
    if (memoResidentsRedepot_().indexOf(entree) !== -1) return ''; // déjà jugé résident
    if (_nbLecturesRedepotRun >= CONFIG.REDEPOT_VERIF_MAX_RUN) return ''; // jugé au prochain tick
    _nbLecturesRedepotRun++;
    var ligne = lireLigneIndex_(cles.derniere);
    if (!ligne) return '';
    if (ligneEstUnPlacement_(ligne)) {
      journalInfo_('Intake', 'Re-dépôt détecté (' + ligne.statut + ' → ' + ligne.chemin + ') : ' + ligne.nom + ' → re-traité une fois (' + cles.suivante + ').');
      return cles.suivante;
    }
    memoriserResidentRedepot_(entree);
    return '';
  } catch (e) {
    journalErreur_('Intake', 'Contrôle de re-dépôt en échec (' + fileId + '), fichier laissé en place : ' + e);
    return '';
  }
}

/** Tri EN PLACE du plus ancien au plus récent (FIFO d'équité). PURE (testée). */
function ordonnerDepots_(candidats) {
  candidats.sort(function (a, b) { return a.date - b.date; });
  return candidats;
}

/**
 * Construit le descripteur d'un fichier déposé et le passe au pipeline.
 * Le `getFileById` et la lecture des métadonnées sont protégés : si Marc a
 * supprimé/déplacé le fichier entre la collecte des IDs et son traitement,
 * on journalise et on continue le lot (jamais d'arrêt brutal).
 * @param {string} fileId
 * @param {string=} cleRedepot  clé `redepot|id|n` d'un fichier REMIS par Marc (ADR-0071) : remplace `drive|id` et
 *                              neutralise le fast-path doublon (son empreinte est déjà à l'Index)
 */
function traiterFichierDepose_(fileId, cleRedepot) {
  var cleDepot = cleRedepot || 'drive|' + fileId;
  var f, mime, nom;
  try {
    f = DriveApp.getFileById(fileId);
    mime = f.getMimeType();
    nom = f.getName();
  } catch (e) {
    journalErreur_('Intake', 'Fichier déposé illisible (' + fileId + ') : ' + e);
    return;
  }
  // Métadonnées SECONDAIRES lues sous garde individuelle : un getSize/getLastUpdated qui lève
  // (déjà toléré à la collecte) ne doit pas faire échouer le fichier — surtout que le tri FIFO
  // place justement « date illisible » en TÊTE de page (il gèlerait la file à chaque tick).
  var taille = 0, date;
  try { taille = f.getSize(); } catch (e) { /* natif/indisponible → 0 */ }
  try { date = f.getLastUpdated(); } catch (e) { date = new Date(); /* repli : date de traitement */ }

  var aTrier = CONFIG.DOSSIERS.A_TRIER;

  // Fichiers Google NATIFS (Docs/Sheets/Slides) : pas d'octets (getSize() = 0), mais leur TEXTE
  // s'exporte directement (R3 — la capacité qui manquait ; avant, ils stagnaient « laissés en
  // place » à vie). Le texte exporté sert d'extrait ET d'empreinte (hash stable du contenu).
  if (mime && mime.indexOf('application/vnd.google-apps') === 0) {
    if (!exportNatifMime_(mime)) {
      // Type SANS export texte (Forms, dessin…) : hors de portée PAR CONCEPTION → inscrit à
      // l'Index (statut `natif`, fichier laissé en place) pour sortir de la page d'intake et du
      // seuil de file du rangement, + signalé une fois à Marc. (Un futur lecteur devra purger
      // ces lignes, comme `dequarantaine` purge les `quarantaine`.)
      signalerNatifUneFois_(fileId, nom);
      indexAjouter_(cleDepot, { statut: 'natif', domaine: '', chemin: '', nom: nom });
      return;
    }
    var texte = exporterTexteNatif_(fileId, mime);
    if (texte === null) {
      // Export ÉCHOUÉ (HTTP/réseau) sur un type exportable : échec STANDARD — compté, re-tenté,
      // quarantaine après QUARANTAINE_MAX (sinon : 1 fetch + 1 ligne d'erreur par tick, à vie).
      gererEchec_({ cle: cleDepot, nom: nom }, 'export du texte natif échoué');
      return;
    }
    traiterDocument_({
      cle: cleDepot,
      fileId: fileId,
      natif: true, // ADR-0077 : Drive n'a ni md5 ni taille pour un natif → export haché, taille non comparée
      nom: nom,
      taille: texte.length,
      expediteur: '',
      sujet: 'Dépôt manuel (fichier Google)',
      date: date,
      // Texte quasi vide (deck d'images, tableur vierge…) : deux exports vides partagent le même
      // MD5 → sans ce bypass, le 2ᵉ partirait en `_Doublons` en silence (mal rangé à vie).
      ignorerDoublon: !!cleRedepot || texte.length < CONFIG.OCR_MIN_CARS_EXPLOITABLE,
      // ADR-0072 : ce MD5 n'identifie rien, le pipeline ne l'écrit pas à l'Index (le drapeau ci-dessus n'y survit pas).
      empreinteNonIdentifiante: texte.length < CONFIG.OCR_MIN_CARS_EXPLOITABLE,
      blob: function () { return Utilities.newBlob(texte, 'text/plain', nom + '.txt'); },
      placer: function (dossierId, nouveauNom) {
        if (!deplacerEtRenommer_(fileId, dossierId, aTrier, nouveauNom)) return '';
        if (typeof enregistrerAction_ === 'function') {
          enregistrerAction_('drive-deplacer', fileId, { parentId: aTrier, nom: nom },
            { parentId: dossierId, nom: nouveauNom }, 'Classement dépôt manuel');
        }
        return fileId;
      }
    });
    return;
  }

  var src = {
    cle: cleDepot, // `drive|<id>` : l'ID Drive est unique et stable, y compris après déplacement/renommage
    fileId: fileId, // ADR-0077 : empreinte et taille lues par REST, sans télécharger (à toute taille)
    nom: nom,
    taille: taille,
    expediteur: '',
    sujet: 'Dépôt manuel',
    date: date,
    blob: function () { return f.getBlob(); },
    placer: function (dossierId, nouveauNom) {
      if (!deplacerEtRenommer_(fileId, dossierId, aTrier, nouveauNom)) return '';
      if (typeof enregistrerAction_ === 'function') {
        enregistrerAction_('drive-deplacer', fileId, { parentId: aTrier, nom: nom },
          { parentId: dossierId, nom: nouveauNom }, 'Classement dépôt manuel');
      }
      return fileId;
    }
  };
  // Remise par Marc : l'empreinte est déjà à l'Index, sans ce bypass le fichier repartirait en `_Doublons` (ADR-0071).
  if (cleRedepot) src.ignorerDoublon = true;
  traiterDocument_(src);
}

/**
 * Journalise UN fichier Google natif laissé en place UNE seule fois (Property mémoire, bornée) —
 * avant R2, chaque tick re-journalisait chaque natif : 2 fichiers = ~576 lignes/jour de bruit
 * (le Journal borné tournait pour rien et le diagnostic était pollué).
 * @param {string} fileId
 * @param {string} nom
 */
function signalerNatifUneFois_(fileId, nom) {
  try {
    var props = PropertiesService.getScriptProperties();
    var ids;
    try { ids = JSON.parse(props.getProperty('DriveAI_NATIFS_SIGNALES') || '[]'); } catch (e) { ids = []; }
    if (!Array.isArray(ids)) ids = [];
    if (ids.indexOf(fileId) !== -1) return; // déjà signalé
    ids.push(fileId);
    if (ids.length > 50) ids = ids.slice(-50); // borne (au pire, un vieux natif se re-signale)
    props.setProperty('DriveAI_NATIFS_SIGNALES', JSON.stringify(ids));
  } catch (e) { /* Property indisponible → on journalise quand même (au pire du bruit) */ }
  journalInfo_('Intake', 'Fichier Google natif laissé dans 00·À trier (signalé une fois) : ' + nom);
}
