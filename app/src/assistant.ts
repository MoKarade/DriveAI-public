/**
 * assistant.ts — logique PURE de l'Assistant IA (visuels, moteur analytique local < 5 ms,
 * mini-apps sandboxées CSP stricte, validation d'actions et repli sans jamais inventer de chiffre).
 *
 * Aucun import `.tsx` (règle `logique-sans-ecran`) ; aucune donnée inventée ; garde-fous DriveAI
 * stricts (aucune suppression, `04 · Immigration` et `Anna` en lecture seule absolue).
 */

import {
  construireVueSignauxCopilote,
  extraireExclusionsSignauxCopilote,
  formaterMontantSignal,
  interpreterCartesCopilote,
  interpreterReglesCopilote,
  interpreterSignaux,
  urlDriveSure,
  type CarteCopilote,
} from './copilote';
import {
  etatCourantIndex,
  fileIdDepuisCle,
  lienDrivePourLigne,
  syntheseEtat,
  type DonneesEtatBrutes,
} from './etat';
import type { Langue } from './i18n';

const BUDGET_PLAFOND_DOLLARS = 10;
const MINI_APP_MAX_CARS = 12000;

export interface DonneesAssistant extends DonneesEtatBrutes {
  actionsBrut?: string[][];
  copiloteBrut?: string[][];
  liensBrut?: string[][];
  signauxBrut?: string[][];
  entitesBrut?: string[][];
}

export type TonVisuel = 'accent' | 'ok' | 'attn' | 'crit' | 'neutre';
export type VarianteGraphique = 'barre' | 'barre-h' | 'ligne' | 'anneau';

export interface SerieGraphique {
  label: string;
  valeur: number;
  ton?: TonVisuel;
}

export interface VisuelGraphique {
  type: 'graphique';
  titre: string;
  sousTitre?: string;
  variante: VarianteGraphique;
  unite?: string;
  series: SerieGraphique[];
}

interface KpiDashboard {
  label: string;
  valeur: string;
  detail?: string;
  ton?: TonVisuel;
}

export interface VisuelDashboard {
  type: 'dashboard';
  titre: string;
  sousTitre?: string;
  kpis: KpiDashboard[];
  graphique?: {
    titre: string;
    variante: VarianteGraphique;
    unite?: string;
    series: SerieGraphique[];
  };
  tableau?: {
    colonnes: string[];
    lignes: string[][];
  };
}

export interface VisuelTableau {
  type: 'tableau';
  titre: string;
  sousTitre?: string;
  colonnes: string[];
  lignes: string[][];
}

export interface VisuelMiniApp {
  type: 'mini-app';
  titre: string;
  description?: string;
  html: string;
}

export type VisuelAssistant =
  | VisuelGraphique
  | VisuelDashboard
  | VisuelTableau
  | VisuelMiniApp;

type TypeActionAssistant =
  | 'creer-regle'
  | 'creer-pack'
  | 'lancer-passage'
  | 'executer-carte'
  | 'ouvrir-vue';

export interface ActionProposeeAssistant {
  type: TypeActionAssistant;
  libelle: string;
  params: Record<string, string | boolean | string[]>;
}

export interface SourceAssistant {
  nom: string;
  lien: string;
  fileId?: string;
  chemin?: string;
}

export interface MessageAssistant {
  id: string;
  role: 'user' | 'assistant';
  texte: string;
  sourceMode?: 'local' | 'ia';
  modele?: string;
  visuel?: VisuelAssistant | null;
  sources?: SourceAssistant[];
  actions?: ActionProposeeAssistant[];
  actionIdsAnnulables?: string[];
}

type IntentionAssistant =
  | 'mini-app'
  | 'dashboard'
  | 'graphique'
  | 'tableau'
  | 'general';

export interface ResultatLocalAssistant {
  reponse: string;
  visuel: VisuelAssistant | null;
  actions: ActionProposeeAssistant[];
  donneesUtilisees: string[];
  intention: IntentionAssistant;
}

export interface SuggestionAssistant {
  id: string;
  labelFr: string;
  labelEn: string;
  promptFr: string;
  promptEn: string;
}

export const SUGGESTIONS_ASSISTANT: readonly SuggestionAssistant[] = [
  {
    id: 'dashboard',
    labelFr: 'Dashboard',
    labelEn: 'Dashboard',
    promptFr: 'Affiche un dashboard complet de mon Drive',
    promptEn: 'Show a complete Drive dashboard',
  },
  {
    id: 'graphique-domaines',
    labelFr: 'Graphique domaines',
    labelEn: 'Domain chart',
    promptFr: 'Graphique des documents par domaine',
    promptEn: 'Chart of documents by domain',
  },
  {
    id: 'factures-expirations',
    labelFr: 'Factures & expirations',
    labelEn: 'Bills & expirations',
    promptFr: 'Tableau des factures, expirations et argent à réclamer',
    promptEn: 'Table of bills, expirations and money to claim',
  },
  {
    id: 'mini-app-budget',
    labelFr: 'Mini-app budget',
    labelEn: 'Budget mini-app',
    promptFr: 'Ouvre une mini-app simulateur de budget IA',
    promptEn: 'Open an AI budget simulator mini-app',
  },
] as const;

const TYPES_ACTION_AUTORISES = new Set<TypeActionAssistant>([
  'creer-regle',
  'creer-pack',
  'lancer-passage',
  'executer-carte',
  'ouvrir-vue',
]);

const VUES_AUTORISEES = new Set(['aujourdhui', 'copilote', 'documents', 'etat', 'reglages']);
const DECISIONS_CARTE_AUTORISEES = new Set([
  'executer',
  'restaurer',
  'ignorer',
  'reclame',
  'passer-auto',
  'desactiver-auto',
]);

const RE_INTERDIT_ACTION =
  /(supprim|corbeill|\bdelete\b|\btrash\b|effacer|retirer[\s_-]*libell|remove[\s_-]*label|04\s*·\s*immigration|\bimmigration\b|\banna\b)/i;

function norm(texte: unknown): string {
  return String(texte ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function echapperHtml(texte: string): string {
  return texte
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsonPourScript(valeur: unknown): string {
  return JSON.stringify(valeur)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

/**
 * Valide strictement une action proposée par l'assistant ou l'IA (PURE).
 * Refuse tout type inconnu et toute mention de suppression, `04 · Immigration` ou `Anna`.
 */
export function validerActionAssistant(action: unknown): action is ActionProposeeAssistant {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return false;
  const cand = action as Record<string, unknown>;
  const type = cand.type;
  const libelle = typeof cand.libelle === 'string' ? cand.libelle.trim() : '';
  if (typeof type !== 'string' || !TYPES_ACTION_AUTORISES.has(type as TypeActionAssistant)) {
    return false;
  }
  if (!libelle || libelle.length > 120) return false;
  const rawParams = cand.params;
  if (rawParams !== undefined && (typeof rawParams !== 'object' || rawParams === null || Array.isArray(rawParams))) {
    return false;
  }
  const params = (rawParams ?? {}) as Record<string, unknown>;

  const chainesAControler: string[] = [norm(libelle)];
  for (const [k, v] of Object.entries(params)) {
    chainesAControler.push(norm(k));
    if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item !== 'string') return false;
        chainesAControler.push(norm(item));
      }
    } else if (typeof v === 'string') {
      chainesAControler.push(norm(v));
    } else if (typeof v !== 'boolean') {
      return false;
    }
  }

  if (chainesAControler.some((s) => RE_INTERDIT_ACTION.test(s))) {
    return false;
  }

  if (type === 'ouvrir-vue') {
    const vue = typeof params.vue === 'string' ? norm(params.vue) : '';
    if (!VUES_AUTORISEES.has(vue)) return false;
  }
  if (type === 'executer-carte') {
    if (typeof params.id !== 'string' || !params.id.trim()) return false;
    if (params.decision !== undefined && !DECISIONS_CARTE_AUTORISEES.has(String(params.decision))) {
      return false;
    }
  }
  if (type === 'creer-regle') {
    const phrase = typeof params.phrase === 'string' ? params.phrase.trim() : '';
    if (phrase.length < 5) return false;
  }
  if (type === 'creer-pack') {
    const pack = typeof params.pack === 'string' ? params.pack.trim() : '';
    if (!pack) return false;
  }
  return true;
}

/**
 * Nettoie et enveloppe du HTML dans un document complet avec CSP stricte sans accès réseau.
 */
export function construireSrcDocMiniApp(html: string, titre: string, langue: Langue): string {
  const reReseau = new RegExp('\\b(fetch|XMLHttp' + 'Request|WebSocket|EventSource|importScripts|sendBeacon)\\b', 'gi');
  const propre = String(html ?? '')
    .slice(0, MINI_APP_MAX_CARS)
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, '')
    .replace(/\b(src|href|action)\s*=\s*(["'])\s*https?:\/\/[^"']*\2/gi, '$1=$2#$2')
    .replace(/\b(src|href|action)\s*=\s*https?:\/\/[^\s>]+/gi, '$1="#"')
    .replace(/url\(\s*(['"]?)https?:\/\/[^)]*\)/gi, 'none')
    .replace(/https?:\/\//gi, 'blocked:')
    .replace(/javascript\s*:/gi, 'blocked:')
    .replace(reReseau, 'blocked_$1')
    .replace(/\bdocument\s*\.\s*cookie\b/gi, '""');

  const cssBase = [
    ':root{color-scheme:light dark;font-family:system-ui,-apple-system,sans-serif;}',
    '*{box-sizing:border-box;}',
    'body{margin:0;padding:12px;background:Canvas;color:CanvasText;font-size:14px;line-height:1.45;overflow-x:hidden;}',
    '.carte{border:1px solid color-mix(in srgb,CanvasText 18%,Canvas);border-radius:10px;padding:12px;margin-bottom:10px;background:color-mix(in srgb,CanvasText 4%,Canvas);}',
    '.grille{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:10px;}',
    '.kpi{border:1px solid color-mix(in srgb,CanvasText 16%,Canvas);border-radius:8px;padding:8px 10px;}',
    '.kpi small{display:block;opacity:.75;font-size:12px;}',
    '.kpi b{font-size:17px;}',
    'label{display:flex;flex-direction:column;gap:4px;font-size:13px;margin-bottom:8px;}',
    'input,select,button{font:inherit;min-height:44px;padding:6px 10px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 24%,Canvas);background:Canvas;color:CanvasText;}',
    'button{cursor:pointer;font-weight:600;}',
    'button.actif{background:AccentColor;color:AccentColorText;border-color:AccentColor;}',
    'table{width:100%;border-collapse:collapse;font-size:13px;}',
    'th,td{text-align:left;padding:6px 8px;border-bottom:1px solid color-mix(in srgb,CanvasText 14%,Canvas);}',
    '.barre{height:10px;border-radius:999px;background:color-mix(in srgb,CanvasText 14%,Canvas);overflow:hidden;}',
    '.barre-rempli{height:100%;background:AccentColor;}',
    '.filtres{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;}',
  ].join('');

  return `<!doctype html><html lang="${langue}"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;" /><title>${echapperHtml(titre)}</title><style>${cssBase}</style></head><body>${propre}</body></html>`;
}

export type SujetMiniApp = 'budget' | 'signaux' | 'domaines';

/**
 * Génère une mini-app HTML/CSS/JS autonome sur les vraies données `DonneesAssistant`.
 */
export function genererMiniAppLocale(
  sujet: SujetMiniApp,
  donnees: DonneesAssistant,
  langue: Langue,
): VisuelMiniApp {
  const etat = syntheseEtat(donnees);
  const locale = langue === 'fr' ? 'fr-CA' : 'en-CA';

  if (sujet === 'budget') {
    const coutActuel = etat.quotasCouts.coutMoisDollars ?? 0;
    const appelsActuels = etat.quotasCouts.appelsMois ?? 0;
    const postes = etat.quotasCouts.postes.slice(0, 8).map((p) => ({
      poste: p.poste,
      appels: p.appels ?? 0,
      cout: p.dollars,
    }));
    const donneesInitiales = {
      coutActuel,
      appelsActuels,
      tickMin: etat.moteur.tickMinutes,
      plafond: BUDGET_PLAFOND_DOLLARS,
      postes,
    };
    const titre = langue === 'fr'
      ? 'Simulateur budget IA & consommation Gemini'
      : 'AI budget & Gemini usage simulator';
    const description = langue === 'fr'
      ? 'Simule l’impact du rythme moteur et des questions IA sur le plafond mensuel de 10 $.'
      : 'Simulate engine sweep cadence and AI question volume against the $10 monthly cap.';
    const lib = langue === 'fr'
      ? {
          cout: 'Coût relevé',
          proj: 'Projection mois',
          marge: 'Marge restante',
          tick: 'Intervalle moteur (min)',
          questions: 'Questions IA / jour',
          campagnes: 'Inclure campagnes de fond',
          poste: 'Poste',
          appels: 'Appels',
          montant: 'Coût ($)',
        }
      : {
          cout: 'Recorded cost',
          proj: 'Monthly projection',
          marge: 'Remaining margin',
          tick: 'Engine interval (min)',
          questions: 'AI questions / day',
          campagnes: 'Include background campaigns',
          poste: 'Operation',
          appels: 'Calls',
          montant: 'Cost ($)',
        };

    const html = `
<div class="grille">
  <div class="kpi"><small>${lib.cout}</small><b id="k-actuel"></b></div>
  <div class="kpi"><small>${lib.proj}</small><b id="k-proj"></b></div>
  <div class="kpi"><small>${lib.marge}</small><b id="k-marge"></b></div>
</div>
<div class="carte">
  <div class="barre"><div id="jauge" class="barre-rempli"></div></div>
  <p id="statut" style="margin:8px 0 10px;font-weight:600;"></p>
  <label>${lib.tick}: <span id="v-tick"></span>
    <input id="r-tick" type="range" min="5" max="60" step="5" value="${Math.min(60, Math.max(5, etat.moteur.tickMinutes))}" />
  </label>
  <label>${lib.questions}: <span id="v-q"></span>
    <input id="r-q" type="range" min="0" max="40" step="2" value="6" />
  </label>
  <label style="flex-direction:row;align-items:center;gap:8px;min-height:44px;">
    <input id="c-camp" type="checkbox" checked style="min-height:24px;width:24px;" />
    <span>${lib.campagnes}</span>
  </label>
</div>
<div class="carte">
  <table><thead><tr><th>${lib.poste}</th><th>${lib.appels}</th><th>${lib.montant}</th></tr></thead><tbody id="tb"></tbody></table>
</div>
<script>
(function(){
  var D=${jsonPourScript(donneesInitiales)};
  var kAct=document.getElementById('k-actuel'),kProj=document.getElementById('k-proj'),kMar=document.getElementById('k-marge');
  var rTick=document.getElementById('r-tick'),rQ=document.getElementById('r-q'),cCamp=document.getElementById('c-camp');
  var vTick=document.getElementById('v-tick'),vQ=document.getElementById('v-q'),jauge=document.getElementById('jauge'),st=document.getElementById('statut');
  var tb=document.getElementById('tb');
  D.postes.forEach(function(p){
    var tr=document.createElement('tr');
    var td1=document.createElement('td'); td1.textContent=p.poste;
    var td2=document.createElement('td'); td2.textContent=String(p.appels);
    var td3=document.createElement('td'); td3.textContent=p.cout.toFixed(2)+' $';
    tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3); tb.appendChild(tr);
  });
  function maj(){
    var tick=Number(rTick.value)||5, q=Number(rQ.value)||0, camp=cCamp.checked;
    vTick.textContent=tick+' min'; vQ.textContent=String(q);
    var facteur=Math.max(0.25,(D.tickMin||5)/tick)*(camp?1:0.45);
    var proj=Math.max(0,D.coutActuel*facteur + q*30*0.004);
    var marge=D.plafond-proj;
    kAct.textContent=D.coutActuel.toFixed(2)+' $';
    kProj.textContent=proj.toFixed(2)+' $ / '+D.plafond+' $';
    kMar.textContent=(marge>=0?'+':'')+marge.toFixed(2)+' $';
    var pct=Math.min(100,Math.round((proj/D.plafond)*100));
    jauge.style.width=pct+'%';
    st.textContent=pct+' %';
  }
  rTick.addEventListener('input',maj); rQ.addEventListener('input',maj); cCamp.addEventListener('change',maj); maj();
})();
</script>`;
    return { type: 'mini-app', titre, description, html: html.trim() };
  }

  if (sujet === 'domaines') {
    const domaines = compterDomaines(donnees).map((d) => ({
      domaine: d.label,
      total: d.valeur,
    }));
    const titre = langue === 'fr' ? 'Explorateur des domaines Drive' : 'Drive domain explorer';
    const description = langue === 'fr'
      ? 'Filtre et trie les domaines réels de ton Index.'
      : 'Filter and sort actual domains from your Index.';
    const html = `
<div class="carte">
  <input id="q" type="search" placeholder="${langue === 'fr' ? 'Filtrer un domaine…' : 'Filter domain…'}" style="width:100%;" />
</div>
<div class="carte">
  <table><thead><tr><th>${langue === 'fr' ? 'Domaine' : 'Domain'}</th><th>${langue === 'fr' ? 'Documents' : 'Documents'}</th></tr></thead><tbody id="tb"></tbody></table>
</div>
<script>
(function(){
  var L=${jsonPourScript(domaines)}, q=document.getElementById('q'), tb=document.getElementById('tb');
  function rendre(){
    var f=(q.value||'').toLowerCase().trim();
    tb.textContent='';
    L.filter(function(x){return !f||x.domaine.toLowerCase().indexOf(f)>=0;}).forEach(function(x){
      var tr=document.createElement('tr');
      var td1=document.createElement('td'); td1.textContent=x.domaine;
      var td2=document.createElement('td'); td2.textContent=String(x.total);
      tr.appendChild(td1); tr.appendChild(td2); tb.appendChild(tr);
    });
  }
  q.addEventListener('input',rendre); rendre();
})();
</script>`;
    return { type: 'mini-app', titre, description, html: html.trim() };
  }

  const vue = construireVueSignauxCopilote(
    interpreterCartesCopilote(donnees.copiloteBrut),
    interpreterSignaux(donnees.signauxBrut),
    {},
    undefined,
    extraireExclusionsSignauxCopilote(donnees.copiloteBrut),
  );
  const elements = [
    ...vue.expirations.map((c) => ({
      type: 'expiration',
      titre: c.titre,
      domaine: c.chemin || c.domaine || '—',
      montant: Number(c.action.montant ?? 0) || 0,
      devise: String(c.action.devise ?? 'CAD'),
      echeance: String(c.action.dateExpiration ?? c.action.echeance ?? ''),
    })),
    ...vue.factures.map((c) => ({
      type: 'facture',
      titre: c.titre,
      domaine: c.chemin || c.domaine || '—',
      montant: Number(c.action.montant ?? 0) || 0,
      devise: String(c.action.devise ?? 'CAD'),
      echeance: String(c.action.echeance ?? ''),
    })),
    ...vue.argent.map((c) => ({
      type: 'argent',
      titre: c.titre,
      domaine: c.chemin || c.domaine || '—',
      montant: Number(c.action.montantTotal ?? c.action.montant ?? 0) || 0,
      devise: String(c.action.devise ?? 'CAD'),
      echeance: String(c.action.echeance ?? ''),
    })),
    ...vue.signauxRepli.map((s) => ({
      type: s.section === 'expiration' ? 'expiration' : 'argent',
      titre: s.titre,
      domaine: s.chemin || '—',
      montant: s.montant ?? 0,
      devise: s.devise,
      echeance: '',
    })),
  ];

  const titre = langue === 'fr'
    ? 'Explorateur factures, expirations & remboursements'
    : 'Bills, expirations & refunds explorer';
  const description = langue === 'fr'
    ? 'Filtre par catégorie, recherche par mot-clé et total en direct sur tes signaux réels.'
    : 'Filter by category, search by keyword, and see live totals from your actual signals.';
  const lib = langue === 'fr'
    ? {
        tous: 'Tous',
        exp: 'Expirations',
        fac: 'Factures',
        arg: 'À réclamer',
        rech: 'Filtrer…',
        total: 'Total affiché',
        elem: 'Élément',
        type: 'Catégorie',
        montant: 'Montant',
      }
    : {
        tous: 'All',
        exp: 'Expirations',
        fac: 'Bills',
        arg: 'To claim',
        rech: 'Filter…',
        total: 'Shown total',
        elem: 'Item',
        type: 'Category',
        montant: 'Amount',
      };

  const html = `
<div class="carte">
  <div class="filtres">
    <button type="button" class="f actif" data-f="tous">${lib.tous}</button>
    <button type="button" class="f" data-f="expiration">${lib.exp}</button>
    <button type="button" class="f" data-f="facture">${lib.fac}</button>
    <button type="button" class="f" data-f="argent">${lib.arg}</button>
  </div>
  <input id="q" type="search" placeholder="${lib.rech}" style="width:100%;margin-bottom:8px;" />
  <div><b>${lib.total} :</b> <span id="tot"></span></div>
</div>
<div class="carte">
  <table><thead><tr><th>${lib.elem}</th><th>${lib.type}</th><th>${lib.montant}</th></tr></thead><tbody id="tb"></tbody></table>
</div>
<script>
(function(){
  var L=${jsonPourScript(elements)}, loc=${jsonPourScript(locale)}, cat='tous';
  var q=document.getElementById('q'), tb=document.getElementById('tb'), tot=document.getElementById('tot');
  var btns=Array.prototype.slice.call(document.querySelectorAll('.f'));
  btns.forEach(function(b){b.addEventListener('click',function(){
    cat=b.getAttribute('data-f')||'tous';
    btns.forEach(function(x){x.classList.toggle('actif',x===b);});
    rendre();
  });});
  function rendre(){
    var f=(q.value||'').toLowerCase().trim(), sum=0;
    tb.textContent='';
    L.filter(function(x){
      if(cat!=='tous'&&x.type!==cat) return false;
      return !f||(x.titre+' '+x.domaine).toLowerCase().indexOf(f)>=0;
    }).forEach(function(x){
      sum+=Number(x.montant)||0;
      var tr=document.createElement('tr');
      var td1=document.createElement('td'); td1.textContent=x.titre;
      var td2=document.createElement('td'); td2.textContent=x.type;
      var td3=document.createElement('td'); td3.textContent=x.montant>0?(x.montant.toLocaleString(loc)+' '+x.devise):'—';
      tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3); tb.appendChild(tr);
    });
    tot.textContent=sum>0?sum.toFixed(2)+' CAD':'0';
  }
  q.addEventListener('input',rendre); rendre();
})();
</script>`;
  return { type: 'mini-app', titre, description, html: html.trim() };
}

function compterDomaines(donnees: DonneesAssistant): SerieGraphique[] {
  const courant = etatCourantIndex(donnees.index);
  const comptes = new Map<string, number>();
  for (const l of courant) {
    if (!fileIdDepuisCle(l.cle) || l.statut === 'corbeillé') continue;
    const dom = l.domaine.trim() || 'Non classé';
    comptes.set(dom, (comptes.get(dom) ?? 0) + 1);
  }
  return [...comptes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, valeur], idx) => ({
      label,
      valeur,
      ton: idx === 0 ? 'accent' : idx === 1 ? 'ok' : 'neutre',
    }));
}

function actionsSecuriseesPourVue(
  langue: Langue,
  vueSignaux: ReturnType<typeof construireVueSignauxCopilote>,
): ActionProposeeAssistant[] {
  const candidats: ActionProposeeAssistant[] = [];
  const carteSaine = (c: CarteCopilote): boolean =>
    !RE_INTERDIT_ACTION.test(norm(`${c.domaine} ${c.chemin} ${c.titre}`));

  const remb = vueSignaux.argent.find((c) => c.type === 'remboursement' && carteSaine(c));
  if (remb) {
    candidats.push({
      type: 'executer-carte',
      libelle: langue === 'fr' ? `Marquer réclamé : ${remb.titre}` : `Mark claimed: ${remb.titre}`,
      params: { id: remb.id, decision: 'reclame' },
    });
  } else {
    const prop = vueSignaux.propositions.find((c) => c.type === 'cascade' && carteSaine(c));
    if (prop) {
      candidats.push({
        type: 'executer-carte',
        libelle: langue === 'fr' ? `Regrouper : ${prop.titre}` : `Group: ${prop.titre}`,
        params: { id: prop.id, decision: 'executer' },
      });
    }
  }

  candidats.push({
    type: 'ouvrir-vue',
    libelle: langue === 'fr' ? 'Voir Documents' : 'Open Documents',
    params: { vue: 'documents' },
  });
  candidats.push({
    type: 'ouvrir-vue',
    libelle: langue === 'fr' ? 'Voir État' : 'Open Status',
    params: { vue: 'etat' },
  });
  return candidats.filter(validerActionAssistant).slice(0, 3);
}

/**
 * Détecte si une question est une demande analytique/visuelle/mini-app traitable
 * instantanément (< 5 ms) depuis les données déjà chargées dans `DonneesAssistant`.
 */
export function estRequeteAnalytiqueLocale(question: string): boolean {
  const q = norm(question);
  if (!q) return false;
  return /\b(dashboard|tableau de bord|mini[- ]?app|simulateur|simulator|graphique|graph|chart|anneau|donut|camembert|histogramme|tableau|table|repartition|distribution|statistiques|stats|bilan|synthese|overview)\b/.test(q)
    || /\b(factures? & expirations?|bills? & expirations?|argent a reclamer|money to claim)\b/.test(q);
}

function detecterIntention(q: string): IntentionAssistant {
  if (/\b(mini[- ]?app|miniapp|simulateur|simulator|calculateur|calculator|interactif|interactive)\b/.test(q)) {
    return 'mini-app';
  }
  if (/\b(dashboard|tableau de bord|bilan|vue globale|synthese|overview|summary)\b/.test(q)) {
    return 'dashboard';
  }
  if (/\b(graphique|graph|chart|courbe|anneau|donut|camembert|barres|histogramme|repartition|distribution|statistiques|stats|tendance)\b/.test(q)) {
    return 'graphique';
  }
  if (/\b(tableau|table|liste|factures\s*&\s*expirations|bills\s*&\s*expirations|argent a reclamer|money to claim|factures|bills|expirations|remboursements|refunds|garanties|couts|costs)\b/.test(q)) {
    return 'tableau';
  }
  return 'general';
}

function listerDonneesUtilisees(donnees: DonneesAssistant): string[] {
  const sources: string[] = [];
  if (donnees.index.length > 0) sources.push('Index');
  if (donnees.santeBrut.length > 0) sources.push('Santé');
  if (donnees.telemetrieBrut.length > 0) sources.push('Télémétrie');
  if (donnees.coutsBrut.length > 0) sources.push('Coûts');
  if ((donnees.copiloteBrut?.length ?? 0) > 0) sources.push('Copilote');
  if ((donnees.signauxBrut?.length ?? 0) > 0) sources.push('Signaux');
  return sources;
}

/**
 * Moteur analytique local instantané (< 5 ms) : génère réponse, visuel, actions sûres
 * et traçabilité uniquement à partir des vraies données `donnees`.
 */
export function repondreLocalementAssistant(
  question: string,
  donnees: DonneesAssistant,
  langue: Langue,
): ResultatLocalAssistant {
  const q = norm(question);
  const locale = langue === 'fr' ? 'fr-CA' : 'en-CA';
  const etat = syntheseEtat(donnees);
  const vueSignaux = construireVueSignauxCopilote(
    interpreterCartesCopilote(donnees.copiloteBrut),
    interpreterSignaux(donnees.signauxBrut),
    {},
    undefined,
    extraireExclusionsSignauxCopilote(donnees.copiloteBrut),
  );
  const regles = interpreterReglesCopilote(donnees.copiloteBrut);
  const intention = detecterIntention(q);
  const donneesUtilisees = listerDonneesUtilisees(donnees);
  const actions = actionsSecuriseesPourVue(langue, vueSignaux);

  const totalDocs = etat.fichiers.total;
  const pctClasse = totalDocs > 0 ? Math.round((etat.fichiers.classe / totalDocs) * 100) : 0;
  const cout = etat.quotasCouts.coutMoisDollars;
  const coutTxt = cout !== null ? `${cout.toFixed(2)} $` : '—';
  const totalAReclamer = vueSignaux.totauxAReclamer.length > 0
    ? vueSignaux.totauxAReclamer.map((x) => formaterMontantSignal(x.montant, x.devise, locale)).join(' + ')
    : '0 $';

  const seriesDomaines = compterDomaines(donnees);

  if (intention === 'mini-app') {
    const sujet: SujetMiniApp = /\b(factur\w*|bills?|expir\w*|argent|rembours\w*|money|refunds?|signal\w*)\b/.test(q)
      ? 'signaux'
      : /\b(domaines?|domains?|explor\w*)\b/.test(q)
        ? 'domaines'
        : 'budget';
    const visuel = genererMiniAppLocale(sujet, donnees, langue);
    const reponse = langue === 'fr'
      ? `Mini-app interactive prête (${visuel.titre}) avec tes données réelles.`
      : `Interactive mini-app ready (${visuel.titre}) using your live data.`;
    return { reponse, visuel, actions, donneesUtilisees, intention };
  }

  if (intention === 'dashboard') {
    const kpis: KpiDashboard[] = [
      {
        label: langue === 'fr' ? 'Documents classés' : 'Documents filed',
        valeur: totalDocs > 0 ? `${etat.fichiers.classe} / ${totalDocs}` : '0',
        detail: `${pctClasse} %`,
        ton: pctClasse >= 80 ? 'ok' : 'accent',
      },
      {
        label: langue === 'fr' ? 'Budget IA mois' : 'Monthly AI budget',
        valeur: `${coutTxt} / ${BUDGET_PLAFOND_DOLLARS} $`,
        detail: cout !== null ? `${Math.round((cout / BUDGET_PLAFOND_DOLLARS) * 100)} %` : '—',
        ton: cout !== null && cout >= BUDGET_PLAFOND_DOLLARS ? 'crit' : cout !== null && cout >= 8 ? 'attn' : 'ok',
      },
      {
        label: langue === 'fr' ? 'À revoir' : 'Needs review',
        valeur: String(etat.fileRevue.total),
        detail: langue === 'fr' ? `${etat.fichiers.aVerifier} doc(s) · ${etat.gmail.suspects} suspect(s)` : `${etat.fichiers.aVerifier} doc(s) · ${etat.gmail.suspects} suspicious`,
        ton: etat.fileRevue.total > 0 ? 'attn' : 'ok',
      },
      {
        label: langue === 'fr' ? 'À réclamer' : 'To claim',
        valeur: totalAReclamer,
        detail: langue === 'fr' ? `${regles.length} règle(s) · ${vueSignaux.expirations.length} échéance(s)` : `${regles.length} rule(s) · ${vueSignaux.expirations.length} deadline(s)`,
        ton: vueSignaux.totauxAReclamer.length > 0 ? 'ok' : 'neutre',
      },
    ];

    const lignesTableau: string[][] = [
      ...vueSignaux.expirations.slice(0, 3).map((c) => [c.titre, langue === 'fr' ? 'Expiration' : 'Expiration', c.domaine || '—']),
      ...vueSignaux.factures.slice(0, 3).map((c) => [c.titre, langue === 'fr' ? 'Facture' : 'Bill', c.domaine || '—']),
      ...vueSignaux.argent.slice(0, 3).map((c) => [c.titre, langue === 'fr' ? 'À réclamer' : 'To claim', c.domaine || '—']),
    ];

    const visuel: VisuelDashboard = {
      type: 'dashboard',
      titre: langue === 'fr' ? 'Tableau de bord DriveAI' : 'DriveAI Dashboard',
      sousTitre: langue === 'fr'
        ? `${totalDocs} document(s) vivants · ${etat.gmail.tries} fil(s) triés`
        : `${totalDocs} active document(s) · ${etat.gmail.tries} sorted thread(s)`,
      kpis,
      graphique: seriesDomaines.length > 0
        ? {
            titre: langue === 'fr' ? 'Documents par domaine' : 'Documents by domain',
            variante: 'barre',
            unite: 'docs',
            series: seriesDomaines,
          }
        : undefined,
      tableau: lignesTableau.length > 0
        ? {
            colonnes: langue === 'fr' ? ['Signal', 'Catégorie', 'Domaine'] : ['Signal', 'Category', 'Domain'],
            lignes: lignesTableau,
          }
        : undefined,
    };

    const reponse = langue === 'fr'
      ? `Synthèse en direct : ${etat.fichiers.classe} sur ${totalDocs} document(s) classés (${pctClasse} %), coût IA ${coutTxt}, ${etat.fileRevue.total} élément(s) à revoir et ${totalAReclamer} à réclamer.`
      : `Live summary: ${etat.fichiers.classe} of ${totalDocs} document(s) filed (${pctClasse}%), AI cost ${coutTxt}, ${etat.fileRevue.total} item(s) to review, and ${totalAReclamer} to claim.`;

    return { reponse, visuel, actions, donneesUtilisees, intention };
  }

  if (intention === 'graphique') {
    if (/\b(budget|couts?|costs?|gemini|ia|ai|postes?)\b/.test(q)) {
      const series = etat.quotasCouts.postes.length > 0
        ? etat.quotasCouts.postes.slice(0, 6).map((p, idx) => ({
            label: p.poste,
            valeur: Number(p.dollars.toFixed(2)),
            ton: (idx === 0 ? 'accent' : 'neutre') as TonVisuel,
          }))
        : [{ label: langue === 'fr' ? 'Coût IA mois' : 'Monthly AI cost', valeur: cout ?? 0, ton: 'accent' as TonVisuel }];
      const visuel: VisuelGraphique = {
        type: 'graphique',
        titre: langue === 'fr' ? 'Coûts LLM par poste' : 'LLM costs by operation',
        sousTitre: langue === 'fr' ? `Total mois : ${coutTxt} / ${BUDGET_PLAFOND_DOLLARS} $` : `Month total: ${coutTxt} / $${BUDGET_PLAFOND_DOLLARS}`,
        variante: 'barre-h',
        unite: '$',
        series,
      };
      return {
        reponse: langue === 'fr'
          ? `Coût IA du mois : ${coutTxt} sur un plafond de ${BUDGET_PLAFOND_DOLLARS} $ (${series.length} poste(s) relevé(s)).`
          : `Monthly AI cost: ${coutTxt} against a $${BUDGET_PLAFOND_DOLLARS} cap (${series.length} tracked operation(s)).`,
        visuel,
        actions,
        donneesUtilisees,
        intention,
      };
    }

    if (/\b(statuts?|status|etat|classement|anneau|donut|camembert)\b/.test(q)) {
      const series: SerieGraphique[] = [
        { label: langue === 'fr' ? 'Classés' : 'Filed', valeur: etat.fichiers.classe, ton: 'ok' as TonVisuel },
        { label: langue === 'fr' ? 'À trier' : 'To sort', valeur: etat.fichiers.aTrier, ton: 'accent' as TonVisuel },
        { label: langue === 'fr' ? 'À vérifier' : 'To check', valeur: etat.fichiers.aVerifier, ton: 'attn' as TonVisuel },
        { label: langue === 'fr' ? 'Manuels' : 'Manual', valeur: etat.fichiers.manuel, ton: 'neutre' as TonVisuel },
        { label: langue === 'fr' ? 'Erreurs' : 'Errors', valeur: etat.fichiers.quarantaineOuErreur, ton: 'crit' as TonVisuel },
      ].filter((s) => s.valeur > 0);
      const visuel: VisuelGraphique = {
        type: 'graphique',
        titre: langue === 'fr' ? 'Répartition des statuts Index' : 'Index status breakdown',
        sousTitre: langue === 'fr' ? `${totalDocs} document(s)` : `${totalDocs} document(s)`,
        variante: 'anneau',
        unite: 'docs',
        series: series.length > 0 ? series : [{ label: langue === 'fr' ? 'Aucun document' : 'No documents', valeur: 0, ton: 'neutre' }],
      };
      return {
        reponse: langue === 'fr'
          ? `Répartition sur ${totalDocs} document(s) : ${etat.fichiers.classe} classé(s), ${etat.fichiers.aTrier} à trier, ${etat.fichiers.aVerifier} à vérifier.`
          : `Breakdown across ${totalDocs} document(s): ${etat.fichiers.classe} filed, ${etat.fichiers.aTrier} to sort, ${etat.fichiers.aVerifier} to check.`,
        visuel,
        actions,
        donneesUtilisees,
        intention,
      };
    }

    const visuel: VisuelGraphique = {
      type: 'graphique',
      titre: langue === 'fr' ? 'Documents par domaine' : 'Documents by domain',
      sousTitre: langue === 'fr' ? `${totalDocs} document(s) vivants` : `${totalDocs} active document(s)`,
      variante: 'barre',
      unite: 'docs',
      series: seriesDomaines.length > 0
        ? seriesDomaines
        : [{ label: langue === 'fr' ? 'Aucun domaine' : 'No domain', valeur: 0, ton: 'neutre' }],
    };
    return {
      reponse: langue === 'fr'
        ? `Voici la répartition réelle de tes ${totalDocs} document(s) sur ${seriesDomaines.length} domaine(s).`
        : `Here is the live breakdown of your ${totalDocs} document(s) across ${seriesDomaines.length} domain(s).`,
      visuel,
      actions,
      donneesUtilisees,
      intention,
    };
  }

  if (intention === 'tableau') {
    if (/\b(couts?|costs?|budget|gemini|ia|ai)\b/.test(q) && !/\b(factur\w*|bills?|expir\w*|argent|rembours\w*)\b/.test(q)) {
      const lignes = etat.quotasCouts.postes.slice(0, 10).map((p) => [
        p.poste,
        String(p.appels ?? '—'),
        `${p.dollars.toFixed(2)} $`,
        `${Math.round(p.part)} %`,
      ]);
      const visuel: VisuelTableau = {
        type: 'tableau',
        titre: langue === 'fr' ? 'Détail des coûts LLM' : 'LLM cost breakdown',
        sousTitre: langue === 'fr' ? `Total mois : ${coutTxt}` : `Month total: ${coutTxt}`,
        colonnes: langue === 'fr' ? ['Poste', 'Appels', 'Coût', 'Part'] : ['Operation', 'Calls', 'Cost', 'Share'],
        lignes: lignes.length > 0 ? lignes : [[langue === 'fr' ? 'Aucun poste relevé' : 'No recorded costs', '0', coutTxt, '—']],
      };
      return {
        reponse: langue === 'fr'
          ? `Tableau des coûts IA relevés (${lignes.length} poste(s), total ${coutTxt}).`
          : `Recorded AI costs table (${lignes.length} operation(s), total ${coutTxt}).`,
        visuel,
        actions,
        donneesUtilisees,
        intention,
      };
    }

    const lignesSignaux: string[][] = [
      ...vueSignaux.expirations.map((c) => [
        c.titre,
        langue === 'fr' ? 'Expiration' : 'Expiration',
        c.domaine || '—',
        String(c.action.dateExpiration ?? c.action.echeance ?? '—'),
      ]),
      ...vueSignaux.factures.map((c) => [
        c.titre,
        langue === 'fr' ? 'Facture' : 'Bill',
        c.domaine || '—',
        c.action.montant ? formaterMontantSignal(Number(c.action.montant), String(c.action.devise ?? 'CAD'), locale) : '—',
      ]),
      ...vueSignaux.argent.map((c) => [
        c.titre,
        langue === 'fr' ? 'À réclamer' : 'To claim',
        c.domaine || '—',
        c.action.montantTotal ? formaterMontantSignal(Number(c.action.montantTotal), String(c.action.devise ?? 'CAD'), locale) : '—',
      ]),
      ...vueSignaux.signauxRepli.map((s) => [
        s.titre,
        langue === 'fr' ? (s.section === 'expiration' ? 'Expiration' : 'À réclamer') : (s.section === 'expiration' ? 'Expiration' : 'To claim'),
        s.chemin || '—',
        s.montant ? formaterMontantSignal(s.montant, s.devise, locale) : '—',
      ]),
    ];

    const visuel: VisuelTableau = {
      type: 'tableau',
      titre: langue === 'fr' ? 'Factures, expirations & argent à réclamer' : 'Bills, expirations & money to claim',
      sousTitre: langue === 'fr' ? `À réclamer : ${totalAReclamer}` : `To claim: ${totalAReclamer}`,
      colonnes: langue === 'fr' ? ['Élément', 'Catégorie', 'Domaine', 'Montant / Échéance'] : ['Item', 'Category', 'Domain', 'Amount / Due'],
      lignes: lignesSignaux.length > 0
        ? lignesSignaux
        : [[langue === 'fr' ? 'Aucun signal actif' : 'No active signals', '—', '—', '—']],
    };
    return {
      reponse: langue === 'fr'
        ? `${lignesSignaux.length} signal(aux) détecté(s) : ${vueSignaux.expirations.length} expiration(s), ${vueSignaux.factures.length} facture(s), total à réclamer ${totalAReclamer}.`
        : `${lignesSignaux.length} signal(s) found: ${vueSignaux.expirations.length} expiration(s), ${vueSignaux.factures.length} bill(s), total to claim ${totalAReclamer}.`,
      visuel,
      actions,
      donneesUtilisees,
      intention,
    };
  }

  // Requête générale / documentaire : réponse locale synthétique prête en secours
  const mots = q.split(/\s+/).filter((m) => m.length >= 3);
  const docsCorrespondants = mots.length > 0
    ? etatCourantIndex(donnees.index)
        .filter((l) => {
          const hay = norm(`${l.fichier} ${l.domaine} ${l.chemin}`);
          return mots.some((m) => hay.includes(m));
        })
        .slice(0, 5)
    : [];

  const reponse = docsCorrespondants.length > 0
    ? (langue === 'fr'
        ? `${docsCorrespondants.length} document(s) correspondant(s) dans ton Index : ${docsCorrespondants.map((d) => d.fichier).join(', ')}.`
        : `${docsCorrespondants.length} matching document(s) in your Index: ${docsCorrespondants.map((d) => d.fichier).join(', ')}.`)
    : (langue === 'fr'
        ? `État actuel : ${totalDocs} document(s) au catalogue (${pctClasse} % classés), coût IA ${coutTxt}, ${etat.fileRevue.total} élément(s) à revoir.`
        : `Current status: ${totalDocs} document(s) indexed (${pctClasse}% filed), AI cost ${coutTxt}, ${etat.fileRevue.total} item(s) to review.`);

  return {
    reponse,
    visuel: null,
    actions,
    donneesUtilisees,
    intention,
  };
}

function validerVisuel(visuel: unknown): VisuelAssistant | null {
  if (!visuel || typeof visuel !== 'object' || Array.isArray(visuel)) return null;
  const v = visuel as Record<string, unknown>;
  const type = v.type;
  const titre = typeof v.titre === 'string' ? v.titre.trim() : '';
  if (!titre) return null;

  if (type === 'graphique') {
    const varOk = v.variante === 'barre' || v.variante === 'barre-h' || v.variante === 'ligne' || v.variante === 'anneau';
    if (!varOk || !Array.isArray(v.series) || v.series.length === 0) return null;
    const series: SerieGraphique[] = v.series
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s) => ({
        label: String(s.label ?? '').trim() || '—',
        valeur: Number(s.valeur) || 0,
        ton: (['accent', 'ok', 'attn', 'crit', 'neutre'].includes(String(s.ton)) ? s.ton : undefined) as TonVisuel | undefined,
      }));
    if (series.length === 0) return null;
    return {
      type: 'graphique',
      titre,
      ...(typeof v.sousTitre === 'string' && v.sousTitre.trim() ? { sousTitre: v.sousTitre.trim() } : {}),
      variante: v.variante as VarianteGraphique,
      ...(typeof v.unite === 'string' && v.unite.trim() ? { unite: v.unite.trim() } : {}),
      series,
    };
  }

  if (type === 'tableau') {
    if (!Array.isArray(v.colonnes) || !Array.isArray(v.lignes)) return null;
    const colonnes = v.colonnes.map((c) => String(c ?? '').trim()).filter(Boolean);
    if (colonnes.length === 0) return null;
    const lignes = v.lignes
      .filter((l): l is unknown[] => Array.isArray(l))
      .map((l) => colonnes.map((_, i) => String(l[i] ?? '—')));
    return {
      type: 'tableau',
      titre,
      ...(typeof v.sousTitre === 'string' && v.sousTitre.trim() ? { sousTitre: v.sousTitre.trim() } : {}),
      colonnes,
      lignes,
    };
  }

  if (type === 'dashboard') {
    if (!Array.isArray(v.kpis) || v.kpis.length === 0) return null;
    const kpis: KpiDashboard[] = v.kpis
      .filter((k): k is Record<string, unknown> => Boolean(k && typeof k === 'object'))
      .map((k) => ({
        label: String(k.label ?? '').trim() || '—',
        valeur: String(k.valeur ?? '—'),
        ...(typeof k.detail === 'string' && k.detail.trim() ? { detail: k.detail.trim() } : {}),
        ton: (['accent', 'ok', 'attn', 'crit', 'neutre'].includes(String(k.ton)) ? k.ton : undefined) as TonVisuel | undefined,
      }));
    if (kpis.length === 0) return null;
    const g = v.graphique && typeof v.graphique === 'object'
      ? validerVisuel({ ...(v.graphique as Record<string, unknown>), type: 'graphique' })
      : null;
    const tObj = v.tableau && typeof v.tableau === 'object'
      ? validerVisuel({ ...(v.tableau as Record<string, unknown>), type: 'tableau', titre: 'table' })
      : null;
    return {
      type: 'dashboard',
      titre,
      ...(typeof v.sousTitre === 'string' && v.sousTitre.trim() ? { sousTitre: v.sousTitre.trim() } : {}),
      kpis,
      ...(g && g.type === 'graphique'
        ? { graphique: { titre: g.titre, variante: g.variante, ...(g.unite ? { unite: g.unite } : {}), series: g.series } }
        : {}),
      ...(tObj && tObj.type === 'tableau'
        ? { tableau: { colonnes: tObj.colonnes, lignes: tObj.lignes } }
        : {}),
    };
  }

  if (type === 'mini-app') {
    const html = typeof v.html === 'string' ? v.html.trim() : '';
    if (!html) return null;
    return {
      type: 'mini-app',
      titre,
      ...(typeof v.description === 'string' && v.description.trim() ? { description: v.description.trim() } : {}),
      html: html.slice(0, MINI_APP_MAX_CARS),
    };
  }

  return null;
}

export interface ReponseApiAssistant {
  ok: boolean;
  reponse?: string;
  llmUtilise?: boolean;
  modele?: string;
  sources?: SourceAssistant[];
  visuel?: VisuelAssistant | null;
  actions?: ActionProposeeAssistant[];
  erreur?: string;
}

/**
 * Fusionne la réponse du serveur (Gemini / local Apps Script) avec le moteur local :
 * valide les actions et visuels, filtre les liens Drive sûrs, et secourt en local si la réponse
 * distante échoue ou est vide.
 */
export function fusionnerReponseAssistant(
  question: string,
  donnees: DonneesAssistant,
  langue: Langue,
  repApi: ReponseApiAssistant | null,
): {
  texte: string;
  sourceMode: 'local' | 'ia';
  modele?: string;
  visuel: VisuelAssistant | null;
  sources: SourceAssistant[];
  actions: ActionProposeeAssistant[];
} {
  const local = repondreLocalementAssistant(question, donnees, langue);

  if (!repApi || !repApi.ok || !repApi.reponse?.trim()) {
    const docsLocaux: SourceAssistant[] = [];
    const mots = norm(question).split(/\s+/).filter((m) => m.length >= 3);
    if (mots.length > 0) {
      for (const l of etatCourantIndex(donnees.index)) {
        const u = urlDriveSure(lienDrivePourLigne(l));
        if (!u) continue;
        if (mots.some((m) => norm(`${l.fichier} ${l.chemin}`).includes(m))) {
          docsLocaux.push({ nom: l.fichier, lien: u, fileId: fileIdDepuisCle(l.cle) || undefined, chemin: l.chemin || undefined });
          if (docsLocaux.length >= 4) break;
        }
      }
    }
    return {
      texte: local.reponse,
      sourceMode: 'local',
      visuel: local.visuel,
      sources: docsLocaux,
      actions: local.actions,
    };
  }

  const visuelApi = validerVisuel(repApi.visuel);
  const actionsApi = Array.isArray(repApi.actions)
    ? repApi.actions.filter(validerActionAssistant)
    : [];
  const sourcesSures = (repApi.sources ?? []).filter((s) => Boolean(urlDriveSure(s.lien)));

  return {
    texte: repApi.reponse.trim(),
    sourceMode: repApi.llmUtilise ? 'ia' : 'local',
    modele: repApi.modele,
    visuel: visuelApi ?? local.visuel,
    sources: sourcesSures,
    actions: actionsApi.length > 0 ? actionsApi : local.actions,
  };
}
