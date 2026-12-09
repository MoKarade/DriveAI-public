/**
 * QuestionsRegles.gs — Assistant IA (#18 / #101) et Règles en 1 phrase + mode auto annulable (#19).
 * `04 · Immigration` et `Anna` : lecture seule sur métadonnées (#18), exclus de toute mutation (#19).
 */
var QUESTIONS_MAX_CARS = 600, REGLES_PHRASE_MAX_CARS = 240, QUESTIONS_MAX_SOURCES = 12;
var QUESTIONS_HISTO_MAX = 6, QUESTIONS_HISTO_TOUR_MAX_CARS = 300, QUESTIONS_REPONSE_MAX_CARS = 2000, QUESTIONS_MINIAPP_MAX_CARS = 12000;
var QR_TONS_AUTORISES_ = { accent: 1, ok: 1, attn: 1, crit: 1, neutre: 1 };
var QR_VARIANTES_AUTORISEES_ = { barre: 1, 'barre-h': 1, ligne: 1, anneau: 1 };
var QR_ACTIONS_AUTORISEES_ = { 'creer-regle': 1, 'creer-pack': 1, 'lancer-passage': 1, 'executer-carte': 1, 'ouvrir-vue': 1 };
var QR_DECISIONS_CARTE_AUTORISEES_ = { executer: 1, ignorer: 1, restaurer: 1, reclame: 1, 'passer-auto': 1, 'desactiver-auto': 1 };
var QR_STOP_ = { le: 1, la: 1, les: 1, un: 1, une: 1, des: 1, de: 1, du: 1, au: 1, aux: 1, et: 1, ou: 1, est: 1, sont: 1, quel: 1, quelle: 1, quels: 1, quelles: 1, quand: 1, combien: 1, comment: 1, pourquoi: 1, mon: 1, ma: 1, mes: 1, ton: 1, pour: 1, avec: 1, dans: 1, sur: 1, par: 1, qui: 1, que: 1, quoi: 1, dont: 1, ce: 1, cette: 1, ces: 1, ai: 1, as: 1, ont: 1, il: 1, elle: 1, je: 1, tu: 1, nous: 1, vous: 1, ils: 1, elles: 1, tout: 1, tous: 1, toutes: 1, si: 1, alors: 1, mails: 1, mail: 1, courriel: 1, courriels: 1, document: 1, documents: 1, fichier: 1, fichiers: 1, dossier: 1, dossiers: 1, chez: 1, vers: 1, comme: 1, etre: 1 };
function normaliserQR_(s) {
  if (typeof normaliserCle_ === 'function') return normaliserCle_(s);
  var t = String(s == null ? '' : s).toLowerCase();
  return (t.normalize ? t.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : t).replace(/[’ʼ´']/g, ' ').replace(/\s+/g, ' ').trim();
}
function nettoyerBalisesQR_(s) { return String(s == null ? '' : s).replace(/<<<\s*(CORPS|FIN)\s*>>>/gi, ' ').replace(/<<<|>>>/g, ' ').replace(/[\r\n]+/g, ' ').trim(); }
function nettoyerTexteReponseQR_(s) { return String(s == null ? '' : s).replace(/<<<\s*(CORPS|FIN)\s*>>>/gi, ' ').replace(/<<<|>>>/g, ' ').replace(/\r\n?/g, '\n').trim(); }
function tokeniserQR_(s, minL) { return normaliserQR_(s).split(/[^a-z0-9]+/).filter(function (w) { return w.length >= (minL || 3) && !QR_STOP_[w]; }); }
function lienDriveQR_(fid) { return fid ? ('https://drive.google.com/file/d/' + encodeURIComponent(String(fid).trim()) + '/view') : ''; }
function budgetQuestionDepasse_() {
  if (typeof budgetSignauxDepasse_ === 'function' && budgetSignauxDepasse_()) return true;
  if (typeof budgetMaxAtteint_ === 'function' && budgetMaxAtteint_()) return true;
  try { var s = typeof syntheseCoutMois_ === 'function' ? syntheseCoutMois_() : null, d = s && typeof s.dollars === 'number' ? s.dollars : NaN, cib = (typeof CONFIG !== 'undefined' && CONFIG.LLM_BUDGET_CIBLE != null) ? CONFIG.LLM_BUDGET_CIBLE : 10; return !isFinite(d) || !isFinite(cib) || d >= cib; } catch (e) { return true; }
}
/** PURE — Normalise au plus 6 tours valides `{ role: 'user'|'assistant', texte }` nettoyés (<= 300 car., zéro PII). */
function normaliserHistoriqueQR_(historique) {
  if (!Array.isArray(historique)) return [];
  var out = [];
  for (var i = 0; i < historique.length; i++) {
    var h = historique[i];
    if (!h || typeof h !== 'object') continue;
    var role = (h.role === 'user' || h.role === 'assistant') ? h.role : '';
    if (!role) continue;
    var txt = nettoyerBalisesQR_(typeof h.texte === 'string' ? h.texte : '').slice(0, QUESTIONS_HISTO_TOUR_MAX_CARS).trim();
    if (txt) out.push({ role: role, texte: txt });
  }
  return out.length > QUESTIONS_HISTO_MAX ? out.slice(out.length - QUESTIONS_HISTO_MAX) : out;
}
function normaliserSignalQR_(s) {
  return Array.isArray(s)
    ? { fileId: s[0], categorie: s[1], fournisseur: s[2], domaine: s[3], chemin: s[4], dateDoc: s[5], dateExpiration: s[6], montant: s[7], devise: s[8], finGarantie: s[9], delaiRetour: s[10], statutReclamation: s[11] }
    : (s || {});
}
function arrondir2QR_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function formaterMontantQR_(montant, devise) { return arrondir2QR_(montant).toFixed(2) + ' ' + (devise || 'CAD'); }
/** PURE — Calcule des agrégats réels à partir des métadonnées déjà chargées (zéro chiffre inventé). */
function calculerStatsQuestionPure_(donnees) {
  var d = donnees || {}, parDoc = {}, ordreDocs = [], parDomaine = {};
  var statuts = { classe: 0, aVerifier: 0, erreur: 0 };
  (d.index || []).forEach(function (r) {
    if (!Array.isArray(r) && (!r || typeof r !== 'object')) return;
    var cleBrute = String(Array.isArray(r) ? (r[0] || '') : (r.cle || '')).trim();
    if (!cleBrute || cleBrute === 'Clé' || /^(epingle|agenda|agenda-exp|tri|conso|brouillon|important)\|/.test(cleBrute)) return;
    var fid = typeof fileIdDeLigneIndex_ === 'function' ? fileIdDeLigneIndex_(r) : String(Array.isArray(r) ? (r[8] || '') : (r.fileId || '')).trim();
    if (!fid && /^(?:drive|shared)\|([^|]+)$/.test(cleBrute)) fid = RegExp.$1;
    if (!fid && /^migre\|[^|]+\|([^|]+)$/.test(cleBrute)) fid = RegExp.$1;
    var cleDoc = fid || (typeof cleDocumentIndex_ === 'function' ? cleDocumentIndex_(cleBrute) : cleBrute);
    if (!parDoc[cleDoc]) ordreDocs.push(cleDoc);
    parDoc[cleDoc] = r;
  });
  var totalDocs = 0;
  ordreDocs.forEach(function (k) {
    var r = parDoc[k], st = normaliserQR_(Array.isArray(r) ? r[5] : r.statut);
    var dom = String((Array.isArray(r) ? r[3] : r.domaine) || '').trim();
    var chem = String((Array.isArray(r) ? r[4] : r.chemin) || '').trim();
    var zoneSys = typeof estZoneSystemePacks_ === 'function'
      ? estZoneSystemePacks_(chem, dom)
      : [dom, chem].some(function (z) { return /^(?:_technique|_doublons|_medias|00\s*·|donnees\s*&\s*exports)/.test(normaliserQR_(z)); });
    if (st === 'classe' || st === 'deplace' || st === 'manuel') {
      if (!zoneSys) {
        statuts.classe++;
        totalDocs++;
        if (dom) parDomaine[dom] = (parDomaine[dom] || 0) + 1;
      }
    } else if (st === 'a verifier') {
      statuts.aVerifier++;
    } else if (st === 'erreur' || st === 'quarantaine') {
      statuts.erreur++;
    }
  });
  var domainesTries = Object.keys(parDomaine).map(function (dom) { return { domaine: dom, count: parDomaine[dom] }; })
    .sort(function (a, b) { return b.count !== a.count ? b.count - a.count : (a.domaine < b.domaine ? -1 : 1); });

  var factures = { nb: 0, total: 0, devise: '', parDevise: {} };
  var remboursements = { nb: 0, total: 0, parDevise: {} };
  var expirations = [];
  (d.signaux || []).forEach(function (raw) {
    var o = normaliserSignalQR_(raw);
    if (!o || !o.fileId || String(o.fileId).trim() === 'FileId') return;
    var mt = (o.montant !== '' && o.montant != null && isFinite(Number(o.montant))) ? Number(o.montant) : 0;
    var dev = String(o.devise || 'CAD').trim().toUpperCase() || 'CAD';
    if (mt > 0) {
      factures.nb++;
      factures.total = arrondir2QR_(factures.total + mt);
      factures.parDevise[dev] = arrondir2QR_((factures.parDevise[dev] || 0) + mt);
      if (String(o.statutReclamation || '').trim() === 'a-reclamer') {
        remboursements.nb++;
        remboursements.total = arrondir2QR_(remboursements.total + mt);
        remboursements.parDevise[dev] = arrondir2QR_((remboursements.parDevise[dev] || 0) + mt);
      }
    }
    var exp = String(o.dateExpiration || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(exp)) {
      expirations.push({ fileId: String(o.fileId).trim(), categorie: String(o.categorie || '').trim(), fournisseur: String(o.fournisseur || '').trim(), domaine: String(o.domaine || '').trim(), dateExpiration: exp });
    }
  });
  var devises = Object.keys(factures.parDevise).sort(function (a, b) { return factures.parDevise[b] - factures.parDevise[a]; });
  factures.devise = devises[0] || '';
  expirations.sort(function (a, b) { return a.dateExpiration < b.dateExpiration ? -1 : (a.dateExpiration > b.dateExpiration ? 1 : (a.fileId < b.fileId ? -1 : 1)); });

  var cartesActives = 0, reglesActives = 0;
  (d.copilote || []).forEach(function (c) {
    if (c && (c.statut === 'proposé' || c.statut === 'auto' || c.statut === 'actif')) {
      cartesActives++;
      if (c.type === 'regle-auto') reglesActives++;
    }
  });
  var nbEntites = 0;
  (d.entites || []).forEach(function (er) {
    var nomE = Array.isArray(er) ? String(er[1] || '').trim() : String((er && (er.entite || er.nom)) || '').trim();
    var stE = Array.isArray(er) ? normaliserQR_(er[3]) : normaliserQR_(er && er.statut);
    if (nomE && nomE !== 'Entité' && stE !== 'rejetee' && stE !== 'ignoree') nbEntites++;
  });

  var budgetMax = (typeof CONFIG !== 'undefined' && typeof CONFIG.LLM_BUDGET_MAX === 'number' && CONFIG.LLM_BUDGET_MAX > 0) ? CONFIG.LLM_BUDGET_MAX : 10;
  var cmDollars = (d.coutMois && typeof d.coutMois.dollars === 'number' && isFinite(d.coutMois.dollars)) ? arrondir2QR_(d.coutMois.dollars) : null;
  var cmAppels = (d.coutMois && typeof d.coutMois.appels === 'number' && isFinite(d.coutMois.appels)) ? d.coutMois.appels : null;
  var coutDollars = (cmDollars !== null && cmDollars > 0) ? cmDollars : null;
  var coutAppels = (cmAppels !== null && cmAppels > 0) ? cmAppels : null;
  var postes = [];
  if (Array.isArray(d.couts)) {
    d.couts.forEach(function (r) {
      if (!Array.isArray(r) || !r[0]) return;
      var poste = String(r[0]).trim();
      if (!poste || poste === 'Poste') return;
      if (/^TOTAL LLM\b/i.test(poste)) {
        if (coutAppels === null && isFinite(Number(r[1]))) coutAppels = Number(r[1]);
        if (coutDollars === null && isFinite(Number(r[2]))) coutDollars = arrondir2QR_(Number(r[2]));
      } else {
        postes.push({ poste: poste, appels: Number(r[1]) || 0, dollars: Number(r[2]) || 0, part: String(r[3] || '').trim() });
      }
    });
  } else if (d.couts && typeof d.couts === 'object' && typeof d.couts.dollars === 'number' && isFinite(d.couts.dollars)) {
    if (coutDollars === null) coutDollars = arrondir2QR_(d.couts.dollars);
    if (coutAppels === null && typeof d.couts.appels === 'number' && isFinite(d.couts.appels)) coutAppels = d.couts.appels;
  }
  if (coutDollars === null && Array.isArray(d.sante)) {
    for (var si = 0; si < d.sante.length; si++) {
      var txtS = Array.isArray(d.sante[si]) ? String(d.sante[si][0] || '') : String(d.sante[si] || '');
      var mS = /Coût LLM\s+\d{4}-\d{2}\s*:\s*([\d.,]+)\s*\$\s*\((\d+)\s+appels?\)/i.exec(txtS);
      if (mS) { coutDollars = arrondir2QR_(Number(mS[1].replace(',', '.'))); coutAppels = Number(mS[2]); break; }
    }
  }
  if (coutDollars === null && cmDollars !== null) coutDollars = cmDollars;
  if (coutAppels === null && cmAppels !== null) coutAppels = cmAppels;
  return {
    totalDocs: totalDocs, parDomaine: parDomaine, domainesTries: domainesTries, statuts: statuts,
    factures: factures, remboursements: remboursements, expirations: expirations.slice(0, 15),
    cartesActives: cartesActives, reglesActives: reglesActives, nbEntites: nbEntites,
    coutMois: { dollars: coutDollars, appels: coutAppels, budgetMax: budgetMax, postes: postes }
  };
}
/** PURE — Détecte les questions analytiques/visuelles nécessitant le grand modèle Gemini. */
function estQuestionComplexeQR_(q) {
  var qn = normaliserQR_(q);
  if (!qn) return false;
  return /\b(graphique|graphe|courbe|histogramme|camembert|anneau|donut|repartition|diagramme|visualisation|visuel|dashboard|tableau\s+de\s+bord|vue\s+d\s+ensemble|synthese\s+globale|tableau|matrice|mini[\s-]?app|calculateur|calculatrice|simulateur|interactif|interactive|widget|bilan|comparaison|comparer|compare|evolution|tendance|simulation|simuler|projection)\b/.test(qn);
}
function serieGraphiqueValideQR_(g) {
  if (!g || typeof g !== 'object' || !Array.isArray(g.series)) return null;
  var titre = nettoyerBalisesQR_(g.titre).slice(0, 160);
  if (!titre) return null;
  var varOk = Object.prototype.hasOwnProperty.call(QR_VARIANTES_AUTORISEES_, g.variante) ? g.variante : 'barre';
  var series = [];
  for (var i = 0; i < g.series.length && series.length < 24; i++) {
    var s = g.series[i];
    if (!s || typeof s !== 'object') continue;
    var lbl = nettoyerBalisesQR_(s.label).slice(0, 80);
    var val = Number(s.valeur);
    if (!lbl || !isFinite(val)) continue;
    var it = { label: lbl, valeur: val };
    if (s.ton && Object.prototype.hasOwnProperty.call(QR_TONS_AUTORISES_, s.ton)) it.ton = s.ton;
    series.push(it);
  }
  if (!series.length) return null;
  var out = { titre: titre, variante: varOk, series: series };
  if (typeof g.unite === 'string' && g.unite.trim()) out.unite = nettoyerBalisesQR_(g.unite).slice(0, 24);
  return out;
}
function tableauValideQR_(t) {
  if (!t || typeof t !== 'object' || !Array.isArray(t.colonnes) || !Array.isArray(t.lignes)) return null;
  var cols = t.colonnes.map(function (c) { return nettoyerBalisesQR_(c).slice(0, 60); }).filter(Boolean).slice(0, 10);
  if (!cols.length) return null;
  var lignes = [];
  for (var i = 0; i < t.lignes.length && lignes.length < 50; i++) {
    var row = t.lignes[i];
    if (!Array.isArray(row)) continue;
    var cells = [];
    for (var j = 0; j < cols.length; j++) cells.push(nettoyerBalisesQR_(row[j] == null ? '' : row[j]).slice(0, 200));
    lignes.push(cells);
  }
  return lignes.length ? { colonnes: cols, lignes: lignes } : null;
}
/** PURE — Vérifie que le HTML d'une mini-app est autonome, borné (<= 12000 car.) et sans fuite réseau/XSS. */
function assainirMiniAppHtmlQR_(html) {
  if (typeof html !== 'string') return '';
  var h = html.trim();
  if (!h || h.length > QUESTIONS_MINIAPP_MAX_CARS) return '';
  var sansXmlnsSvg = h.replace(/\bxmlns(?::xlink)?\s*=\s*(["'])http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)\1/gi, '');
  if (/<\s*base\b/i.test(h) || /<\s*iframe\b/i.test(h) || /<\s*form\b[^>]*\baction\s*=/i.test(h) ||
      /<\s*script\b[^>]*\bsrc\s*=/i.test(h) || /<\s*link\b[^>]*\bhref\s*=/i.test(h) ||
      /\b(fetch\s*\(|XMLHttpRequest|document\s*\.\s*cookie|navigator\s*\.\s*sendBeacon|window\s*\.\s*(?:parent|top)|javascript\s*:)/i.test(h) ||
      /https?:\/\//i.test(sansXmlnsSvg)) {
    return '';
  }
  return h;
}
/** PURE — Valide strictement la structure `VisuelAssistant` selon le contrat partagé. */
function validerVisuelAssistantPure_(visuel) {
  if (!visuel || typeof visuel !== 'object' || Array.isArray(visuel)) return null;
  var type = String(visuel.type || '').trim(), titre = nettoyerBalisesQR_(visuel.titre).slice(0, 160);
  var sousTitre = typeof visuel.sousTitre === 'string' ? nettoyerBalisesQR_(visuel.sousTitre).slice(0, 200) : '';
  if (!titre) return null;
  if (type === 'graphique') {
    var g = serieGraphiqueValideQR_(visuel);
    if (!g) return null;
    var outG = { type: 'graphique', titre: g.titre, variante: g.variante, series: g.series };
    if (sousTitre) outG.sousTitre = sousTitre;
    if (g.unite) outG.unite = g.unite;
    return outG;
  }
  if (type === 'tableau') {
    var tb = tableauValideQR_(visuel);
    if (!tb) return null;
    var outT = { type: 'tableau', titre: titre, colonnes: tb.colonnes, lignes: tb.lignes };
    if (sousTitre) outT.sousTitre = sousTitre;
    return outT;
  }
  if (type === 'dashboard') {
    var kpis = [];
    if (Array.isArray(visuel.kpis)) {
      for (var i = 0; i < visuel.kpis.length && kpis.length < 8; i++) {
        var k = visuel.kpis[i];
        if (!k || typeof k !== 'object') continue;
        var kl = nettoyerBalisesQR_(k.label).slice(0, 60), kv = nettoyerBalisesQR_(k.valeur).slice(0, 60);
        if (!kl || !kv) continue;
        var kObj = { label: kl, valeur: kv };
        if (typeof k.detail === 'string' && k.detail.trim()) kObj.detail = nettoyerBalisesQR_(k.detail).slice(0, 80);
        if (k.ton && Object.prototype.hasOwnProperty.call(QR_TONS_AUTORISE_, k.ton)) kObj.ton = k.ton;
        kpis.push(kObj);
      }
    }
    var gSub = visuel.graphique ? serieGraphiqueValideQR_(visuel.graphique) : null;
    var tSub = visuel.tableau ? tableauValideQR_(visuel.tableau) : null;
    if (!kpis.length && !gSub && !tSub) return null;
    var outD = { type: 'dashboard', titre: titre, kpis: kpis };
    if (sousTitre) outD.sousTitre = sousTitre;
    if (gSub) outD.graphique = gSub;
    if (tSub) outD.tableau = tSub;
    return outD;
  }
  if (type === 'mini-app') {
    var html = assainirMiniAppHtmlQR_(visuel.html);
    if (!html) return null;
    var outM = { type: 'mini-app', titre: titre, html: html };
    if (typeof visuel.description === 'string' && visuel.description.trim()) outM.description = nettoyerBalisesQR_(visuel.description).slice(0, 240);
    return outM;
  }
  return null;
}
/** PURE — Filtre les actions proposées : garde les 5 types autorisés et bloque 04/Anna/suppression/retrait de libellé. */
function filtrerActionsAssistantPure_(actions) {
  if (!Array.isArray(actions)) return [];
  var out = [];
  for (var i = 0; i < actions.length && out.length < 4; i++) {
    var a = actions[i];
    if (!a || typeof a !== 'object' || Array.isArray(a)) continue;
    var type = String(a.type || '').trim();
    if (!Object.prototype.hasOwnProperty.call(QR_ACTIONS_AUTORISEES_, type)) continue;
    var libelle = nettoyerBalisesQR_(a.libelle).slice(0, 100);
    if (!libelle) continue;
    var params = {}, textes = [libelle];
    if (a.params && typeof a.params === 'object' && !Array.isArray(a.params)) {
      Object.keys(a.params).forEach(function (k) {
        var v = a.params[k];
        if (typeof v === 'string') { var sv = nettoyerBalisesQR_(v).slice(0, 240); params[k] = sv; textes.push(sv); }
        else if (typeof v === 'boolean') params[k] = v;
        else if (Array.isArray(v)) {
          var arr = v.filter(function (x) { return typeof x === 'string'; }).map(function (x) { return nettoyerBalisesQR_(x).slice(0, 100); }).filter(Boolean).slice(0, 25);
          params[k] = arr;
          arr.forEach(function (x) { textes.push(x); });
        }
      });
    }
    if (type === 'executer-carte' && params.decision && !Object.prototype.hasOwnProperty.call(QR_DECISIONS_CARTE_AUTORISEES_, params.decision)) continue;
    var toutTxt = textes.join(' '), dom = String(params.domaine || ''), cib = String(params.cible || params.chemin || '');
    var nTxt = normaliserQR_(toutTxt);
    if (/\b(delete|remove)\b/.test(nTxt)) continue;
    if (/\b(04\s*·\s*immigration|immigration|ircc|csq|caq|anna)\b/.test(nTxt)) continue;
    if (toucheZoneOuActionInterditeRegle_(toutTxt, dom, cib)) continue;
    out.push({ type: type, libelle: libelle, params: params });
  }
  return out;
}
/** PURE — Construit un visuel déterministe sur vraies stats/sources quand la question en demande un. */
function construireVisuelRepliQR_(q, sources, stats) {
  var qn = normaliserQR_(q), st = stats || calculerStatsQuestionPure_({}), srcs = Array.isArray(sources) ? sources : [];
  if (!qn) return null;
  var veutDashboard = /\b(dashboard|tableau\s+de\s+bord|vue\s+d\s+ensemble|bilan|synthese|mini[\s-]?app|simulateur|calculateur|widget)\b/.test(qn);
  var veutGraphique = /\b(graphique|graphe|courbe|histogramme|camembert|anneau|donut|repartition|diagramme|visualisation|visuel|evolution|tendance)\b/.test(qn);
  var veutTableau = /\b(tableau|liste|comparaison|comparer|compare)\b/.test(qn);
  if (!veutDashboard && !veutGraphique && !veutTableau) return null;

  var graphDomaines = st.domainesTries.length ? {
    titre: 'Répartition par domaine', variante: 'barre-h', unite: 'docs',
    series: st.domainesTries.slice(0, 8).map(function (d) { return { label: d.domaine, valeur: d.count, ton: 'accent' }; })
  } : null;
  var tabSources = srcs.length ? {
    colonnes: ['Document', 'Domaine / Chemin', 'Date', 'Détail'],
    lignes: srcs.slice(0, 10).map(function (s) {
      var m = s.meta || {};
      return [s.nom || '', s.chemin || m.domaine || '—', s.date || m.dateExpiration || '—', [m.montant, m.statut].filter(Boolean).join(' · ') || '—'];
    })
  } : null;
  var tabExp = st.expirations.length ? {
    colonnes: ['Document / Catégorie', 'Fournisseur', 'Domaine', 'Expiration'],
    lignes: st.expirations.slice(0, 10).map(function (e) { return [e.categorie || e.fileId, e.fournisseur || '—', e.domaine || '—', e.dateExpiration]; })
  } : null;

  if (veutDashboard) {
    var kpis = [
      { label: 'Documents vivants', valeur: String(st.totalDocs), detail: st.statuts.aVerifier ? (st.statuts.aVerifier + ' à vérifier') : 'Index sain', ton: 'accent' },
      { label: 'Factures suivies', valeur: formaterMontantQR_(st.factures.total, st.factures.devise), detail: st.factures.nb + ' pièce(s)', ton: 'ok' },
      { label: 'À réclamer', valeur: formaterMontantQR_(st.remboursements.total, st.factures.devise), detail: st.remboursements.nb + ' remboursement(s)', ton: st.remboursements.nb > 0 ? 'attn' : 'neutre' },
      { label: 'Coût IA mois', valeur: (st.coutMois.dollars !== null ? st.coutMois.dollars.toFixed(2) : '0.00') + ' $', detail: 'Plafond ' + st.coutMois.budgetMax + ' $', ton: (st.coutMois.dollars || 0) >= st.coutMois.budgetMax ? 'crit' : 'ok' }
    ];
    var dash = { type: 'dashboard', titre: 'Tableau de bord DriveAI', kpis: kpis };
    if (graphDomaines) dash.graphique = graphDomaines;
    if (tabExp) dash.tableau = tabExp;
    else if (tabSources) dash.tableau = tabSources;
    return dash;
  }
  if (veutGraphique) {
    var varG = /\b(camembert|anneau|donut|repartition)\b/.test(qn) ? 'anneau' : (/\b(courbe|evolution|tendance)\b/.test(qn) ? 'ligne' : 'barre-h');
    if (/\b(budget|cout|depense|gemini|ia)\b/.test(qn) && (st.coutMois.postes.length || st.coutMois.dollars !== null)) {
      var serC = st.coutMois.postes.length
        ? st.coutMois.postes.slice(0, 8).map(function (p) { return { label: p.poste, valeur: arrondir2QR_(p.dollars), ton: 'accent' }; })
        : [{ label: 'Dépensé', valeur: st.coutMois.dollars, ton: st.coutMois.dollars >= st.coutMois.budgetMax ? 'crit' : 'accent' }, { label: 'Marge restante', valeur: Math.max(0, arrondir2QR_(st.coutMois.budgetMax - st.coutMois.dollars)), ton: 'ok' }];
      return { type: 'graphique', titre: 'Coût IA du mois', variante: varG, unite: '$', series: serC };
    }
    if (/\b(statut|verifier|erreur|sante)\b/.test(qn) && (st.statuts.classe + st.statuts.aVerifier + st.statuts.erreur) > 0) {
      return {
        type: 'graphique', titre: 'Statuts des documents', variante: varG, unite: 'docs',
        series: [
          { label: 'Classés', valeur: st.statuts.classe, ton: 'ok' },
          { label: 'À vérifier', valeur: st.statuts.aVerifier, ton: 'attn' },
          { label: 'Erreurs', valeur: st.statuts.erreur, ton: 'crit' }
        ]
      };
    }
    if (graphDomaines) return { type: 'graphique', titre: graphDomaines.titre, variante: varG, unite: 'docs', series: graphDomaines.series };
    return tabSources ? { type: 'tableau', titre: 'Éléments correspondants', colonnes: tabSources.colonnes, lignes: tabSources.lignes } : null;
  }
  if (/\b(expir|echeanc)/.test(qn) && tabExp) return { type: 'tableau', titre: 'Prochaines expirations', colonnes: tabExp.colonnes, lignes: tabExp.lignes };
  if (tabSources) return { type: 'tableau', titre: 'Documents correspondants', colonnes: tabSources.colonnes, lignes: tabSources.lignes };
  if (st.domainesTries.length) {
    return { type: 'tableau', titre: 'Documents par domaine', colonnes: ['Domaine', 'Documents'], lignes: st.domainesTries.slice(0, 10).map(function (d) { return [d.domaine, String(d.count)]; }) };
  }
  return null;
}
function extraireObjetJsonQR_(raw) {
  if (typeof raw !== 'string') return null;
  var txt = raw.trim();
  if (!txt) return null;
  var mFence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(txt);
  if (mFence) {
    try { var oF = JSON.parse(mFence[1]); if (oF && typeof oF === 'object' && !Array.isArray(oF)) return oF; } catch (eF) {}
  }
  var a = txt.indexOf('{'), b = txt.lastIndexOf('}');
  if (a !== -1 && b > a) {
    try { var oB = JSON.parse(txt.slice(a, b + 1)); if (oB && typeof oB === 'object' && !Array.isArray(oB)) return oB; } catch (eB) {}
  }
  return null;
}
/** PURE — Parse la réponse JSON de l'assistant (ou texte brut en repli), valide `visuel` et filtre `actions`. */
function parserReponseAssistantPure_(raw, sources, stats, question) {
  var obj = extraireObjetJsonQR_(raw);
  if (obj) {
    var repJson = nettoyerTexteReponseQR_(typeof obj.reponse === 'string' ? obj.reponse : '');
    if (!repJson) repJson = synthetiserReponseGratuitePure_(question, sources);
    var visVal = validerVisuelAssistantPure_(obj.visuel);
    return {
      reponse: repJson.slice(0, QUESTIONS_REPONSE_MAX_CARS),
      visuel: visVal || construireVisuelRepliQR_(question, sources, stats),
      actions: filtrerActionsAssistantPure_(obj.actions)
    };
  }
  var repTxt = nettoyerTexteReponseQR_(raw);
  if (!repTxt) repTxt = synthetiserReponseGratuitePure_(question, sources);
  return {
    reponse: repTxt.slice(0, QUESTIONS_REPONSE_MAX_CARS),
    visuel: construireVisuelRepliQR_(question, sources, stats),
    actions: []
  };
}
/** PURE (#18) — Pré-filtrage gratuit multi-onglets (inclut `04 · Immigration` et `Anna` en lecture seule). */
function collecterSourcesQuestionPure_(question, donnees, maxSources) {
  var qN = normaliserQR_(question), qT = tokeniserQR_(question, 2), max = maxSources > 0 ? maxSources : QUESTIONS_MAX_SOURCES;
  if (!qN) return [];
  var d = donnees || {}, sigId = {}, cands = [], vus = {}, sigL = Array.isArray(d.signaux) ? d.signaux : [];
  sigL.forEach(function (s) { var o = normaliserSignalQR_(s); if (o && o.fileId) sigId[String(o.fileId).trim()] = o; });
  var docs = typeof indexerDocumentsVivantsPacks_ === 'function' ? indexerDocumentsVivantsPacks_(d.index || [], sigL) : [];
  var vE = /\bexpir|\becheance|\brenouvel|\bvalidit/.test(qN), vM = /\bmontant|\bcombien|\bfacture|\bcout|\bprix|\brembours|\breclam/.test(qN), vG = /\bgarantie|\bretour/.test(qN);
  var scorer = function (txt, bon) { var tn = normaliserQR_(txt), sc = bon || 0; qT.forEach(function (tk) { if (tn.indexOf(tk) !== -1) sc += tk.length >= 5 ? 12 : 8; else if (tk.length >= 5 && tn.indexOf(tk.slice(0, 5)) !== -1) sc += 5; }); return sc; };
  var add = function (k, it) { if (!vus[k]) { vus[k] = true; cands.push(it); } };
  docs.forEach(function (doc) {
    var sig = sigId[doc.fileId] || {}, b = (vE && doc.dateExpiration ? 8 : 0) + (vM && sig.montant !== '' && sig.montant != null ? 8 : 0) + (vG && (sig.finGarantie || sig.delaiRetour) ? 8 : 0);
    var sc = scorer([doc.nom, doc.domaine, doc.chemin, doc.categorie, doc.fournisseur, doc.dateDoc, doc.dateExpiration, sig.statutReclamation].join(' '), b);
    if (sc > b && sc >= 8) add(doc.fileId, { fileId: doc.fileId, nom: doc.nom, chemin: doc.chemin, lien: lienDriveQR_(doc.fileId), score: sc, date: doc.dateDoc || '', meta: { domaine: doc.domaine, dateDoc: doc.dateDoc, dateExpiration: doc.dateExpiration || '', montant: sig.montant !== '' && sig.montant != null ? (sig.montant + ' ' + (sig.devise || 'CAD')).trim() : '', finGarantie: sig.finGarantie || '', delaiRetour: sig.delaiRetour || '', fournisseur: doc.fournisseur || '', statut: sig.statutReclamation || '' } });
  });
  (d.copilote || []).forEach(function (c) { var sc = c && c.statut !== 'ignoré' ? scorer([c.titre, c.domaine, c.chemin, c.type, c.statut].join(' '), 0) : 0; if (sc >= 12) add('cop:' + c.id, { fileId: '', nom: String(c.titre || c.type || ''), chemin: String(c.chemin || c.domaine || ''), lien: '', score: sc, date: '', meta: { domaine: c.domaine || '', statut: c.statut || '' } }); });
  (d.liens || []).forEach(function (lr) { var fid = String(lr[6] || '').trim(), nom = String(lr[7] || '').trim(), chem = String(lr[5] || '').trim(), dom = String(lr[4] || '').trim(), adr = String(lr[3] || '').trim(), sc = (!fid || !vus[fid]) ? scorer([nom, chem, dom, adr].join(' '), 0) : 0; if (sc >= 12) add(fid || ('ln:' + adr + nom), { fileId: fid, nom: nom || chem || adr, chemin: chem || dom, lien: lienDriveQR_(fid), score: sc, date: '', meta: { domaine: dom, expediteur: adr } }); });
  (d.entites || []).forEach(function (er) { var nE = String(er[1] || '').trim(), dE = String(er[0] || '').trim(), sc = nE && nE !== 'Entité' ? scorer([nE, dE, er[2], er[5]].join(' '), 0) : 0; if (sc >= 12) add('ent:' + nE, { fileId: '', nom: 'Entité : ' + nE, chemin: dE, lien: '', score: sc - 2, date: '', meta: { domaine: dE, statut: String(er[3] || '') } }); });
  (d.actions || []).forEach(function (ar) { var sc = scorer([ar[2], ar[7]].join(' '), 0); if (sc >= 14) add('act:' + ar[0], { fileId: '', nom: String(ar[7] || ar[2] || ''), chemin: '', lien: '', score: sc - 3, date: '', meta: { type: String(ar[2] || ''), statut: String(ar[6] || '') } }); });
  return cands.sort(function (a, b) { return b.score !== a.score ? b.score - a.score : (b.date > a.date ? 1 : (b.date < a.date ? -1 : 0)); }).slice(0, max);
}
/** PURE (#18) — Synthèse déterministe gratuite citant les sources et liens Drive. */
function synthetiserReponseGratuitePure_(question, sources) {
  if (!sources || !sources.length) return 'Aucune pièce ou métadonnée correspondante trouvée dans ton DriveAI.';
  return 'Voici les éléments trouvés :\n' + sources.slice(0, 4).map(function (s) {
    var m = s.meta || {}, det = [m.dateDoc && ('date ' + m.dateDoc), m.dateExpiration && ('expire le ' + m.dateExpiration), m.montant, m.finGarantie && ('garantie ' + m.finGarantie), m.delaiRetour && ('retour ' + m.delaiRetour), m.statut].filter(Boolean);
    return '- ' + s.nom + (s.chemin ? ' (' + s.chemin + ')' : '') + (det.length ? ' [' + det.join(', ') + ']' : '') + (s.lien ? ' : ' + s.lien : '');
  }).join('\n');
}
function chargerDonneesQuestion_() {
  var lireF = function (nom, cols, maxL, depuisDebut) {
    try {
      if (typeof feuille_ !== 'function') return [];
      var f = feuille_(nom), d = f ? f.getLastRow() : 0;
      if (d < 2) return [];
      var c = typeof f.getLastColumn === 'function' ? Math.min(cols, f.getLastColumn() || cols) : cols;
      if (c < 1) return [];
      var deb = depuisDebut ? 2 : (maxL ? Math.max(2, d - maxL + 1) : 2);
      var nb = depuisDebut && maxL ? Math.min(d - 1, maxL) : (d - deb + 1);
      return nb > 0 ? f.getRange(deb, 1, nb, c).getValues() : [];
    } catch (e) { return []; }
  };
  var coutMois = null;
  try { if (typeof syntheseCoutMois_ === 'function') coutMois = syntheseCoutMois_(); } catch (eC) {}
  return {
    index: typeof lireLignesIndexCopilote_ === 'function' ? lireLignesIndexCopilote_() : lireF('Index', 9, 15000),
    signaux: typeof lireSignaux_ === 'function' ? lireSignaux_() : [],
    liens: typeof lireLiensCopilote_ === 'function' ? lireLiensCopilote_() : lireF('Liens', 8, 500),
    actions: lireF('Actions', 8, 200),
    entites: typeof lireEntitesPacks_ === 'function' ? lireEntitesPacks_() : lireF('Entités', 6, 300),
    copilote: typeof lireCartesCopilote_ === 'function' ? lireCartesCopilote_() : [],
    couts: lireF('Coûts', 4, 39, true),
    sante: lireF('Santé', 1, 14, true),
    coutMois: coutMois
  };
}
/** #18 / #101 — Répond en français avec visuels/actions validés depuis les métadonnées structurées (plafond 10 $/mois). */
function repondreQuestionCopilote_(payload) {
  var q = nettoyerBalisesQR_(payload && typeof payload.question === 'string' ? payload.question : '');
  if (!q) return { ok: false, erreur: 'question requise' };
  if (q.length > QUESTIONS_MAX_CARS) return { ok: false, erreur: 'question trop longue (max ' + QUESTIONS_MAX_CARS + ' car.)' };
  var historique = normaliserHistoriqueQR_(payload && payload.historique);
  var donnees = chargerDonneesQuestion_();
  var stats = calculerStatsQuestionPure_(donnees);
  var sources = collecterSourcesQuestionPure_(q, donnees, QUESTIONS_MAX_SOURCES);
  var reponse = synthetiserReponseGratuitePure_(q, sources);
  var visuel = construireVisuelRepliQR_(q, sources, stats);
  var actions = [], llmUtilise = false, modele = 'local';
  if (!sources.length && visuel) {
    reponse = 'Voici la synthèse de ton DriveAI : ' + stats.totalDocs + ' document(s) vivant(s), ' +
      stats.factures.nb + ' facture(s) détectée(s), coût IA du mois ' +
      (stats.coutMois.dollars !== null ? stats.coutMois.dollars.toFixed(2) : '0.00') + ' $.';
  }
  if (typeof chargerPannePlateforme_ === 'function') { try { chargerPannePlateforme_(); } catch (eP) {} }
  var complexe = estQuestionComplexeQR_(q);
  var modPetit = (typeof CONFIG !== 'undefined' && (CONFIG.LLM_MODELE || CONFIG.GEMINI_MODELE_PETIT || CONFIG.ANALYSE_MODELE)) || 'gemini-3.5-flash-lite';
  var modGrand = (typeof CONFIG !== 'undefined' && (CONFIG.GEMINI_MODELE_GRAND || CONFIG.LLM_MODELE_FALLBACK || CONFIG.ANALYSE_V2_MODELE)) || modPetit;
  var mod = complexe ? modGrand : modPetit;
  var maxTokens = complexe ? 2200 : 700;
  var aStatsReelles = stats.totalDocs > 0 || stats.factures.nb > 0 || stats.cartesActives > 0 || stats.coutMois.dollars !== null;
  var budgetKo = budgetQuestionDepasse_() || (typeof budgetMaxAtteint_ === 'function' && budgetMaxAtteint_());
  var panneKo = (typeof estPannePlateforme_ === 'function' && estPannePlateforme_());
  if ((sources.length > 0 || (complexe && aStatsReelles)) && mod && !budgetKo && !panneKo && typeof appelAnthropicTexte_ === 'function') {
    if (typeof poserOperationCourante_ === 'function') { try { poserOperationCourante_('app:copilote-question'); } catch (eOp) {} }
    if (typeof reinitialiserUsage_ === 'function') reinitialiserUsage_();
    try {
      var statsPrompt = {
        totalDocs: stats.totalDocs, parDomaine: stats.parDomaine, statuts: stats.statuts,
        factures: stats.factures, remboursements: stats.remboursements,
        expirations: stats.expirations.slice(0, 8), cartesActives: stats.cartesActives,
        reglesActives: stats.reglesActives, nbEntites: stats.nbEntites, coutMois: stats.coutMois
      };
      var parties = ['Stats réelles : ' + JSON.stringify(statsPrompt)];
      if (historique.length) parties.push('Historique récent :\n' + historique.map(function (h) { return h.role + ' : ' + h.texte; }).join('\n'));
      parties.push('Question : ' + q);
      if (sources.length) parties.push('Sources :\n' + sources.map(function (s) { return '- ' + nettoyerBalisesQR_(s.nom) + ' | ' + nettoyerBalisesQR_(s.chemin) + ' | ' + JSON.stringify(s.meta || {}) + (s.lien ? ' | ' + s.lien : ''); }).join('\n'));
      var sysPrompt = 'Tu es l\'assistant DriveAI. Réponds UNIQUEMENT en JSON valide {"reponse":"...","visuel":null|{...},"actions":[...]} en français simple (reponse <= 2000 car.). ' +
        'Cite les noms exacts et liens Drive des sources. ZÉRO chiffre inventé : utilise uniquement Stats réelles et Sources. ' +
        'visuel peut valoir null ou un objet de type "graphique" (variante barre|barre-h|ligne|anneau, series), "dashboard" (kpis, graphique?, tableau?), "tableau" (colonnes, lignes) ou "mini-app" (html autonome <= 12000 car., zéro URL http/https, zéro fetch/XMLHttpRequest/document.cookie, variables CSS). ' +
        'actions : au plus 4 objets {type,libelle,params} parmi creer-regle|creer-pack|lancer-passage|executer-carte|ouvrir-vue ; JAMAIS de suppression, retrait de libellé, ni mutation sur 04 · Immigration ou Anna.';
      var rep = appelAnthropicTexte_(mod, sysPrompt, parties.join('\n\n'), maxTokens);
      if (rep && String(rep).trim()) {
        var parsed = parserReponseAssistantPure_(String(rep), sources, stats, q);
        reponse = parsed.reponse;
        visuel = parsed.visuel;
        actions = parsed.actions;
        llmUtilise = true;
        modele = mod;
      }
    } catch (eLlm) {} finally { if (typeof flushUsage_ === 'function') { try { flushUsage_(); } catch (eF) {} } }
  }
  return {
    ok: true,
    reponse: reponse,
    llmUtilise: llmUtilise,
    modele: modele,
    sources: sources.map(function (s) { var o = { nom: s.nom, lien: s.lien || '' }; if (s.fileId) o.fileId = s.fileId; if (s.chemin) o.chemin = s.chemin; return o; }),
    visuel: visuel || null,
    actions: actions
  };
}
function toucheZoneOuActionInterditeRegle_(texte, domaine, cible) {
  var n = normaliserQR_(texte);
  if (/\b(supprimer|supprime|effacer|efface|detruire|detruit|corbeille|vider|sendemail|transferer|repondre\s+automatiquement|spam)\b/.test(n)) return true;
  if (/\b(?:retirer|enlever|oter|supprimer)\s+(?:(?:tous|toutes)\s+)?(?:(?:un|une|le|la|les|des|l|ce|cet|cette|ces|mon|ma|mes|ton|ta|tes|son|sa|ses)\s+)?(?:libell|etiqu)[a-z]*\b/.test(n) || /\benvoyer\s+(?:(?:un|une|des|les)\s+)?(?:(?:e[- ]?)?mail|courriel)s?\b/.test(n)) return true;
  if (/\b(04\s*·\s*immigration|immigration|ircc|csq|caq|anna|00\s*·\s*packs|00\s*·\s*a\s*trier|00\s*·\s*a\s*verifier|_technique|_doublons|_medias|donnees\s*&\s*exports)\b/.test(n) || /\b_[a-z0-9]+/.test(n)) return true;
  return typeof estZoneProtegeeCopilote_ === 'function' && (estZoneProtegeeCopilote_(cible, domaine) || estZoneProtegeeCopilote_(texte, domaine));
}
function regleEstInterditeQR_(r, a) {
  var al = (a && a.alors) || {}, z = [r && r.chemin, r && r.domaine, a && a.domaine, a && a.cible, a && a.phrase, al.domaine, al.cible, al.libelle];
  if (toucheZoneOuActionInterditeRegle_(z.filter(Boolean).join(' '), (a && a.domaine) || al.domaine || (r && r.domaine) || '', (a && a.cible) || al.cible || (r && r.chemin) || '')) return true;
  return typeof estZoneProtegeeCopilote_ === 'function' && [a && a.domaine, al.domaine, al.libelle, al.cible].some(function (v) { return !!(v && estZoneProtegeeCopilote_(v, v)); });
}
/** PURE (#19) — Parse une règle en 1 phrase en français, rejette destruction ou zone protégée. */
function parserPhraseRegle_(phrase, domainesConnus, libellesConnus) {
  var p = nettoyerBalisesQR_(phrase);
  if (!p || p.length < 5 || p.length > REGLES_PHRASE_MAX_CARS || toucheZoneOuActionInterditeRegle_(p, '', '')) return null;
  var mSep = /\b(?:alors)\b|=>|->|,/i.exec(p), partSi = mSep ? p.slice(0, mSep.index) : p, partAlors = mSep ? p.slice(mSep.index + mSep[0].length) : p;
  var mExp = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.exec(partSi), siMots = tokeniserQR_(normaliserQR_(partSi).replace(/^si\s+|^quand\s+/, ''), 3).slice(0, 6);
  if (!siMots.length && !mExp) return null;
  var doms = Array.isArray(domainesConnus) ? domainesConnus
    : (typeof domainesAutorises_ === 'function' ? domainesAutorises_()
      : ((typeof CONFIG !== 'undefined' && CONFIG.DOMAINES ? Object.keys(CONFIG.DOMAINES) : [])
        .concat((typeof CONFIG !== 'undefined' && Array.isArray(CONFIG.DOMAINES_AUTO)) ? CONFIG.DOMAINES_AUTO : [])));
  var libs = Array.isArray(libellesConnus) ? libellesConnus : [], nAl = normaliserQR_(partAlors), domaine = '', libelle = '', cible = '', bestIdx = -1;
  for (var i = 0; i < doms.length; i++) {
    var dn = normaliserQR_(doms[i]), idx = dn ? nAl.indexOf(dn) : -1;
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) { bestIdx = idx; domaine = doms[i]; }
  }
  if (!domaine) {
    for (var i2 = 0; i2 < doms.length; i2++) {
      var ct = normaliserQR_(doms[i2]).replace(/^\d+\s*·\s*/, ''), idx2 = ct.length >= 4 ? nAl.indexOf(ct) : -1;
      if (idx2 !== -1 && (bestIdx === -1 || idx2 < bestIdx)) { bestIdx = idx2; domaine = doms[i2]; }
    }
  }
  for (var j = 0; j < libs.length; j++) if (nAl.indexOf(normaliserQR_(libs[j])) !== -1) { libelle = libs[j]; break; }
  var mCib = /(?:^|[^A-Za-z0-9À-ÿœŒŸ])(dans|vers|dossier|libell[eé]r?|étiqueter|etiqueter|étiquette|etiquette|catégorie|categorie)(?:\s+((?:l['’]|(?:la|le|un|une)\s+)?(?:dossier|libell[eé]|étiquette|etiquette|catégorie|categorie)))?\s+([A-Za-z0-9À-ÿœŒŸ'’ &_/·.-]{2,220})/i.exec(partAlors);
  if (mCib) {
    var seg = mCib[3].trim().replace(/\s+(?:(?:et|puis)\s+(?:l['’]|la\s+|le\s+|les\s+)?(?:marquer|archiver|libeller|etiqueter|étiqueter|classer|ranger|deplacer|déplacer|mettre|passer|ajouter|en\s+)|en\s+(?:important|prioritaire|archive)|(?:important|prioritaire)\s+(?:et\s+)?archiver|archiver(?:\s+(?:et\s+)?(?:important|prioritaire|marquer.*))?)\b.*$/i, '').replace(/[.,;:!?]+$/, '').trim();
    if (!libelle && /libell|etiqu|categori/i.test(mCib[1] + ' ' + (mCib[2] || ''))) libelle = seg;
    if (seg && !domaine && !libelle) cible = seg;
    else if (seg && domaine && seg.indexOf('/') !== -1) {
      var segsCib = seg.split('/').map(function (x) { return x.trim(); }).filter(Boolean);
      var dN = normaliserQR_(domaine), dCourt = normaliserQR_(domaine.replace(/^\d+\s*·\s*/, ''));
      if (segsCib.length && (normaliserQR_(segsCib[0]) === dN || (dCourt && normaliserQR_(segsCib[0]) === dCourt))) segsCib.shift();
      cible = segsCib.length ? (domaine + '/' + segsCib.join('/')) : domaine;
    }
    else if (seg && domaine && normaliserQR_(seg) !== normaliserQR_(domaine) && normaliserQR_(seg) !== normaliserQR_(domaine.replace(/^\d+\s*·\s*/, ''))) cible = domaine + '/' + seg;
  }
  if (!cible && domaine) cible = domaine;
  if (!libelle && domaine) { var cD = domaine.replace(/^\d+\s*·\s*/, '').split('&')[0].trim(); if (!libs.length || libs.indexOf(cD) !== -1) libelle = cD; }
  if (toucheZoneOuActionInterditeRegle_(cible, domaine, cible)) return null;
  var vImp = /\b(important|a traiter|prioritaire)\b/.test(nAl), vArch = /\b(archiver|archive)\b/.test(nAl), vGm = /\b(mail|courriel|gmail|libell|etiqu|important|a traiter|archiver|archive)\b/.test(nAl) || !!libelle || !!mExp, vDr = /\b(drive|dossier|deplacer|ranger|classer)\b/.test(nAl) || !!domaine || (!!cible && !/libell|etiqu/i.test(nAl));
  var canal = (vGm && vDr) ? 'les-deux' : (vGm ? 'gmail' : 'drive'), act = vDr && (cible || domaine) ? 'deplacer' : (libelle ? 'libeller' : (vImp ? 'important' : (vArch ? 'archiver' : '')));
  return act ? { cle: 'regle|' + normaliserQR_(siMots.join('-') + (mExp ? '-' + mExp[0] : '') + '|' + canal + '|' + (cible || libelle || act)).slice(0, 64), phrase: p, domaine: domaine, cible: cible, si: mExp ? { mots: siMots, exp: mExp[0].toLowerCase() } : { mots: siMots }, alors: { canal: canal, action: act, libelle: libelle || '', domaine: domaine, cible: cible, important: vImp, archiver: vArch }, auto: false, validations: 0 } : null;
}
function parserRegleViaLlm_(phrase) {
  var mod = (typeof CONFIG !== 'undefined' && (CONFIG.LLM_MODELE || CONFIG.ANALYSE_MODELE)) || '';
  if (!mod || budgetQuestionDepasse_() || (typeof estPannePlateforme_ === 'function' && estPannePlateforme_()) || typeof appelAnthropicTexte_ !== 'function') return null;
  if (typeof poserOperationCourante_ === 'function') { try { poserOperationCourante_('app:copilote-regle'); } catch (eO) {} }
  if (typeof reinitialiserUsage_ === 'function') reinitialiserUsage_();
  try {
    var raw = appelAnthropicTexte_(mod, 'Convertis en JSON {"mots":[],"canal":"drive|gmail|les-deux","action":"deplacer|libeller|important|archiver","domaine":"","cible":"","libelle":"","important":false,"archiver":false} ou null.', phrase, 220);
    var a = raw ? raw.indexOf('{') : -1, b = raw ? raw.lastIndexOf('}') : -1, o = (a !== -1 && b > a) ? JSON.parse(raw.slice(a, b + 1)) : null;
    var okAct = { deplacer: 1, libeller: 1, important: 1, archiver: 1 }, okCan = { drive: 1, gmail: 1, 'les-deux': 1 };
    if (!o || !Array.isArray(o.mots) || !o.mots.length || !Object.prototype.hasOwnProperty.call(okAct, o.action) || !Object.prototype.hasOwnProperty.call(okCan, o.canal) || toucheZoneOuActionInterditeRegle_([phrase, o.cible, o.libelle, o.domaine].join(' '), o.domaine || '', o.cible || '') || (typeof estZoneProtegeeCopilote_ === 'function' && o.libelle && estZoneProtegeeCopilote_(o.libelle, o.domaine || ''))) return null;
    var mots = o.mots.map(function (m) { return normaliserQR_(m); }).filter(Boolean).slice(0, 6);
    return mots.length ? { cle: 'regle|' + normaliserQR_(mots.join('-') + '|' + (o.cible || o.libelle || o.action)).slice(0, 64), phrase: phrase, domaine: String(o.domaine || ''), cible: String(o.cible || o.domaine || ''), si: { mots: mots }, alors: { canal: o.canal, action: o.action, libelle: String(o.libelle || ''), domaine: String(o.domaine || ''), cible: String(o.cible || ''), important: !!o.important, archiver: !!o.archiver }, auto: false, validations: 0 } : null;
  } catch (e) { return null; } finally { if (typeof flushUsage_ === 'function') { try { flushUsage_(); } catch (eF) {} } }
}
function lireReglesCopilote_(seulementAuto) {
  return (typeof lireCartesCopilote_ === 'function' ? lireCartesCopilote_() : []).filter(function (c) {
    if (c.type !== 'regle-auto' || c.statut === 'ignoré') return false;
    var a = typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(c.actionJson) : {};
    return seulementAuto ? (c.statut === 'auto' && a.auto !== false) : (c.statut === 'proposé' || c.statut === 'auto' || c.statut === 'actif');
  });
}
function hashRegleCleQR_(s) {
  var h1 = 2166136261, h2 = 5381, txt = String(s || '');
  for (var i = 0; i < txt.length; i++) {
    var c = txt.charCodeAt(i);
    h1 = ((h1 ^ c) * 16777619) >>> 0;
    h2 = (((h2 << 5) + h2) ^ c) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}
function serialiserRegleAction_(obj) {
  var copie = {};
  if (obj && typeof obj === 'object') Object.keys(obj).forEach(function (k) {
    copie[k] = Array.isArray(obj[k]) ? obj[k].slice() : (obj[k] && typeof obj[k] === 'object' ? JSON.parse(JSON.stringify(obj[k])) : obj[k]);
  });
  var len = function () { return JSON.stringify(copie).length; };
  if (len() > 492 && copie.alors && typeof copie.alors === 'object') {
    if (copie.alors.domaine === copie.domaine || !copie.alors.domaine) delete copie.alors.domaine;
    if (copie.alors.cible === copie.cible || !copie.alors.cible) delete copie.alors.cible;
  }
  if (len() > 492 && typeof copie.phrase === 'string') {
    [120, 40].forEach(function (lim) { if (len() > 492 && typeof copie.phrase === 'string') copie.phrase = copie.phrase.slice(0, lim); });
    if (len() > 492) delete copie.phrase;
  }
  if (len() > 492 && copie.alors && typeof copie.alors === 'object') {
    if (copie.alors.libelle === '') delete copie.alors.libelle;
    if (copie.alors.important === false) delete copie.alors.important;
    if (copie.alors.archiver === false) delete copie.alors.archiver;
  }
  if (len() > 492 && typeof copie.cle === 'string' && copie.cle.length > 24) {
    copie.cle = 'regle|' + hashRegleCleQR_(copie.cle + '|' + (copie.cible || ''));
  }
  var cibleMarge = (copie.auto === false && !copie.validations) ? 478 : 492;
  if (len() > cibleMarge) {
    if (copie.auto === false) delete copie.auto;
    if (len() > cibleMarge && copie.validations === 0) delete copie.validations;
  }
  if (len() > 492 && copie.alors && typeof copie.alors === 'object') {
    if (copie.alors.canal === 'les-deux') delete copie.alors.canal;
    if (len() > 492 && copie.alors.action === 'deplacer' && copie.cible) delete copie.alors.action;
  }
  var out = typeof serialiserActionCopilote_ === 'function' ? serialiserActionCopilote_(copie) : JSON.stringify(copie);
  if (out === '{}' && len() <= 500) out = JSON.stringify(copie);
  return out.length <= 500 ? out : '{}';
}
/** #19 — Crée, bascule auto/proposé ou désactive une règle en 1 phrase dans `Copilote`. */
function executerRegleCopilote_(payload) {
  var p = payload || {}, mode = String(p.mode || '').trim();
  if (typeof feuille_ !== 'function') return { ok: false, erreur: 'onglet Copilote indisponible' };
  var fSheet = feuille_('Copilote');
  if (mode === 'creer') {
    var phrase = nettoyerBalisesQR_(p.phrase);
    if (!phrase || phrase.length < 5 || phrase.length > REGLES_PHRASE_MAX_CARS) return { ok: false, erreur: 'phrase invalide' };
    if (toucheZoneOuActionInterditeRegle_(phrase, '', '')) return { ok: false, erreur: 'zone protégée ou action interdite' };
    var libs = []; try { if (typeof libellesUtilisateur_ === 'function') libs = Object.keys(libellesUtilisateur_()); } catch (eL) {}
    var regle = parserPhraseRegle_(phrase, null, libs) || parserRegleViaLlm_(phrase);
    if (!regle) return { ok: false, erreur: 'règle incompréhensible (utilise « Si ... alors ... »)' };
    var actionJson = serialiserRegleAction_(regle);
    if (!actionJson || actionJson === '{}') return { ok: false, regleId: '', auto: false, message: '', erreur: 'règle trop longue pour être enregistrée' };
    var cleStockee = (typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(actionJson) : {}).cle || regle.cle;
    var exist = lireReglesCopilote_(false);
    for (var i = 0; i < exist.length; i++) {
      var cleEx = (typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(exist[i].actionJson) : {}).cle;
      if (cleEx && (cleEx === regle.cle || cleEx === cleStockee)) return { ok: true, regleId: exist[i].id, auto: exist[i].statut === 'auto', message: 'Règle déjà enregistrée.' };
    }
    var id = 'cop-' + Date.now().toString(36) + '-' + (Math.random().toString(36) + '0000').slice(2, 6);
    fSheet.appendRow([id, new Date(), 'regle', 'regle-auto', regle.domaine || '', regle.cible || '', phrase.slice(0, 140), actionJson, 'proposé', 0]);
    return { ok: true, regleId: id, auto: false, message: 'Règle créée en mode proposé (annulable).' };
  }
  var regleId = String(p.regleId || '').trim(), cartes = typeof lireCartesCopilote_ === 'function' ? lireCartesCopilote_() : [], carte = null;
  for (var j = 0; j < cartes.length; j++) if (cartes[j].id === regleId && cartes[j].type === 'regle-auto') { carte = cartes[j]; break; }
  if (!carte) return { ok: false, erreur: 'règle introuvable' };
  var act = typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(carte.actionJson) : {};
  if (mode === 'basculer-auto') {
    if (carte.statut === 'ignoré') return { ok: false, erreur: 'règle désactivée' };
    if (regleEstInterditeQR_(carte, act)) return { ok: false, erreur: 'zone protégée — mode auto interdit' };
    var nAuto = carte.statut !== 'auto'; act.auto = nAuto;
    var actMaj = serialiserRegleAction_(act);
    if (!actMaj || actMaj === '{}') return { ok: false, regleId: regleId, auto: carte.statut === 'auto', message: '', erreur: 'règle trop longue pour être mise à jour' };
    fSheet.getRange(carte.row, 2).setValue(new Date()); fSheet.getRange(carte.row, 8).setValue(actMaj); fSheet.getRange(carte.row, 9).setValue(nAuto ? 'auto' : 'proposé');
    return { ok: true, regleId: regleId, auto: nAuto, message: nAuto ? 'Mode automatique activé.' : 'Mode automatique désactivé.' };
  }
  if (mode === 'supprimer-auto') { act.auto = false; var actSup = serialiserRegleAction_(act); fSheet.getRange(carte.row, 2).setValue(new Date()); fSheet.getRange(carte.row, 8).setValue((actSup && actSup !== '{}') ? actSup : carte.actionJson); fSheet.getRange(carte.row, 9).setValue('ignoré'); return { ok: true, regleId: regleId, auto: false, message: 'Règle désactivée.' }; }
  return { ok: false, erreur: 'mode invalide' };
}
/** Incrémente les validations d'une règle et passe automatiquement en `auto` à >= 3 validations. */
function incrementerValidationRegle_(regleId) {
  var cartes = regleId && typeof lireCartesCopilote_ === 'function' ? lireCartesCopilote_() : [], carte = null;
  for (var i = 0; i < cartes.length; i++) if (cartes[i].id === regleId && cartes[i].type === 'regle-auto') { carte = cartes[i]; break; }
  if (!carte || carte.statut === 'ignoré' || typeof feuille_ !== 'function') return null;
  var act = typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(carte.actionJson) : {};
  if (regleEstInterditeQR_(carte, act)) return null;
  var seuil = (typeof CONFIG !== 'undefined' && CONFIG.COPILOTE_SEUIL_AUTO) || 3, nbVal = (Number(carte.validations) || 0) + 1, auto = carte.statut === 'auto' || nbVal >= seuil, fSheet = feuille_('Copilote');
  act.validations = nbVal; if (auto) act.auto = true;
  var actVal = serialiserRegleAction_(act);
  if (!actVal || actVal === '{}') return null;
  fSheet.getRange(carte.row, 8).setValue(actVal); fSheet.getRange(carte.row, 9).setValue(auto ? 'auto' : 'proposé'); fSheet.getRange(carte.row, 10).setValue(nbVal);
  return { validations: nbVal, auto: auto, statut: auto ? 'auto' : 'proposé' };
}
/** PURE (#19) — Évalue les règles Gmail actives (`auto === true`) avant `analyserFil_`. */
function appliquerReglesGmail_(reglesAuto, ctxFil) {
  var c = ctxFil || {}, txt = normaliserQR_([c.expediteur, c.adresse, c.sujet].concat(c.nomsPj || []).join(' ')), adr = String(c.adresse || '').toLowerCase(), cands = Array.isArray(c.candidats) ? c.candidats : [];
  for (var i = 0; i < (reglesAuto || []).length; i++) {
    var r = reglesAuto[i], a = r && r.actionJson ? (typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(r.actionJson) : {}) : (r || {});
    if (!a || !a.si || !a.alors || a.alors.canal === 'drive' || regleEstInterditeQR_(r, a)) continue;
    if (a.si.exp && adr !== String(a.si.exp).toLowerCase()) continue;
    var mots = Array.isArray(a.si.mots) ? a.si.mots : [];
    if ((!mots.length && !a.si.exp) || mots.some(function (m) { return txt.indexOf(normaliserQR_(m)) === -1; })) continue;
    var lib = ''; if (a.alors.libelle) { var lN = normaliserQR_(a.alors.libelle); for (var j = 0; j < cands.length; j++) if (normaliserQR_(cands[j]) === lN) { lib = cands[j]; break; } }
    return { regleId: r.id || '', libelle: lib, important: !!(a.alors.important && !c.zoneProtegee), archiver: !!(a.alors.archiver && !c.zoneProtegee) };
  }
  return null;
}
function idDomaineRegleQR_(dom) {
  if (!dom || typeof CONFIG === 'undefined') return '';
  if (CONFIG.DOMAINES && CONFIG.DOMAINES[dom]) return CONFIG.DOMAINES[dom];
  if (Array.isArray(CONFIG.DOMAINES_AUTO) && CONFIG.DOMAINES_AUTO.indexOf(dom) !== -1) {
    try {
      var props = typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties ? PropertiesService.getScriptProperties() : null;
      return (props && props.getProperty('DriveAI_DOM_' + dom)) || '';
    } catch (e) { return ''; }
  }
  return '';
}
/** #19 — Applique en priorité les règles Drive (`auto` → déplacement réversible, `proposé` → carte `cascade`). */
function appliquerReglesDriveCopilote_(lignesIndex, depasse, maxRestant) {
  var regles = lireReglesCopilote_(false), traitees = 0, creees = 0, proteges = typeof ensembleDomainesProteges_ === 'function' ? ensembleDomainesProteges_() : {}, parId = {}, ordre = [];
  (lignesIndex || []).forEach(function (l) { var fid = typeof fileIdDeLigneIndex_ === 'function' ? fileIdDeLigneIndex_(l) : String(l[8] || '').trim(); if (fid) { if (!parId[fid]) ordre.push(fid); parId[fid] = l; } });
  for (var i = 0; i < regles.length && (traitees + creees) < maxRestant && !(depasse && depasse()); i++) {
    var r = regles[i], a = typeof parserActionCopilote_ === 'function' ? parserActionCopilote_(r.actionJson) : {};
    if (!a.si || !a.alors || a.alors.canal === 'gmail' || regleEstInterditeQR_(r, a)) continue;
    var mots = Array.isArray(a.si.mots) ? a.si.mots : [], dom = String(a.domaine || r.domaine || '').trim(), chemCib = String(a.cible || r.chemin || dom).trim();
    if (!mots.length || !dom) continue;
    var cibId = idDomaineRegleQR_(dom);
    if (!cibId || proteges[cibId]) continue;
    try {
      var domDir = DriveApp.getFolderById(cibId);
      if (!domDir || domDir.isTrashed() || (typeof estProtegeDriveCopilote_ === 'function' && estProtegeDriveCopilote_(domDir, proteges))) cibId = '';
    } catch (eD) { cibId = ''; }
    if (!cibId || proteges[cibId]) continue;
    if (chemCib.indexOf('/') !== -1 || normaliserQR_(chemCib) !== normaliserQR_(dom)) {
      var segs = chemCib.split('/').map(function (s) { return s.trim(); }).filter(Boolean);
      var domN = normaliserQR_(dom), domCourtN = normaliserQR_(dom.replace(/^\d+\s*·\s*/, ''));
      if (segs.length && (normaliserQR_(segs[0]) === domN || (domCourtN && normaliserQR_(segs[0]) === domCourtN))) segs.shift();
      var curId = segs.length ? cibId : '';
      for (var sIdx = 0; curId && sIdx < segs.length; sIdx++) {
        var nomS = segs[sIdx], sous = null;
        try {
          var curDir = DriveApp.getFolderById(curId);
          if (!curDir || curDir.isTrashed()) { curId = ''; break; }
          sous = typeof sousDossierExistant_ === 'function' ? sousDossierExistant_(curDir, nomS) : null;
          if (!sous) {
            var itS = curDir.getFolders(), nS = normaliserQR_(nomS);
            while (itS.hasNext()) {
              var sd = itS.next();
              if (!sd.isTrashed() && normaliserQR_(sd.getName()) === nS) { sous = sd; break; }
            }
          }
        } catch (eS) { sous = null; }
        if (!sous || sous.isTrashed()) { curId = ''; break; }
        curId = sous.getId();
        if (proteges[curId] || (typeof estZoneProtegeeCopilote_ === 'function' && estZoneProtegeeCopilote_(sous.getName(), dom))) { curId = ''; break; }
      }
      cibId = curId;
    }
    if (!cibId || proteges[cibId]) continue;
    var idsCands = [];
    for (var j = 0; j < ordre.length && idsCands.length < 8; j++) {
      var fid = ordre[j], l = parId[fid], nom = String(l[2] || ''), lDom = String(l[3] || ''), lChem = String(l[4] || ''), st = String(l[5] || '');
      if ((st !== 'classé' && st !== 'déplacé' && st !== 'manuel') || normaliserQR_(lChem) === normaliserQR_(chemCib) || (typeof indexContient_ === 'function' && indexContient_('epingle|' + fid)) || toucheZoneOuActionInterditeRegle_(lChem, lDom, lChem)) continue;
      if (mots.some(function (m) { return normaliserQR_(nom + ' ' + lChem).indexOf(normaliserQR_(m)) === -1; })) continue;
      try { var f = DriveApp.getFileById(fid); if (!f || f.isTrashed() || (typeof estProtegeDriveCopilote_ === 'function' && estProtegeDriveCopilote_(f, proteges)) || (typeof parentUniqueVivant_ === 'function' && parentUniqueVivant_(f) && parentUniqueVivant_(f).getId() === cibId)) continue; } catch (eF) { continue; }
      idsCands.push(fid);
    }
    if (!idsCands.length) continue;
    if (r.statut === 'auto' && a.auto === true && typeof executerDeplacementCopilote_ === 'function') {
      for (var k = 0; k < idsCands.length && traitees < maxRestant && !(depasse && depasse()); k++) if (executerDeplacementCopilote_(idsCands[k], cibId, dom, chemCib, r.id, proteges)) traitees++;
    } else if (typeof enregistrerCarteCopilote_ === 'function') {
      var resC = enregistrerCarteCopilote_({ categorie: 'carte', type: 'cascade', domaine: dom, chemin: chemCib, titre: 'Règle : ' + r.titre.slice(0, 120), action: { cle: 'regle-cas|' + r.id + '|' + cibId, cibleId: cibId, ids: idsCands, regleId: r.id } });
      if (resC && resC.cree) creees++;
    }
  }
  return { traitees: traitees, creees: creees };
}
