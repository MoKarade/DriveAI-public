/**
 * firebaseClient.ts — Initialisation Firebase unifiée (`ecosystem-hubperso`),
 * Firebase Auth SSO (verrou OWNER_UID + emailVerified), App Check et base nommée `driveai`.
 */
import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

export interface FirebaseDriveAIConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  firestoreDbId: string;
  ownerUid: string;
  recaptchaSiteKey: string;
}

export function lireFirebaseEnv(): FirebaseDriveAIConfig {
  return {
    apiKey: String(import.meta.env.VITE_FIREBASE_API_KEY ?? '').trim(),
    authDomain: String(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '').trim(),
    projectId: String(import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '').trim(),
    appId: String(import.meta.env.VITE_FIREBASE_APP_ID ?? '').trim(),
    firestoreDbId: String(import.meta.env.VITE_FIRESTORE_DB_ID || 'driveai').trim(),
    ownerUid: String(import.meta.env.VITE_OWNER_UID ?? '').trim(),
    recaptchaSiteKey: String(import.meta.env.VITE_RECAPTCHA_SITE_KEY ?? '').trim(),
  };
}

export function firebaseEstConfigure(cfg: FirebaseDriveAIConfig = lireFirebaseEnv()): boolean {
  return Boolean(cfg.apiKey && cfg.projectId && cfg.appId);
}

export interface FirebaseBundle {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  appCheck: AppCheck | null;
  config: FirebaseDriveAIConfig;
}

let cachedBundle: FirebaseBundle | null = null;

export function obtenirFirebaseBundle(overrideCfg?: FirebaseDriveAIConfig): FirebaseBundle | null {
  if (cachedBundle) return cachedBundle;
  const cfg = overrideCfg ?? lireFirebaseEnv();
  if (!firebaseEstConfigure(cfg)) return null;

  const app = getApps().length > 0
    ? getApp()
    : initializeApp({
      apiKey: cfg.apiKey,
      authDomain: cfg.authDomain || `${cfg.projectId}.firebaseapp.com`,
      projectId: cfg.projectId,
      appId: cfg.appId,
    });

  const auth = getAuth(app);
  void setPersistence(auth, browserLocalPersistence).catch(() => {});
  void getRedirectResult(auth).catch(() => {});
  const db = getFirestore(app, cfg.firestoreDbId || 'driveai');

  let appCheck: AppCheck | null = null;
  if (cfg.recaptchaSiteKey && typeof window !== 'undefined') {
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(cfg.recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }

  cachedBundle = { app, auth, db, appCheck, config: cfg };
  return cachedBundle;
}

export function utilisateurEstProprietaire(user: Pick<User, 'uid' | 'emailVerified'> | null, ownerUid?: string): boolean {
  if (!user || !user.emailVerified) return false;
  const expected = String(ownerUid ?? lireFirebaseEnv().ownerUid).trim();
  return !expected || user.uid === expected;
}

const CODES_REPLI_REDIRECT = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
  'auth/web-storage-unsupported',
]);

export async function connecterFirebaseGoogle(): Promise<{
  idToken: string;
  oauthAccessToken: string | null;
  uid: string;
}> {
  const bundle = obtenirFirebaseBundle();
  if (!bundle) throw new Error('Firebase non configuré');

  await setPersistence(bundle.auth, browserLocalPersistence).catch(() => {});
  const provider = new GoogleAuthProvider();

  let cred;
  try {
    cred = await signInWithPopup(bundle.auth, provider);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? '';
    if (CODES_REPLI_REDIRECT.has(code)) {
      await signInWithRedirect(bundle.auth, provider);
      return { idToken: '', oauthAccessToken: null, uid: '' };
    }
    throw err;
  }

  if (!utilisateurEstProprietaire(cred.user, bundle.config.ownerUid)) {
    await signOut(bundle.auth);
    throw new Error('Compte refusé : propriétaire non vérifié');
  }
  const oauthCred = GoogleAuthProvider.credentialFromResult(cred);
  const idToken = await cred.user.getIdToken();
  return {
    idToken,
    oauthAccessToken: oauthCred?.accessToken ?? null,
    uid: cred.user.uid,
  };
}

export async function obtenirJetonFirebaseId(forceRefresh = false): Promise<string | null> {
  const bundle = obtenirFirebaseBundle();
  const user = bundle?.auth.currentUser;
  if (!user || !utilisateurEstProprietaire(user, bundle.config.ownerUid)) return null;
  return user.getIdToken(forceRefresh);
}

export async function deconnecterFirebase(): Promise<void> {
  const bundle = obtenirFirebaseBundle();
  if (bundle) {
    await signOut(bundle.auth);
  }
}

export function ecouterAuthFirebase(onChange: (user: User | null, autorise: boolean) => void): () => void {
  const bundle = obtenirFirebaseBundle();
  if (!bundle) return () => {};
  return onAuthStateChanged(bundle.auth, (user) => {
    onChange(user, utilisateurEstProprietaire(user, bundle.config.ownerUid));
  });
}
