/**
 * Agenda.gs — Rappels d'échéance automatiques dans Google Agenda (ADR-0081, vague 5).
 *
 * Crée un événement journée entière idempotent (`agenda|<filId>|<echeance>` dans `Index`)
 * lorsqu'un courriel sain annonce une vraie échéance future.
 * Zéro copie du contenu d'un courriel (ADR-0007) ; chaque rappel créé est consigné dans
 * `Actions` et tout échec d'autorisation ou d'API reste non bloquant (1 alerte/run).
 */

var _agendaCreesCeRun = 0;
var _agendaErreurSignaleeRun = false;

/**
 * Réinitialise les compteurs d'événements Agenda au début d'un tick.
 */
function reinitialiserAgendaRun_() {
  _agendaCreesCeRun = 0;
  _agendaErreurSignaleeRun = false;
}

/**
 * Valide une date d'échéance `"AAAA-MM-JJ"` comprise entre `dateRef` et `AGENDA_HORIZON_JOURS`. PURE.
 * @param {?Object} analyse
 * @param {Date} [dateRef]
 * @return {string} date validée `"AAAA-MM-JJ"`, ou `''`
 */
function extraireEcheanceAgenda_(analyse, dateRef) {
  if (!analyse || typeof analyse.echeance !== 'string') return '';
  var brut = analyse.echeance.trim();
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(brut);
  if (!m) return '';
  var an = Number(m[1]);
  var mois = Number(m[2]);
  var jour = Number(m[3]);
  var cibleUtc = Date.UTC(an, mois - 1, jour);
  var verif = new Date(cibleUtc);
  if (verif.getUTCFullYear() !== an || verif.getUTCMonth() !== mois - 1 || verif.getUTCDate() !== jour) {
    return '';
  }
  var ref = dateRef instanceof Date && !isNaN(dateRef.getTime()) ? dateRef : new Date();
  var refUtc = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  var diffJours = (cibleUtc - refUtc) / 86400000;
  var horizon = typeof CONFIG !== 'undefined' && CONFIG.AGENDA_HORIZON_JOURS ? CONFIG.AGENDA_HORIZON_JOURS : 365;
  if (diffJours < 0 || diffJours > horizon) return '';
  return brut;
}

/**
 * Construit un titre court et sûr pour Google Agenda sans exposer de contenu sensible. PURE.
 * @param {?Object} analyse
 * @param {string} [categorie]
 * @param {boolean} [zoneProtegee]
 * @return {string}
 */
function construireTitreAgenda_(analyse, categorie, zoneProtegee) {
  var cat = String(categorie || '').trim();
  if (zoneProtegee) {
    return ('DriveAI · Échéance ' + (cat || 'à vérifier')).slice(0, 80);
  }
  var res = analyse && typeof analyse.resume === 'string'
    ? analyse.resume.replace(/\s+/g, ' ').trim()
    : '';
  var titre = 'DriveAI · ' + (cat || 'Échéance') + (res ? ' — ' + res : '');
  return titre.slice(0, 80);
}

/**
 * Retourne le lendemain d'une date ISO `"AAAA-MM-JJ"` au même format (fin exclusive Calendar v3). PURE.
 * @param {string} dateIso
 * @return {string}
 */
function lendemainIsoAgenda_(dateIso) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIso || '').trim());
  if (!m) return '';
  var an = Number(m[1]), mois = Number(m[2]), jour = Number(m[3]);
  var d = new Date(Date.UTC(an, mois - 1, jour));
  if (d.getUTCFullYear() !== an || d.getUTCMonth() !== mois - 1 || d.getUTCDate() !== jour) return '';
  return new Date(Date.UTC(an, mois - 1, jour + 1)).toISOString().slice(0, 10);
}

/**
 * Crée un événement journée entière via Calendar REST v3 (`UrlFetchApp`, scope `calendar.events`, sans service avancé).
 * @param {string} titre
 * @param {string} dateIso
 * @param {string} desc
 * @return {string} identifiant d'événement créé
 */
function creerEvenementJourneeAgenda_(titre, dateIso, desc) {
  var finIso = lendemainIsoAgenda_(dateIso);
  if (!finIso) throw new Error('Date Agenda invalide : ' + dateIso);
  var ressource = {
    summary: titre,
    start: { date: dateIso },
    end: { date: finIso }
  };
  if (desc) ressource.description = desc;
  var rep = UrlFetchApp.fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify(ressource),
    muteHttpExceptions: true
  });
  var code = rep.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Calendar REST HTTP ' + code + ' : ' + String(rep.getContentText() || '').slice(0, 200));
  }
  var data = JSON.parse(rep.getContentText() || '{}');
  return data && data.id ? String(data.id) : '';
}

/**
 * Crée un rappel journée entière dans Google Agenda si l'échéance et toutes les gardes passent.
 * Défauts locaux (`AGENDA_ACTIF = true`, `AGENDA_MAX_PAR_RUN = 3`, `AGENDA_HORIZON_JOURS = 365`), surchargeables via `CONFIG`.
 * Idempotent via `Index`, journalisé dans `Actions`, jamais bloquant pour `tri-gmail`.
 * @param {string} filId
 * @param {Object} analyse
 * @param {Object} opts  `{ categorie, zoneProtegee, suspect, promoDeterministe, horsBoite, freinBudget, dateRef }`
 * @return {string} identifiant d'événement créé, ou `''`
 */
function creerRappelEcheanceAgenda_(filId, analyse, opts) {
  if (typeof CONFIG !== 'undefined' && CONFIG.AGENDA_ACTIF === false) return '';
  var maxRun = typeof CONFIG !== 'undefined' && CONFIG.AGENDA_MAX_PAR_RUN ? CONFIG.AGENDA_MAX_PAR_RUN : 3;
  if (_agendaCreesCeRun >= maxRun) return '';
  if (!filId || !opts || opts.freinBudget || opts.suspect || opts.promoDeterministe || opts.horsBoite) {
    return '';
  }

  var echeance = extraireEcheanceAgenda_(analyse, opts.dateRef || new Date());
  if (!echeance) return '';

  var cle = 'agenda|' + filId + '|' + echeance;
  if (typeof indexContient_ === 'function' && indexContient_(cle)) return '';

  var titre = construireTitreAgenda_(analyse, opts.categorie, !!opts.zoneProtegee);
  var desc = typeof lienGmail_ === 'function' ? ('Lien Gmail : ' + lienGmail_(filId)) : '';

  try {
    var eventId = creerEvenementJourneeAgenda_(titre, echeance, desc);
    _agendaCreesCeRun++;
    if (typeof indexAjouter_ === 'function') {
      indexAjouter_(cle, {
        statut: 'agenda',
        nom: titre,
        domaine: String(opts.categorie || ''),
        chemin: echeance
      });
    }
    if (typeof enregistrerAction_ === 'function') {
      enregistrerAction_('agenda-creer', eventId || ('evt-' + filId), '',
        { titre: titre, date: echeance }, 'fil:' + filId);
    }
    return eventId || cle;
  } catch (e) {
    if (!_agendaErreurSignaleeRun) {
      _agendaErreurSignaleeRun = true;
      if (typeof journalErreur_ === 'function') {
        journalErreur_('Agenda', 'Création de rappel Google Agenda impossible : ' + e);
      }
    }
    return '';
  }
}

/** Rappel Google Agenda idempotent à J-90 ou J-30 pour une expiration `Signaux` (titre neutre si `zoneProtegee`). */
function creerRappelExpirationAgenda_(signal, jalonJours, opts) {
  var jalon = Number(jalonJours), maxRun = typeof CONFIG !== 'undefined' && CONFIG.AGENDA_MAX_PAR_RUN ? CONFIG.AGENDA_MAX_PAR_RUN : 3;
  if ((typeof CONFIG !== 'undefined' && CONFIG.AGENDA_ACTIF === false) || (jalon !== 90 && jalon !== 30) || _agendaCreesCeRun >= maxRun || !signal || !signal.fileId || (opts && opts.freinBudget)) return '';
  var ref = (opts && opts.dateRef instanceof Date && !isNaN(opts.dateRef.getTime())) ? opts.dateRef : new Date();
  var exp = extraireEcheanceAgenda_({ echeance: signal.dateExpiration }, ref);
  if (!exp) return '';
  var cle = 'agenda-exp|' + signal.fileId + '|' + jalon + '|' + exp;
  if (typeof indexContient_ === 'function' && indexContient_(cle)) return '';
  var dom = String(signal.domaine || '').trim(), chem = String(signal.chemin || '').trim(), cat = String(signal.categorie || '').trim(), fourn = String(signal.fournisseur || '').trim();
  var zoneProt = !!(opts && opts.zoneProtegee) || (typeof estZoneProtegeeCopilote_ === 'function' && estZoneProtegeeCopilote_(chem, dom)) ||
    dom === '04 · Immigration' || dom === 'Anna' || chem.indexOf('04 · Immigration') === 0 || chem.indexOf('Anna') === 0 ||
    (typeof toucheZoneProtegee_ === 'function' && toucheZoneProtegee_([dom, chem, cat, fourn].join(' ')));
  var titre = (zoneProt ? ('DriveAI · Échéance document à vérifier (J-' + jalon + ')')
    : ('DriveAI · Expiration ' + (cat || 'document') + (fourn ? ' — ' + fourn : '') + ' (J-' + jalon + ')')).slice(0, 80);
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(exp), refUtc = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  var dateEvtIso = new Date(Math.max(refUtc, Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - jalon * 86400000)).toISOString().slice(0, 10);
  var desc = 'Lien Drive : https://drive.google.com/file/d/' + encodeURIComponent(signal.fileId) + '/view';
  try {
    var eventId = creerEvenementJourneeAgenda_(titre, dateEvtIso, desc);
    _agendaCreesCeRun++;
    if (typeof indexAjouter_ === 'function') indexAjouter_(cle, { statut: 'agenda', nom: titre, domaine: zoneProt ? 'Zone protégée' : (dom || cat), chemin: exp });
    if (typeof enregistrerAction_ === 'function') enregistrerAction_('agenda-creer', eventId || ('evt-' + signal.fileId), '', { titre: titre, date: dateEvtIso, jalon: 'J-' + jalon }, 'file:' + signal.fileId);
    return eventId || cle;
  } catch (e) {
    if (!_agendaErreurSignaleeRun) { _agendaErreurSignaleeRun = true; if (typeof journalErreur_ === 'function') journalErreur_('Agenda', 'Création de rappel Google Agenda impossible : ' + e); }
    return '';
  }
}
