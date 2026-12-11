/**
 * WebApp.gs — pont HTTP entre l'app (SPA)/GitHub Actions et le moteur. Actions :
 *
 *  - (défaut) « Vérifier maintenant » (#20) : déclencheur PONCTUEL du tick (idempotent,
 *    LockService, garde-temps) — réponse non lue par l'app (no-cors).
 *  - `action=pas-suspect`, `hub-summary`, `gardes-app`, `annuler-action` : actions de l'app (secret web app), sans
 *    aucun appel LLM. L'app POSTe en Content-Type text/plain (requête « simple », pas de
 *    préflight) — Apps Script renvoie alors un CORS lisible (`*`).
 *    (La recherche IA, le chat à outils et les actions `mcp-*` du connecteur MCP ont été RETIRÉS
 *    par l'ADR-0074 le 05/11/2026 : plus aucun appel LLM ne part d'ici.)
 *  - `action=pousser-reset` (ADR-0032) : GitHub Actions pousse UNE passe du grand rangement,
 *    exécutée SYNCHRONEMENT ici — hors du quota des DÉCLENCHEURS, comme un clic de Marc dans
 *    l'éditeur. ⚠️ Ne JAMAIS router vers `actionTickPonctuel_` (elle CRÉE un déclencheur, donc
 *    consommerait le quota que tout ce montage protège). Secret CI.
 *  - `action=assurer-trigger` (ADR-0032) : ré-installe le déclencheur après un déploiement —
 *    remplace le dernier geste manuel de Marc. Secret CI.
 *  - `action=audit-tri` (ADR-0075 §3, Marc le 05/11/2026 : « fais tout toi ») : lance l'audit du tri sujet + corps
 *    (lecture pure, onglet « Audit tri ») et ne rend que des COMPTEURS et des métadonnées. Secret CI.
 *
 * Secrets — DEUX, jamais confondus (le 3ᵉ, `DriveAI_MCP_SECRET`, est parti avec le MCP, ADR-0074) :
 *  - `DriveAI_WEBAPP_SECRET` (défaut, pas-suspect, hub-summary, gardes-app, annuler-action) : exposé côté NAVIGATEUR par conception
 *    (app/src/config.ts — « la sécurité vient du login Google, pas du secret »).
 *  - `DriveAI_SYNC_SECRET` (pousser-reset, assurer-trigger, audit-tri) : DÉDIÉ, JAMAIS exposé
 *    à un navigateur — connu seulement de GitHub Actions (secret CI) et du script.
 *    ⚠️ POUVOIR RÉEL s'il fuit, énoncé sans euphémisme (corrigé en revue C28-43 — la version
 *    précédente prétendait « jamais une lecture de document », ce qui était FAUX) : faire avancer le rangement, donc DÉPLACER et RENOMMER
 *    des documents classés ; écrire l'état (Index/Journal/Reset) ; déclencher un OCR et l'envoi de
 *    TEXTE DE DOCUMENT à l'API Anthropic aux frais de Marc (borné par le frein §2.6 et par
 *    `PILOTE_BUDGET_JOUR_MS`) ; réinstaller les déclencheurs ; monopoliser le verrou du moteur ; lancer
 *    l'audit du tri (sujet + corps de 20 fils envoyés au modèle, au plus une fois par heure).
 *    Restent IMPOSSIBLES : toute suppression, toute sortie de `04 · Immigration`, et toute
 *    EXFILTRATION (les réponses ne portent que des compteurs et, pour l'audit du tri, des métadonnées de
 *    classement : libellés, verdicts, portes — jamais un contenu de document ni de mail).
 *
 * Garde-fous communs : anti-rafale par action, plafonds bornés, sortie whitelistée par un
 * parseur strict (fonctions PURES testées).
 *
 * `doGet` : AUCUNE action GET — une page neutre, toujours. L'app et la CI ne parlent au moteur qu'en
 * POST. (Le callback de consentement OAuth du projet hubperso, ADR-0041, qui était l'unique action
 * GET, est parti avec Tasks/Calendar : ADR-0074, 05/11/2026.)
 */

function doGet() {
  return ContentService.createTextOutput('DriveAI');
}

/* ---------- Mémo de requête : une demande rejouée ne s'exécute pas deux fois (C28-133) ---------- */

/**
 * Durée de vie du mémo d'une requête d'app. Assez long pour couvrir les rejeux du navigateur
 * (3 essais, quelques secondes), assez court pour ne rien garder : ce n'est pas un cache de
 * réponses, c'est un filet anti-double-exécution.
 */
var WEBAPP_MEMO_TTL_S = 600;

/**
 * Clé de mémo d'une requête d'app. PURE — rend '' quand il n'y a rien à mémoriser.
 *
 * POURQUOI (revue flotte C28-133, DEUX agents en convergence). L'app rejoue un POST `/exec` quand
 * Google refuse de servir la réponse. Or un POST `/exec` est une chaîne à DEUX segments :
 * `script.google.com/…/exec` EXÉCUTE le script puis répond 302 vers `…googleusercontent.com/…/echo`,
 * qui ne fait plus que SERVIR la sortie. `fetch` suit la redirection, donc le statut que le
 * navigateur voit est celui du SECOND segment : un 404 peut aussi bien vouloir dire « je n'ai pas
 * pu ouvrir le déploiement » (rien n'a tourné) que « je n'arrive pas à te livrer la sortie »
 * (TOUT a tourné, et Anthropic a été payé). **Le client ne peut pas distinguer les deux.**
 *
 * Sans ce mémo, un rejeu de l'ancien `chat-assistant` (retiré par l'ADR-0074) refacturait un tour
 * de Sonnet et appendait une SECONDE fois les mêmes propositions dans l'onglet Réorg. Le mémo
 * reste pour les actions qui écrivent (`pas-suspect`) : un rejeu ne doit rien ré-exécuter.
 *
 * Le mémo déplace la garantie là où elle est OBSERVABLE — dans le moteur, qui SAIT s'il a déjà
 * tourné — au lieu de la déduire d'un code HTTP ambigu. C'est §9 : « un verdict se prend sur une
 * LECTURE, jamais sur l'échec d'une MUTATION ».
 *
 * L'identifiant est contraint (charset + longueur) : il entre dans une clé de cache, il ne peut pas
 * être une chaîne arbitraire venue du réseau.
 * @param {string} action
 * @param {*} requestId
 * @return {string} clé, ou '' si la requête n'est pas mémorisable
 */
function cleMemoRequete_(action, requestId) {
  if (!action || typeof requestId !== 'string') return '';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) return '';
  return 'rep|' + action + '|' + requestId;
}

/** `requestId` du corps POST, sans jamais laisser un corps illisible casser la requête. PURE-ish. */
function requestIdDeRequete_(e) {
  try {
    var c = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : null;
    return c && typeof c.requestId === 'string' ? c.requestId : '';
  } catch (err) { return ''; }
}

/** Lecture du mémo. Un cache indisponible n'est JAMAIS une panne : on ré-exécute, comme avant. */
function memoLire_(cle) {
  if (!cle) return null;
  try { return CacheService.getScriptCache().get(cle); } catch (err) { return null; }
}

/** Écriture du mémo, enveloppée pour la même raison (et la valeur peut dépasser la taille admise). */
function memoEcrire_(cle, valeur) {
  if (!cle) return;
  try { CacheService.getScriptCache().put(cle, valeur, WEBAPP_MEMO_TTL_S); } catch (err) { }
}

/** Vrai si le secret DÉDIÉ (distinct de celui de l'app) est valide pour cette requête. */
function verifierSecretSync_(e) {
  var attendu = PropertiesService.getScriptProperties().getProperty('DriveAI_SYNC_SECRET');
  var recu = e && e.parameter ? e.parameter.secret : '';
  return !!(attendu && recu && recu === attendu);
}

/**
 * Vrai pour les lectures miroir ADR-0007 (métadonnées uniquement, zéro texte brut, sanctuaires
 * masqués) : accepte `DriveAI_SYNC_SECRET` ou à défaut `DriveAI_WEBAPP_SECRET`.
 */
function verifierSecretMiroir_(e) {
  if (verifierSecretSync_(e)) return true;
  var attenduApp = PropertiesService.getScriptProperties().getProperty('DriveAI_WEBAPP_SECRET');
  var recu = e && e.parameter ? e.parameter.secret : '';
  return !!(attenduApp && recu && recu === attenduApp);
}

function doPost(e) {
  var reponse = { ok: false };
  try {
    var action = e && e.parameter ? e.parameter.action : '';
    // Ventilation du coût LLM (C28-58) : les appels déclenchés par l'app ne passent par
    // AUCUNE étape de tick — sans ce marquage ils tomberaient tous dans « (hors étape) ». On les
    // attribue à leur action (`pas-suspect`, `gardes-app`…), ce qui est
    // exactement la granularité utile : Marc voit ce que SES demandes coûtent, séparément du
    // travail automatique. Aucune restauration nécessaire : une exécution de web app sert UNE
    // requête, puis meurt.
    // Enveloppé : la COMPTABILITÉ ne doit jamais pouvoir faire échouer une requête de Marc
    // (et `Suivi.gs` peut ne pas être chargé dans un contexte de test ciblé).
    try { poserOperationCourante_(action ? 'app:' + action : 'app:(sans action)'); } catch (eOp) { }
    if (action === 'pousser-reset') {
      reponse = verifierSecretSync_(e)
        ? (antiRafalePilote_('DriveAI_DERNIER_PILOTE', CONFIG.TICK_MINUTES * 60 * 1000)
          ? pousserResetPilote_()
          : { ok: true, termine: false, rondes: 0, progres: false, message: 'passe trop rapprochée — ignorée' })
        : { ok: false, erreur: 'refusé' };
    } else if (action === 'assurer-trigger') {
      reponse = verifierSecretSync_(e)
        ? (antiRafalePilote_('DriveAI_DERNIER_ASSURE_TRIGGER', 10 * 60 * 1000)
          ? actionAssurerTrigger_()
          : { ok: true, version: versionPilote_(), message: 'déclencheur déjà assuré il y a moins de 10 min' })
        : { ok: false, erreur: 'refusé' };
    } else if (action === 'audit-tri') {
      reponse = verifierSecretSync_(e)
        ? (antiRafalePilote_('DriveAI_DERNIER_AUDIT_TRI', 60 * 60 * 1000)
          ? actionAuditTri_()
          : { ok: true, version: versionPilote_(), lance: false, message: 'audit déjà lancé il y a moins de 60 min' })
        : { ok: false, erreur: 'refusé' };
    } else if (action === 'mirror-snapshot') {
      reponse = verifierSecretMiroir_(e)
        ? { ok: true, mirror: construireSnapshotMiroir_() }
        : { ok: false, erreur: 'refusé' };
    } else {
      var attendu = PropertiesService.getScriptProperties().getProperty('DriveAI_WEBAPP_SECRET');
      var recu = e && e.parameter ? e.parameter.secret : '';
      if (!attendu || !recu || recu !== attendu) {
        reponse.erreur = 'refusé';
      } else {
        // Mémo AVANT toute action : un rejeu de la MÊME requête logique rend la réponse déjà
        // calculée, sans rappeler le modèle, sans ré-écrire une ligne, et sans toucher
        // l'anti-rafale (on sort ici, avant l'action). Seules les réponses RÉUSSIES
        // sont mémorisées : un `ok:false` (budget, anti-rafale) n'a rien exécuté de coûteux, et
        // le figer rendrait à Marc une erreur périmée à chaque essai.
        var cleMemo = cleMemoRequete_(action, requestIdDeRequete_(e));
        var memo = memoLire_(cleMemo);
        if (memo) {
          try {
            var dejaFait = JSON.parse(memo);
            dejaFait.memo = true; // dit à l'app qu'elle relit, au lieu de le lui faire deviner
            return ContentService.createTextOutput(JSON.stringify(dejaFait))
              .setMimeType(ContentService.MimeType.JSON);
          } catch (eMemo) { /* mémo illisible : on ré-exécute, jamais on n'échoue */ }
        }
        if (action === 'pas-suspect') {
          reponse = actionPasSuspect_(e);
        } else if (action === 'gardes-app') {
          reponse = actionGardesApp_();
        } else if (action === 'annuler-action') {
          reponse = actionAnnulerAction_(e);
        } else if (action === 'copilote-executer') {
          reponse = actionCopiloteExecuter_(e);
        } else if (action === 'copilote-pack') {
          reponse = actionCopilotePack_(e);
        } else if (action === 'copilote-checklist') {
          reponse = actionCopiloteChecklist_(e);
        } else if (action === 'copilote-question') {
          reponse = actionCopiloteQuestion_(e);
        } else if (action === 'copilote-regle') {
          reponse = actionCopiloteRegle_(e);
        } else {
          reponse = actionTickPonctuel_();
        }
        if (reponse && reponse.ok === true) memoEcrire_(cleMemo, JSON.stringify(reponse));
      }
    }
  } catch (err) {
    reponse.erreur = String(err);
  }
  return ContentService.createTextOutput(JSON.stringify(reponse))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Pilote CI (ADR-0032) : ré-installation du déclencheur, sans Marc ---------- */

/**
 * Ré-installe le déclencheur temporel — EXACTEMENT ce que Marc faisait à la main dans l'éditeur
 * après chaque merge moteur (`Main.gs` → `installerTrigger`). Appelée par `deploy.yml` APRÈS
 * `clasp push` + `clasp deploy`, elle ferme le piège de déploiement (3) : un `clasp push` vert ne
 * garantit pas que le déclencheur exécute le NOUVEAU code — supprimer/recréer le déclencheur le
 * force (prod figée ~4 j vécue, CI verte, zéro erreur).
 *
 * Le champ `version` de la réponse est le SIGNAL INDÉPENDANT attendu par la CI : s'il manque, c'est
 * que la web app `/exec` sert encore une version qui ne connaît pas cette action (piège (4) : l'appel
 * tombe alors dans le `else` du `doPost` et « réussit » en silence) — le workflow le détecte au lieu
 * de conclure à tort que le déclencheur a été réinstallé.
 */
function actionAssurerTrigger_() {
  installerTrigger();
  return {
    ok: true,
    version: versionPilote_(),
    message: 'déclencheur réinstallé (' + CONFIG.TICK_MINUTES + ' min) — plus aucun geste manuel requis'
  };
}

/**
 * Audit du tri sujet + corps (ADR-0075 §3) lancé par la CI (`pousser-reset.yml`, entrée `action=audit-tri`) :
 * remplace le geste de Marc dans l'éditeur (05/11/2026 : « fais tout toi »). Lecture pure côté moteur (aucune
 * écriture Gmail ni Index), bornée par `BUDGET_MS` (< 6 min de web app). La réponse ne porte que des compteurs
 * et des métadonnées (`auditerTriSujetCorpsDetail_`) : le détail reste dans l'onglet « Audit tri ».
 * `lance:false` = panne LLM, l'audit n'a pas tourné (le workflow sort en rouge, pas en silence).
 */
function actionAuditTri_() {
  // Même verrou que le tick et le pilote (`acquerirVerrouReset_`, LockService) : sans lui, l'audit tournerait EN
  // PARALLÈLE d'un tick — deux séries d'appels au modèle, un 429 de l'audit compté dans la série du tick (panne posée),
  // et deux `flushUsage_` concurrents dont l'un perdrait son coût. Verrou pris → tick en cours : on ne lance pas.
  var verrou = acquerirVerrouReset_('actionAuditTri_');
  if (!verrou) {
    rendreFenetrePilote_('DriveAI_DERNIER_AUDIT_TRI');
    return { ok: true, version: versionPilote_(), lance: false, message: 'tick en cours — audit non lancé, réessayer dans une minute' };
  }
  var r;
  try {
    r = auditerTriSujetCorpsDetail_();
  } catch (e) {
    rendreFenetrePilote_('DriveAI_DERNIER_AUDIT_TRI'); // rien n'a tourné jusqu'au bout : l'heure n'est pas due
    throw e;
  } finally {
    verrou.releaseLock();
  }
  if (r.refuse) rendreFenetrePilote_('DriveAI_DERNIER_AUDIT_TRI');
  return { ok: true, version: versionPilote_(), lance: !r.refuse, audit: r };
}

/** Rend la fenêtre anti-rafale consommée par `antiRafalePilote_` quand l'action n'a finalement PAS tourné. */
function rendreFenetrePilote_(cle) {
  PropertiesService.getScriptProperties().deleteProperty(cle);
}

/**
 * Empreinte de la version SERVIE par `/exec` — signal indépendant pour la CI (piège de déploiement (4)).
 * Se termine par le SHA court du commit déployé (`Version.gs`, rempli par la CI) : les deux premiers
 * morceaux ne bougent presque jamais et prouvent seulement que `/exec` CONNAÎT l'action ; le SHA
 * prouve qu'elle sert le code du jour. `typeof` : `Version.gs` peut être absent d'un contexte de test.
 */
function versionPilote_() {
  var commit = (typeof COMMIT_DEPLOYE === 'string' && COMMIT_DEPLOYE) ? COMMIT_DEPLOYE : 'inconnu';
  return String(CONFIG.TICK_MINUTES) + 'min|' + CONFIG.RESET_TABLE_VERSION + '|' + commit;
}

/**
 * Anti-rafale dédié aux actions du pilote (l'en-tête de ce fichier le promet pour TOUTE action —
 * cette promesse doit être CODÉE, pas seulement écrite). Deux abus concrets qu'il ferme, pour qui
 * détiendrait le secret CI : `assurer-trigger` en boucle fait `delete`+`create` du déclencheur, donc
 * en le rappelant plus vite que `TICK_MINUTES` le tick ne se déclencherait JAMAIS (gel silencieux) ;
 * `pousser-reset` en rafale monopoliserait le verrou et affamerait le flux vivant.
 * @return {boolean} vrai si l'appel peut procéder (et la fenêtre est alors consommée).
 */
function antiRafalePilote_(cle, intervalleMs) {
  var props = PropertiesService.getScriptProperties();
  var dernier = Number(props.getProperty(cle)) || 0;
  if (Date.now() - dernier < intervalleMs) return false;
  props.setProperty(cle, String(Date.now()));
  return true;
}

/* ---------- Action par défaut : passage immédiat (#20) ---------- */

function actionTickPonctuel_() {
  var reponse = { ok: false };
  var props = PropertiesService.getScriptProperties();
  var dernier = Number(props.getProperty('DriveAI_DERNIER_PONCTUEL')) || 0;
  if (Date.now() - dernier < 60 * 1000) {
    reponse.ok = true;
    reponse.message = 'déjà demandé il y a moins d’une minute';
  } else {
    props.setProperty('DriveAI_DERNIER_PONCTUEL', String(Date.now()));
    ScriptApp.newTrigger('tickPonctuel').timeBased().after(1000).create();
    journalInfo_('WebApp', 'Passage immédiat demandé depuis l’app.');
    reponse.ok = true;
    reponse.message = 'passage lancé';
  }
  return reponse;
}

/** Cible du déclencheur ponctuel : nettoie ses déclencheurs puis lance le tick normal. */
function tickPonctuel() {
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'tickPonctuel') ScriptApp.deleteTrigger(t);
    });
  } catch (e) { /* best-effort — le tick prime */ }
  tickDriveAI();
}

/* (Actions « analyse-ciblee », « demande-tri », « demande-intentions » : RETIRÉES par
   l'ADR-0031 — leurs boutons n'existent plus depuis la refonte C28-41 PR1. Les scans
   AUTOMATIQUES du tick sont inchangés.) */

/**
 * « PAS SUSPECT » 1-clic (C28-19, ADR-0020) : apprend l'expéditeur DE CONFIANCE (onglet
 * `Confiance`, dédupliqué) et dépose la demande de re-tri (Property `DriveAI_PAS_SUSPECT`,
 * liste additive) consommée par le tick SOUS SON VERROU — JAMAIS de suppression de lignes
 * d'Index ici : doPost court en concurrence du run (déviation documentée vs plan C28-19).
 * Le libellé ⚠ Gmail du fil n'est jamais retiré (§2.3) : le moteur l'ignore désormais.
 * PAS d'anti-rafale (C28-24, décision Marc) : Marc retire souvent PLUSIEURS suspects d'affilée —
 * l'action est bon marché (1 lecture de fil + 2 écritures idempotentes/dédupliquées), la
 * validation stricte du threadId et la liste additive bornent déjà tout abus.
 */
function actionPasSuspect_(e) {
  var props = PropertiesService.getScriptProperties();

  var threadId = '';
  try {
    var corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    threadId = validerThreadId_(corps.threadId);
  } catch (err) {
    threadId = '';
  }
  if (!threadId) return { ok: false, erreur: 'threadId invalide' };

  // Lecture du fil (adresse de l'expéditeur) — même règle de référence que le tri : le dernier
  // message qui ne vient PAS de Marc (sinon un fil où il a répondu apprendrait SA propre adresse).
  var adresse = '';
  try {
    var fil = GmailApp.getThreadById(threadId);
    if (!fil) return { ok: false, erreur: 'fil introuvable' };
    var messages = fil.getMessages();
    var proprio = (CONFIG.PROPRIETAIRE_EMAIL || '').toLowerCase();
    for (var i = messages.length - 1; i >= 0; i--) {
      var a = adresseExpediteur_(messages[i].getFrom());
      if (a && a !== proprio) { adresse = a; break; }
    }
  } catch (err) {
    if (signalerPanneGmail_(err)) return { ok: false, erreur: 'QUOTA_GMAIL' };
    return { ok: false, erreur: 'fil illisible : ' + err };
  }
  if (!adresse) return { ok: false, erreur: 'expéditeur introuvable sur ce fil' };

  apprendreConfiance_(adresse);

  // Demande de re-tri : une Property PAR fil — écriture ATOMIQUE (revue flotte C28-24). Sans
  // anti-rafale, deux doPost concurrents s'écrasaient sur la LISTE partagée (lecture → push →
  // écriture : dernier écrivain gagnant, clic perdu en SILENCE — l'app masque la ligne de façon
  // optimiste). Le LockService est indisponible ici : le tick le tient jusqu'à ~6 min. Le
  // threadId ne peut pas contenir `|` (validerThreadId_) — l'espace de clés est sûr.
  props.setProperty('DriveAI_PAS_SUSPECT|' + threadId, '1');

  journalInfo_('WebApp', 'Pas-suspect : « ' + adresse + ' » ajouté à Confiance (fil re-trié au prochain passage).');
  actionTickPonctuel_(); // passage immédiat — le fil est re-jugé « sain » dans la ~minute
  return { ok: true, message: 'Expéditeur de confiance : ' + adresse + ' — le fil est re-trié dans la minute.' };
}

/**
 * Annule une action réversible consignée dans l'onglet `Actions` (ADR-0081, vague 3a).
 * Protégé par `DriveAI_WEBAPP_SECRET`, idempotent via le mémo `cleMemoRequete_` et le statut
 * `annulé`, et sérialisé par `LockService` pour éviter toute course avec un tick Drive.
 */
function actionAnnulerAction_(e) {
  var actionId = '';
  try {
    var corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    actionId = validerActionId_(corps.actionId);
  } catch (err) {
    actionId = '';
  }
  if (!actionId) return { ok: false, erreur: 'actionId invalide' };

  var verrou = LockService.getScriptLock();
  if (!verrou.tryLock(5000)) {
    return { ok: false, erreur: 'moteur occupé — réessayer dans une minute' };
  }
  try {
    return annulerAction_(actionId);
  } finally {
    verrou.releaseLock();
  }
}

/** Exécute une décision Copilote (`action=copilote-executer`), sérialisée par verrou script. */
function actionCopiloteExecuter_(e) {
  var corps;
  try { corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {}; }
  catch (err) { return { ok: false, erreur: 'corps JSON invalide' }; }
  var id = corps && typeof corps.id === 'string' ? corps.id.trim() : '';
  var decision = corps && typeof corps.decision === 'string' ? corps.decision.trim() : '';
  if (!id || !/^[A-Za-z0-9_-]{3,64}$/.test(id)) return { ok: false, erreur: 'id invalide' };
  if (!{ 'executer': 1, 'restaurer': 1, 'ignorer': 1, 'reclame': 1, 'passer-auto': 1, 'desactiver-auto': 1 }[decision]) {
    return { ok: false, erreur: 'decision invalide' };
  }
  var verrou = LockService.getScriptLock();
  if (!verrou.tryLock(5000)) return { ok: false, erreur: 'moteur occupé — réessayer dans une minute' };
  try { return executerDecisionCopilote_({ id: id, decision: decision }); }
  finally { verrou.releaseLock(); }
}

/** Crée un Pack Drive par raccourcis (`action=copilote-pack`), sérialisé par verrou script. */
function actionCopilotePack_(e) {
  var corps;
  try { corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {}; }
  catch (err) { return { ok: false, erreur: 'corps JSON invalide' }; }
  var pack = corps && typeof corps.pack === 'string' ? corps.pack.trim() : '';
  var titre = corps && typeof corps.titre === 'string' ? corps.titre.trim() : '';
  var fileIds = corps && Array.isArray(corps.fileIds) ? corps.fileIds.map(function (x) { return String(x || '').trim(); }).filter(Boolean) : [];
  if ((!pack && !fileIds.length) || pack.length > 80 || titre.length > 80 || fileIds.length > 25) return { ok: false, erreur: 'paramètres pack invalides' };
  if (fileIds.some(function (x) { return !/^[A-Za-z0-9_-]{3,80}$/.test(x); })) return { ok: false, erreur: 'fileId invalide' };
  var verrou = LockService.getScriptLock();
  if (!verrou.tryLock(5000)) return { ok: false, erreur: 'moteur occupé — réessayer dans une minute' };
  try { return typeof creerPackCopilote_ === 'function' ? creerPackCopilote_({ pack: pack, fileIds: fileIds.length ? fileIds : null, titre: titre }) : { ok: false, erreur: 'module packs absent' }; }
  finally { verrou.releaseLock(); }
}

/** Met à jour une checklist ou un plan changement de vie (`action=copilote-checklist`), sous verrou script. */
function actionCopiloteChecklist_(e) {
  var corps;
  try { corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {}; }
  catch (err) { return { ok: false, erreur: 'corps JSON invalide' }; }
  var checklistId = corps && typeof corps.checklistId === 'string' ? corps.checklistId.trim() : '';
  var demarche = corps && typeof corps.demarche === 'string' ? corps.demarche.trim() : '';
  var item = corps && typeof corps.item === 'string' ? corps.item.trim() : '';
  if ((!checklistId && !demarche) || (checklistId && !/^[A-Za-z0-9_-]{3,64}$/.test(checklistId)) || demarche.length > 60 || item.length > 80 ||
    (corps.coche !== undefined && typeof corps.coche !== 'boolean')) return { ok: false, erreur: 'paramètres checklist invalides' };
  var verrou = LockService.getScriptLock();
  if (!verrou.tryLock(5000)) return { ok: false, erreur: 'moteur occupé — réessayer dans une minute' };
  try { return typeof executerChecklistCopilote_ === 'function' ? executerChecklistCopilote_({ checklistId: checklistId, demarche: demarche, item: item, coche: corps.coche }) : { ok: false, erreur: 'module checklists absent' }; }
  finally { verrou.releaseLock(); }
}

/** Répond à une question en langage naturel sur métadonnées structurées (`action=copilote-question`). */
function actionCopiloteQuestion_(e) {
  var corps;
  try { corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {}; }
  catch (err) { return { ok: false, erreur: 'corps JSON invalide' }; }
  var q = corps && typeof corps.question === 'string' ? corps.question.trim() : '';
  var maxCars = (typeof QUESTIONS_MAX_CARS === 'number' && QUESTIONS_MAX_CARS > 0) ? QUESTIONS_MAX_CARS : 600;
  if (!q) return { ok: false, erreur: 'question requise' };
  if (q.length > maxCars) return { ok: false, erreur: 'question trop longue (max ' + maxCars + ' car.)' };
  try { if (typeof poserOperationCourante_ === 'function') poserOperationCourante_('app:copilote-question'); } catch (eOp) {}
  return typeof repondreQuestionCopilote_ === 'function'
    ? repondreQuestionCopilote_({ question: q, historique: corps.historique })
    : { ok: false, erreur: 'module questions absent' };
}

/** Crée, bascule auto ou désactive une règle en 1 phrase (`action=copilote-regle`), sous verrou script. */
function actionCopiloteRegle_(e) {
  var corps;
  try { corps = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {}; }
  catch (err) { return { ok: false, erreur: 'corps JSON invalide' }; }
  var mode = corps && typeof corps.mode === 'string' ? corps.mode.trim() : '';
  var regleId = corps && typeof corps.regleId === 'string' ? corps.regleId.trim() : '';
  var phrase = corps && typeof corps.phrase === 'string' ? corps.phrase.trim() : '';
  if (!{ 'creer': 1, 'basculer-auto': 1, 'supprimer-auto': 1 }[mode]) return { ok: false, erreur: 'mode invalide' };
  if (mode === 'creer' && (phrase.length < 5 || phrase.length > 240)) return { ok: false, erreur: 'phrase invalide' };
  if (mode !== 'creer' && !/^[A-Za-z0-9_-]{3,64}$/.test(regleId)) return { ok: false, erreur: 'regleId invalide' };
  try { if (typeof poserOperationCourante_ === 'function') poserOperationCourante_('app:copilote-regle'); } catch (eOp) {}
  var verrou = LockService.getScriptLock();
  if (!verrou.tryLock(5000)) return { ok: false, erreur: 'moteur occupé — réessayer dans une minute' };
  try { return typeof executerRegleCopilote_ === 'function' ? executerRegleCopilote_({ mode: mode, regleId: regleId, phrase: phrase }) : { ok: false, erreur: 'module regles absent' }; }
  finally { verrou.releaseLock(); }
}

/** Repères des garde-fous que l'APPLICATION WEB doit connaître (miroir TS, ADR-0008). */
function actionGardesApp_() {
  var etat = etatProfilPrive_();
  if (!etat || etat.etat !== 'ok') return { ok: false, erreur: 'profil-prive-' + (etat ? etat.etat : 'absent') };
  var valide = function (id) { return typeof id === 'string' && id.length > 0 && id.indexOf('FICTIF_') !== 0; };
  var racines = (CONFIG.DOMAINES_PROTEGES || []).map(function (d) { return CONFIG.DOMAINES[d]; }).filter(valide);
  var cat = CONFIG.CATEGORIES['03 · Logement & véhicule'] || {};
  var structurels = [cat['Logement'], cat['Véhicule']].filter(valide);
  if (racines.length !== (CONFIG.DOMAINES_PROTEGES || []).length || racines.length === 0 || structurels.length !== 2) {
    return { ok: false, erreur: 'reperes-incomplets' };
  }
  return { ok: true, racinesProtegees: racines, idsStructurels: structurels };
}

/** Lit les lignes de données d'un onglet, bornées à `maxLignes` (jamais l'onglet entier). */
function lireOngletBorne_(nom, maxLignes) {
  var f = feuille_(nom);
  var dern = f.getLastRow();
  if (dern < 2) return [];
  var n = Math.min(dern - 1, maxLignes);
  return f.getRange(2, 1, n, f.getLastColumn()).getValues();
}

/**
 * Lit la QUEUE d'un onglet qui ne grandit que par ajout : l'en-tête + les `maxLignes` dernières
 * lignes de données (jamais l'onglet entier).
 * @return {{lignes: Array[], complet: boolean}}
 */
function lireQueueOngletBornee_(nom, maxLignes) {
  var f = feuille_(nom);
  var dern = f.getLastRow();
  if (dern < 2) return { lignes: [], complet: true };
  var col = f.getLastColumn();
  var n = Math.min(dern - 1, maxLignes);
  var entete = f.getRange(1, 1, 1, col).getValues();
  var queue = f.getRange(dern - n + 1, 1, n, col).getValues();
  return { lignes: entete.concat(queue), complet: n === dern - 1 };
}

/**
 * Valide un threadId Gmail (donnée UTILISATEUR via HTTP) : hexadécimal court, jamais un
 * séparateur de clé d'Index (`|`) — il entre dans le préfixe `tri|<id>|` purgé par le tick.
 * PURE (testée). @return {string} threadId propre, ou ''
 */
function validerThreadId_(brut) {
  var t = String(brut || '').trim();
  return /^[a-zA-Z0-9]{8,32}$/.test(t) ? t : '';
}
