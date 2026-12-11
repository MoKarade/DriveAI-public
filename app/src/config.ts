/**
 * config.ts — configuration de l'app, servie par le SERVEUR (C28-20, ADR-0021).
 *
 * « Zéro configuration client » : plus de écran de saisie, plus de variables VITE_*.
 * L'ID de la Sheet, l'URL et le secret de la web app vivent dans les variables d'environnement
 * Vercel (SPREADSHEET_ID / WEBAPP_URL / WEBAPP_SECRET) et sont délivrés par /api/config à une
 * session VALIDE — le cookie HttpOnly n'est posé par /api/callback qu'après le verrou d'identité
 * ALLOWED_EMAIL. Seule la partie NON secrète (`spreadsheetId`, `webappUrl`, `sentryDsn`) est
 * mise en cache en `sessionStorage` (`driveai.config.v1`) pour un démarrage instantané au F5,
 * avec revalidation silencieuse de `/api/config` en arrière-plan (détection 401/403).
 */

export interface ConfigApp {
  spreadsheetId: string;
  webappUrl: string;    // URL /exec de la web app Apps Script (« Vérifier maintenant »)
  webappSecret: string; // secret partagé (Script Property DriveAI_WEBAPP_SECRET)
  sentryDsn?: string;   // DSN Sentry (variable Vercel SENTRY_DSN), absent = Sentry éteint
}

interface ConfigCachee {
  spreadsheetId: string;
  webappUrl: string;
  sentryDsn?: string;
}

const CLE_CONFIG_SESSION = 'driveai.config.v1';

// Mode E2E mock (même variable que google.ts) : aucun fetch /api/* en CI, config factice.
const MODE_MOCK = import.meta.env.VITE_E2E_MOCK === 'true';
const CONFIG_MOCK: ConfigApp = { spreadsheetId: 'mock-spreadsheet-id', webappUrl: '', webappSecret: '' };

function lireConfigSession(): ConfigApp | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const brut = sessionStorage.getItem(CLE_CONFIG_SESSION);
    if (!brut) return null;
    const corps = JSON.parse(brut) as Partial<ConfigCachee>;
    if (!corps || typeof corps.spreadsheetId !== 'string' || !corps.spreadsheetId) return null;
    return {
      spreadsheetId: corps.spreadsheetId,
      webappUrl: typeof corps.webappUrl === 'string' ? corps.webappUrl : '',
      webappSecret: '',
      ...(typeof corps.sentryDsn === 'string' && corps.sentryDsn ? { sentryDsn: corps.sentryDsn } : {}),
    };
  } catch {
    return null;
  }
}

function ecrireConfigSession(cfg: ConfigApp | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (cfg === null) {
      sessionStorage.removeItem(CLE_CONFIG_SESSION);
      return;
    }
    const cache: ConfigCachee = {
      spreadsheetId: cfg.spreadsheetId,
      webappUrl: cfg.webappUrl,
      ...(cfg.sentryDsn ? { sentryDsn: cfg.sentryDsn } : {}),
    };
    sessionStorage.setItem(CLE_CONFIG_SESSION, JSON.stringify(cache));
  } catch {
    /* stockage indisponible : repli mémoire seul */
  }
}

// Hydratation instantanée depuis sessionStorage au F5 (sans secret ni jeton), revalidée en silence.
let configMemoire: ConfigApp | null = lireConfigSession();
let configValideeReseau = false;
let revalidationEnCours: Promise<void> | null = null;

function viderCacheConfigInterne(): void {
  configMemoire = null;
  configValideeReseau = false;
  revalidationEnCours = null;
  ecrireConfigSession(null);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('driveai:deconnexion', viderCacheConfigInterne);
}

/**
 * Config courante — disponible UNIQUEMENT après `chargerConfigServeur()` (séquencée par
 * App.tsx avant d'afficher les vues) ou hydratation depuis `sessionStorage`.
 */
export function lireConfig(): ConfigApp {
  if (MODE_MOCK) return CONFIG_MOCK;
  if (!configMemoire) throw new Error('Configuration non chargée — connexion requise');
  return configMemoire;
}

function normaliserConfig(corps: Partial<ConfigApp> & { ok?: boolean; firestoreDatabaseId?: string }): ConfigApp | null {
  if (corps.spreadsheetId) {
    return {
      spreadsheetId: corps.spreadsheetId,
      webappUrl: corps.webappUrl ?? '',
      webappSecret: corps.webappSecret ?? '',
      ...(corps.sentryDsn ? { sentryDsn: corps.sentryDsn } : {}),
    };
  }
  if (corps.ok === true && corps.firestoreDatabaseId) {
    return {
      spreadsheetId: `firestore:${corps.firestoreDatabaseId}`,
      webappUrl: corps.webappUrl ?? '',
      webappSecret: corps.webappSecret ?? '',
      ...(corps.sentryDsn ? { sentryDsn: corps.sentryDsn } : {}),
    };
  }
  return null;
}

function lancerRevalidationArrierePlan(): void {
  if (revalidationEnCours) return;
  revalidationEnCours = (async () => {
    try {
      const rep = await fetch('/api/config');
      if (rep.status === 401 || rep.status === 403) {
        viderCacheConfigInterne();
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new Event('driveai:config-revoquee'));
        }
        return;
      }
      if (!rep.ok) return;
      const cfg = normaliserConfig((await rep.json()) as Partial<ConfigApp>);
      if (!cfg) return;
      configMemoire = cfg;
      configValideeReseau = true;
      ecrireConfigSession(cfg);
    } catch {
      /* erreur réseau transitoire : ne pas invalider la session cachée */
    } finally {
      revalidationEnCours = null;
    }
  })();
}

/**
 * Charge la config depuis /api/config (session prouvée par le cookie HttpOnly, envoyé
 * automatiquement en même-site). Si la config non-secrète est déjà hydratée depuis `sessionStorage`,
 * retourne `true` immédiatement et revalide `/api/config` en arrière-plan (détection 401/403).
 */
export async function chargerConfigServeur(): Promise<boolean> {
  if (MODE_MOCK) return true;
  if (configMemoire) {
    if (!configValideeReseau) lancerRevalidationArrierePlan();
    return true;
  }
  try {
    const rep = await fetch('/api/config');
    if (!rep.ok) return false;
    const cfg = normaliserConfig((await rep.json()) as Partial<ConfigApp>);
    if (!cfg) return false;
    configMemoire = cfg;
    configValideeReseau = true;
    ecrireConfigSession(cfg);
    return true;
  } catch {
    return false; // réseau coupé : même traitement que « pas de session »
  }
}
