/**
 * MiroirFirestore.gs — Snapshot borné & strictement métadonnées (ADR-0007) pour le miroir
 * Firestore `databases/driveai` et l'ecosystem-bus via Cloud Run (`driveai-proxy`).
 *
 * ZÉRO texte brut, ZÉRO corps de document/mail, ZÉRO secret, sanctuaires masqués
 * (`04 · Immigration`, `Observatoire IA`, `Anna`).
 */

var MIROIR_MAX_SIGNAUX = 200;
var MIROIR_MAX_COPILOTE = 150;
var MIROIR_MAX_ENTITES = 250;
var MIROIR_MAX_LIENS = 200;
var MIROIR_MAX_ACTIONS = 150;
var MIROIR_MAX_FICHES = 100;

function miroirNorm_(s) {
  if (typeof normaliserCle_ === 'function') return normaliserCle_(s);
  var t = String(s == null ? '' : s).toLowerCase();
  return (t.normalize ? t.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : t)
    .replace(/\s+/g, ' ').trim();
}

/**
 * Vrai si un chemin ou domaine relève d'un sanctuaire intouchable
 * (`04 · Immigration`, `Observatoire IA`, `Anna`). PURE.
 */
function estSanctuaireMiroir_(chemin, domaine) {
  var vals = [domaine].concat(String(chemin || '').split('/'));
  for (var i = 0; i < vals.length; i++) {
    var seg = miroirNorm_(vals[i]);
    if (!seg) continue;
    if (seg === '04 · immigration' || seg.indexOf('04 · immigration') === 0) return true;
    if (seg === 'anna' || seg.indexOf('anna ') === 0) return true;
    if (seg === 'observatoire ia' || seg.indexOf('observatoire ia') === 0) return true;
  }
  return false;
}

/** Sanitise un slug Firestore conforme à `^[a-zA-Z0-9_\-.:|]+$`. PURE. */
function slugMiroir_(raw, prefixe) {
  var base = miroirNorm_(raw).replace(/[^a-zA-Z0-9_.:|-]+/g, '_').replace(/^_+|_+$/g, '');
  var pfx = prefixe ? miroirNorm_(prefixe).replace(/[^a-zA-Z0-9_.-]+/g, '_') + '_' : '';
  var pref = pfx && base && base.indexOf(pfx) !== 0 ? pfx : '';
  var res = (pref + (base || 'item')).slice(0, 110);
  return /^[a-zA-Z0-9_\-.:|]+$/.test(res) ? res : 'item_sanitise';
}

function isoDateMiroir_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) return val.toISOString();
  var s = String(val == null ? '' : val).trim();
  return s ? s.slice(0, 64) : '';
}

function nombreFiniOuNullMiroir_(val) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') return null;
  var n = typeof val === 'number' ? val : Number(String(val).replace(',', '.').trim());
  return isFinite(n) ? n : null;
}

function statutCopiloteMiroir_(statutRaw) {
  var s = miroirNorm_(statutRaw);
  if (s === 'applique' || s === 'executed' || s === 'execute') return 'executed';
  if (s === 'valide' || s === 'approved' || s === 'auto') return 'approved';
  if (s === 'ignore' || s === 'dismissed' || s === 'rejete') return 'dismissed';
  return 'pending';
}

function statutEntiteMiroir_(statutRaw) {
  var s = miroirNorm_(statutRaw);
  if (s === 'validee' || s === 'valide') return 'validee';
  if (s === 'rejetee' || s === 'rejete') return 'rejetee';
  if (s === 'ignoree' || s === 'ignore') return 'ignoree';
  return 'en_attente';
}

function statutActionMiroir_(statutRaw) {
  var s = miroirNorm_(statutRaw);
  if (s === 'annule' || s === 'echec' || s === 'failed' || s === 'erreur') return 'failed';
  if (s === 'en_cours' || s === 'running') return 'running';
  if (s === 'en_attente' || s === 'pending' || s === 'propose') return 'pending';
  return 'done';
}

/**
 * Construit un snapshot miroir PUR, borné et conforme ADR-0007 (zéro texte brut, zéro secret).
 * @param {Object} donnees Tableaux bruts lus depuis les onglets métadonnées de la Sheet.
 * @return {Object}
 */
function construireSnapshotMiroirPure_(donnees) {
  var d = donnees || {};
  var maj = isoDateMiroir_(d.updatedAt || new Date());

  var sante = (Array.isArray(d.sante) ? d.sante : []).slice(0, 20).map(function (r) {
    return String(Array.isArray(r) ? (r[0] || '') : r).slice(0, 220);
  }).filter(Boolean);

  var telemetrie = (Array.isArray(d.telemetrie) ? d.telemetrie : []).slice(0, 40).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    return {
      cle: String(row[0] || '').slice(0, 80),
      valeur: String(row[1] == null ? '' : row[1]).slice(0, 120),
      detail: String(row[2] == null ? '' : row[2]).slice(0, 160),
    };
  }).filter(function (x) { return !!x.cle; });

  var couts = (Array.isArray(d.couts) ? d.couts : []).slice(0, 40).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    return {
      operation: String(row[0] || '').slice(0, 80),
      appels: nombreFiniOuNullMiroir_(row[1]) || 0,
      dollars: nombreFiniOuNullMiroir_(row[2]) || 0,
    };
  }).filter(function (x) { return !!x.operation; });

  var reglages = (Array.isArray(d.reglages) ? d.reglages : []).slice(0, 30).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    return {
      cle: String(row[0] || '').slice(0, 80),
      valeur: String(row[1] == null ? '' : row[1]).slice(0, 120),
    };
  }).filter(function (x) { return !!x.cle; });

  var progression = (Array.isArray(d.progression) ? d.progression : []).slice(0, 50).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    return {
      operation: String(row[0] || '').slice(0, 80),
      statut: String(row[1] || '').slice(0, 40),
      restant: nombreFiniOuNullMiroir_(row[2]),
      estimation: String(row[3] || '').slice(0, 80),
    };
  }).filter(function (x) { return !!x.operation; });

  var signaux = (Array.isArray(d.signaux) ? d.signaux : []).slice(0, MIROIR_MAX_SIGNAUX).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    var fileId = slugMiroir_(row[0] || '', 'sig');
    var categorie = String(row[1] || '').slice(0, 80);
    var domaine = String(row[3] || '').slice(0, 100);
    var chemin = String(row[4] || '').slice(0, 180);
    var sanctuaire = estSanctuaireMiroir_(chemin, domaine);
    return {
      fileId: fileId,
      categorie: sanctuaire ? 'sanctuaire' : categorie,
      fournisseur: sanctuaire ? '[Sanctuaire protégé]' : String(row[2] || '').slice(0, 120),
      domaine: domaine,
      chemin: sanctuaire ? '[Sanctuaire protégé]' : chemin,
      dateDoc: String(row[5] || '').slice(0, 20),
      dateExpiration: String(row[6] || '').slice(0, 20),
      montant: sanctuaire ? null : nombreFiniOuNullMiroir_(row[7]),
      devise: sanctuaire ? '' : String(row[8] || '').slice(0, 10),
      finGarantie: String(row[9] || '').slice(0, 20),
      delaiRetour: String(row[10] || '').slice(0, 20),
      statutReclamation: sanctuaire ? 'non-applicable' : String(row[11] || '').slice(0, 32),
      sanctuaire: sanctuaire,
    };
  }).filter(function (x) { return x.fileId !== 'sig_item'; });

  var copilote = (Array.isArray(d.copilote) ? d.copilote : []).slice(0, MIROIR_MAX_COPILOTE).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    var cardId = slugMiroir_(row[0] || '', 'cop');
    var domaine = String(row[4] || '').slice(0, 100);
    var chemin = String(row[5] || '').slice(0, 180);
    var sanctuaire = estSanctuaireMiroir_(chemin, domaine);
    var validations = nombreFiniOuNullMiroir_(row[9]) || 0;
    return {
      cardId: cardId,
      horodatage: isoDateMiroir_(row[1]),
      domain: domaine || 'general',
      kind: String(row[3] || row[2] || 'signal').slice(0, 48),
      chemin: sanctuaire ? '[Sanctuaire protégé]' : chemin,
      title: sanctuaire ? '[Sanctuaire protégé]' : String(row[6] || '').slice(0, 160),
      status: statutCopiloteMiroir_(row[8]),
      priority: Math.max(0, Math.min(10, Math.round(validations || 5))),
      sanctuaire: sanctuaire,
      createdAt: isoDateMiroir_(row[1]) || maj,
      updatedAt: maj,
    };
  }).filter(function (x) { return x.cardId !== 'cop_item'; });

  var entites = (Array.isArray(d.entites) ? d.entites : []).slice(0, MIROIR_MAX_ENTITES).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    var nom = String(row[0] || '').slice(0, 120);
    var domaine = String(row[1] || '').slice(0, 100);
    var sanctuaire = estSanctuaireMiroir_('', domaine);
    return {
      slug: slugMiroir_(nom, domaine),
      nom: sanctuaire ? '[Sanctuaire protégé]' : nom,
      domaine: domaine,
      categorie: String(row[2] || '').slice(0, 80),
      type: String(row[3] || '').slice(0, 60),
      statut: statutEntiteMiroir_(row[4]),
      dossierId: String(row[5] || '').slice(0, 80),
      vuCount: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[8]) || 0)),
      createdAt: isoDateMiroir_(row[6]) || maj,
      updatedAt: maj,
    };
  }).filter(function (x) { return !!x.nom; });

  var liens = (Array.isArray(d.liens) ? d.liens : []).slice(0, MIROIR_MAX_LIENS).map(function (r, idx) {
    var row = Array.isArray(r) ? r : [];
    var domaine = String(row[4] || '').slice(0, 100);
    var chemin = String(row[5] || '').slice(0, 180);
    var sanctuaire = estSanctuaireMiroir_(chemin, domaine);
    var threadId = String(row[1] || '').slice(0, 64);
    var fileId = String(row[6] || '').slice(0, 80);
    return {
      id: slugMiroir_((threadId || 't') + '_' + (fileId || idx), 'lnk'),
      sourceType: 'gmail_thread',
      sourceId: threadId || ('msg_' + idx),
      targetType: 'drive_file',
      targetId: fileId || 'unknown',
      relation: 'mail_piece_jointe',
      label: sanctuaire ? '[Sanctuaire protégé]' : String(row[7] || '').slice(0, 120),
      domaine: domaine,
      createdAt: isoDateMiroir_(row[0]) || maj,
      updatedAt: maj,
    };
  });

  var actions = (Array.isArray(d.actions) ? d.actions : []).slice(0, MIROIR_MAX_ACTIONS).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    var id = slugMiroir_(row[0] || '', 'act');
    var cible = String(row[3] || '').slice(0, 140);
    var sanctuaire = estSanctuaireMiroir_(cible, '');
    return {
      id: id,
      actionType: String(row[2] || 'action').slice(0, 60),
      targetId: sanctuaire ? '[Sanctuaire protégé]' : cible,
      status: statutActionMiroir_(row[6]),
      payload: {
        sanctuaire: sanctuaire,
        horodatage: isoDateMiroir_(row[1]),
      },
      createdAt: isoDateMiroir_(row[1]) || maj,
      updatedAt: maj,
    };
  }).filter(function (x) { return x.id !== 'act_item'; });

  var employeurs = (Array.isArray(d.rapportPaies) ? d.rapportPaies : []).slice(0, 30).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    var manquantsTxt = String(row[3] || '').trim();
    return {
      employeur: String(row[0] || '').slice(0, 100),
      presentsCount: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[1]) || 0)),
      manquantsCount: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[2]) || 0)),
      manquants: manquantsTxt ? manquantsTxt.split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 36) : [],
    };
  }).filter(function (x) { return !!x.employeur; });

  var totalManquants = employeurs.reduce(function (acc, item) { return acc + item.manquantsCount; }, 0);

  var fiches = (Array.isArray(d.fiche) ? d.fiche : []).slice(0, MIROIR_MAX_FICHES).map(function (r) {
    var row = Array.isArray(r) ? r : [];
    var adr = String(row[0] || '').trim().toLowerCase();
    var at = adr.indexOf('@');
    return {
      domaineExpediteur: at >= 0 ? adr.slice(at + 1).slice(0, 80) : adr.slice(0, 80),
      filsVus: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[1]) || 0)),
      lus: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[2]) || 0)),
      repondus: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[3]) || 0)),
      etoiles: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[4]) || 0)),
      sansLire: Math.max(0, Math.round(nombreFiniOuNullMiroir_(row[5]) || 0)),
    };
  }).filter(function (x) { return !!x.domaineExpediteur; });

  return {
    schemaVersion: 1,
    adr: 'ADR-0007',
    updatedAt: maj,
    versionMoteur: String(d.versionMoteur || (typeof CONFIG !== 'undefined' && CONFIG.VERSION ? CONFIG.VERSION : '')),
    heartbeatMs: nombreFiniOuNullMiroir_(d.heartbeatMs) || 0,
    stateEngine: {
      sante: sante,
      telemetrie: telemetrie,
      couts: couts,
      reglages: reglages,
      progression: progression,
      heartbeatMs: nombreFiniOuNullMiroir_(d.heartbeatMs) || 0,
      versionMoteur: String(d.versionMoteur || (typeof CONFIG !== 'undefined' && CONFIG.VERSION ? CONFIG.VERSION : '')),
      updatedAt: maj,
    },
    signaux: signaux,
    copilote: copilote,
    entites: entites,
    liens: liens,
    actions: actions,
    mailBrain: {
      triApprisCount: Number(d.triApprisCount || 0),
      confianceCount: Number(d.confianceCount || 0),
      ficheCount: Number(d.ficheCount || fiches.length),
      fiches: fiches,
      quotaGmailSuspendu: !!d.quotaGmailSuspendu,
      updatedAt: maj,
    },
    rapportsPaies: {
      employeurs: employeurs,
      totalManquants: totalManquants,
      updatedAt: maj,
    },
  };
}

function lirePlageMiroir_(nom, nbCols, queueMax) {
  try {
    var f = feuille_(nom);
    var dern = f && typeof f.getLastRow === 'function' ? f.getLastRow() : 0;
    if (dern < 2) return [];
    var debut = queueMax ? Math.max(2, dern - queueMax + 1) : 2;
    return f.getRange(debut, 1, dern - debut + 1, nbCols).getValues();
  } catch (e) {
    return [];
  }
}

function compterLignesMiroir_(nom) {
  try {
    var f = feuille_(nom);
    var dern = f && typeof f.getLastRow === 'function' ? f.getLastRow() : 0;
    return dern >= 2 ? dern - 1 : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * Construit le snapshot miroir complet depuis les onglets DriveAI (zéro texte brut, ADR-0007).
 * @return {Object}
 */
function construireSnapshotMiroir_() {
  var props = PropertiesService.getScriptProperties();
  var hb = props ? Number(props.getProperty('DriveAI_LAST_TICK')) || 0 : 0;
  var quotaGmail = typeof estPanneGmail_ === 'function' ? estPanneGmail_() : false;
  return construireSnapshotMiroirPure_({
    updatedAt: new Date().toISOString(),
    versionMoteur: typeof CONFIG !== 'undefined' && CONFIG.VERSION ? CONFIG.VERSION : '',
    heartbeatMs: hb,
    quotaGmailSuspendu: quotaGmail,
    sante: lirePlageMiroir_('Santé', 1, 20),
    telemetrie: lirePlageMiroir_('Télémétrie', 3, 40),
    couts: lirePlageMiroir_('Coûts', 3, 40),
    reglages: lirePlageMiroir_('Réglages', 2, 30),
    progression: lirePlageMiroir_('Progression', 4, 50),
    signaux: lirePlageMiroir_('Signaux', 12, MIROIR_MAX_SIGNAUX),
    copilote: lirePlageMiroir_('Copilote', 10, MIROIR_MAX_COPILOTE),
    entites: lirePlageMiroir_('Entités', 9, MIROIR_MAX_ENTITES),
    liens: lirePlageMiroir_('Liens', 8, MIROIR_MAX_LIENS),
    actions: lirePlageMiroir_('Actions', 8, MIROIR_MAX_ACTIONS),
    rapportPaies: lirePlageMiroir_('RapportPaies', 4, 30),
    triApprisCount: compterLignesMiroir_('TriAppris'),
    confianceCount: compterLignesMiroir_('Confiance'),
    ficheCount: compterLignesMiroir_('Fiche'),
    fiche: lirePlageMiroir_('Fiche', 8, MIROIR_MAX_FICHES),
  });
}

/**
 * Pousse le snapshot miroir vers le relais Cloud Run (`POST /api/mirror/sync`), si configuré.
 * Best-effort : ne lève jamais et ne bloque jamais la fin de tick.
 */
function notifierMiroirCloudRun_() {
  var props = PropertiesService.getScriptProperties();
  var rawUrl = props ? String(props.getProperty('DriveAI_PROXY_URL') || '').trim().replace(/\/+$/, '') : '';
  var syncSecret = props ? String(props.getProperty('DriveAI_SYNC_SECRET') || '').trim() : '';
  var webappSecret = props ? String(props.getProperty('DriveAI_WEBAPP_SECRET') || '').trim() : '';
  var secret = rawUrl ? (syncSecret || webappSecret) : webappSecret;
  var baseUrl = rawUrl || (webappSecret ? 'https://drive-hub-qc.web.app' : '');
  if (!baseUrl || !secret) return { ok: false, envoye: false, raison: 'non configuré' };
  if (!/^https:\/\/[A-Za-z0-9.-]+/.test(baseUrl) && !/^http:\/\/localhost(?::\d+)?$/.test(baseUrl)) {
    return { ok: false, envoye: false, raison: 'url invalide' };
  }
  var snapshot = construireSnapshotMiroir_();
  var rep = UrlFetchApp.fetch(baseUrl + '/api/mirror/sync', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-driveai-sync-secret': secret },
    payload: JSON.stringify({ source: 'apps-script-tick', mirror: snapshot }),
    muteHttpExceptions: true,
  });
  var code = rep && typeof rep.getResponseCode === 'function' ? rep.getResponseCode() : 0;
  return { ok: code >= 200 && code < 300, envoye: true, code: code };
}
