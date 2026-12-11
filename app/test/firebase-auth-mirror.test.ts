// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import {
  interpreterActions,
  interpreterCoutsResume,
  interpreterProgression,
  interpreterSante,
  interpreterTelemetrie,
} from '../src/etat';
import {
  interpreterCartesCopilote,
  interpreterEntites,
  interpreterLiens,
  interpreterSignaux,
} from '../src/copilote';

const mocks = vi.hoisted(() => {
  const scopesAjoutes: string[] = [];
  class MockGoogleAuthProvider {
    addScope(scope: string) {
      scopesAjoutes.push(scope);
    }
    static credentialFromResult(cred: { _oauth?: { accessToken?: string } }) {
      return cred?._oauth ?? null;
    }
  }
  return {
    scopesAjoutes,
    MockGoogleAuthProvider,
    browserLocalPersistence: { type: 'LOCAL' },
    setPersistence: vi.fn(async () => {}),
    getRedirectResult: vi.fn(async () => null),
    signInWithPopup: vi.fn(),
    signInWithRedirect: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    onAuthStateChanged: vi.fn(),
    getAuth: vi.fn(() => ({ currentUser: null as unknown })),
    getApps: vi.fn(() => []),
    initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
    getApp: vi.fn(() => ({ name: '[DEFAULT]' })),
    getFirestore: vi.fn(() => ({ type: 'firestore-mock' })),
    doc: vi.fn((_db: unknown, ...segs: string[]) => ({ kind: 'doc', path: segs.join('/') })),
    collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', path: name })),
    getDoc: vi.fn(),
    getDocs: vi.fn(),
    onSnapshot: vi.fn(() => () => {}),
    setDoc: vi.fn(async () => {}),
    updateDoc: vi.fn(async () => {}),
  };
});

vi.mock('firebase/app', () => ({
  getApp: mocks.getApp,
  getApps: mocks.getApps,
  initializeApp: mocks.initializeApp,
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: vi.fn(() => null),
  ReCaptchaEnterpriseProvider: class {},
}));

vi.mock('firebase/auth', () => ({
  browserLocalPersistence: mocks.browserLocalPersistence,
  getAuth: mocks.getAuth,
  getRedirectResult: mocks.getRedirectResult,
  GoogleAuthProvider: mocks.MockGoogleAuthProvider,
  onAuthStateChanged: mocks.onAuthStateChanged,
  setPersistence: mocks.setPersistence,
  signInWithPopup: mocks.signInWithPopup,
  signInWithRedirect: mocks.signInWithRedirect,
  signOut: mocks.signOut,
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: mocks.getFirestore,
  collection: mocks.collection,
  doc: mocks.doc,
  getDoc: mocks.getDoc,
  getDocs: mocks.getDocs,
  onSnapshot: mocks.onSnapshot,
  setDoc: mocks.setDoc,
  updateDoc: mocks.updateDoc,
}));

function creerReponseJson(corps: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => corps,
    text: async () => JSON.stringify(corps),
  } as unknown as Response;
}

describe('Firebase SSO persistant, scopes minimaux et miroir Firestore', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
    mocks.scopesAjoutes.length = 0;
    mocks.setPersistence.mockClear();
    mocks.getRedirectResult.mockClear();
    mocks.signInWithPopup.mockReset();
    mocks.signInWithRedirect.mockReset().mockResolvedValue(undefined);
    mocks.signOut.mockReset().mockResolvedValue(undefined);
    mocks.onAuthStateChanged.mockReset();
    mocks.getAuth.mockReturnValue({ currentUser: null });
    mocks.getDoc.mockReset();
    mocks.getDocs.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('obtenirFirebaseBundle configure browserLocalPersistence + getRedirectResult et connecterFirebaseGoogle ne demande aucun scope Drive/Sheets', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'cle-fictive-test');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'projet-test');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:000:web:abc');
    vi.stubEnv('VITE_OWNER_UID', 'uid_proprio_test');

    mocks.signInWithPopup.mockResolvedValue({
      user: {
        uid: 'uid_proprio_test',
        emailVerified: true,
        getIdToken: async () => 'id-token-test',
      },
    });

    const { obtenirFirebaseBundle, connecterFirebaseGoogle } = await import('../src/services/firebaseClient');
    const bundle = obtenirFirebaseBundle();
    expect(bundle).not.toBeNull();
    expect(mocks.setPersistence).toHaveBeenCalledWith(bundle!.auth, mocks.browserLocalPersistence);
    expect(mocks.getRedirectResult).toHaveBeenCalledWith(bundle!.auth);

    const res = await connecterFirebaseGoogle();
    expect(res.uid).toBe('uid_proprio_test');
    expect(res.idToken).toBe('id-token-test');
    expect(mocks.scopesAjoutes).toEqual([]);
  });

  it('connecterFirebaseGoogle bascule vers signInWithRedirect si la popup est bloquée et refuse un autre compte', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'cle-fictive-test');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'projet-test');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:000:web:abc');
    vi.stubEnv('VITE_OWNER_UID', 'uid_proprio_test');

    const { connecterFirebaseGoogle } = await import('../src/services/firebaseClient');

    for (const code of [
      'auth/popup-blocked',
      'auth/operation-not-supported-in-this-environment',
      'auth/web-storage-unsupported',
    ]) {
      mocks.signInWithRedirect.mockClear();
      mocks.signInWithPopup.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      await connecterFirebaseGoogle();
      expect(mocks.signInWithRedirect).toHaveBeenCalledTimes(1);
    }

    mocks.signInWithPopup.mockResolvedValueOnce({
      user: {
        uid: 'autre_uid',
        emailVerified: true,
        getIdToken: async () => 'jwt-autre',
      },
    });
    await expect(connecterFirebaseGoogle()).rejects.toThrow(/Compte refusé/);
    expect(mocks.signOut).toHaveBeenCalled();
  });

  it('lirePlagesDepuisMiroirFirestore mappe les collections Firestore vers les tables attendues par etat.ts et copilote.ts', async () => {
    const engineDoc = {
      sante: ['Dernier passage OK : 2026-12-11 12:00', 'Compte LLM : actif'],
      reglages: [{ cle: 'TICK_MINUTES', valeur: '10' }],
      telemetrie: [
        { cle: 'llm_cout_mois', valeur: '4.25', detail: 'Frein campagnes à 10 $' },
        { cle: 'suivi_doc_classe', valeur: '42', detail: '' },
      ],
      couts: [
        { operation: 'TOTAL LLM 2026-12', appels: 120, dollars: 4.25 },
        { operation: 'intake-gmail', appels: 80, dollars: 3.4 },
      ],
      progression: [
        { operation: 'migration', statut: 'Migration taxonomie', restant: 15, estimation: '40' },
      ],
    };

    const collections: Record<string, Array<{ id: string; data: () => Record<string, unknown> }>> = {
      copilote: [
        {
          id: 'cop_1',
          data: () => ({
            cardId: 'cop_1',
            title: 'Hausse facture Exemple +15 %',
            domain: '02 · Finances',
            kind: 'facture-hausse',
            status: 'pending',
            priority: 4,
            targetFileId: 'f_10',
            metadata: { sanctuaire: false, chemin: '02 · Finances/2026', haussePct: 15 },
            createdAt: '2026-12-11T10:00:00Z',
            updatedAt: '2026-12-11T10:00:00Z',
          }),
        },
      ],
      signaux: [
        {
          id: 'sig_f_10',
          data: () => ({
            fileId: 'f_10',
            categorie: 'facture',
            fournisseur: 'Fournisseur Exemple',
            domaine: '02 · Finances',
            chemin: '02 · Finances/2026',
            dateDoc: '2026-12-01',
            dateExpiration: '',
            montant: 89.5,
            devise: 'CAD',
            finGarantie: '',
            delaiRetour: '',
            statutReclamation: 'a-reclamer',
          }),
        },
      ],
      entites: [
        {
          id: 'ent_1',
          data: () => ({
            nom: '12 rue Exemple',
            domaine: '03 · Logement & véhicule',
            categorie: 'Logement',
            type: 'Logement',
            statut: 'validee',
            dossierId: 'dos_log_1',
            vuCount: 5,
            createdAt: '2026-11-01',
          }),
        },
      ],
      actions: [
        {
          id: 'act_act-demo0001',
          data: () => ({
            id: 'act_act-demo0001',
            actionType: 'drive-deplacer',
            targetId: 'f_10',
            status: 'done',
            payload: { sanctuaire: false, horodatage: '2026-12-11 11:00:00' },
          }),
        },
      ],
      liens: [
        {
          id: 'lnk_1',
          data: () => ({
            sourceId: 'th_1',
            targetId: 'f_10',
            label: '2026-12-01_Facture_Exemple.pdf',
            domaine: '02 · Finances',
            createdAt: '2026-12-11T09:00:00Z',
          }),
        },
      ],
    };

    mocks.getDoc.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'state/engine') return { exists: () => true, data: () => engineDoc };
      return { exists: () => false, data: () => ({}) };
    });
    mocks.getDocs.mockImplementation(async (ref: { path: string }) => ({
      docs: collections[ref.path] ?? [],
    }));

    const { lirePlagesDepuisMiroirFirestore } = await import('../src/services/firestoreMirror');
    const plages = await lirePlagesDepuisMiroirFirestore(
      [
        { onglet: 'Santé', plage: 'A2:A' },
        { onglet: 'Réglages', plage: 'A2:B2' },
        { onglet: 'Télémétrie', plage: 'A2:D' },
        { onglet: 'Coûts', plage: 'A2:D40' },
        { onglet: 'Progression', plage: 'A2:D' },
        { onglet: 'Copilote', plage: 'A2:J' },
        { onglet: 'Signaux', plage: 'A2:L' },
        { onglet: 'Entités', plage: 'A2:I' },
        { onglet: 'Actions', plage: 'A2:H' },
        { onglet: 'Liens', plage: 'A2:H' },
        { onglet: 'Index', plage: 'A2:H' },
        { onglet: 'Journal', plage: 'A2:D' },
        { onglet: 'Réorg', plage: 'A2:H' },
      ],
      {} as never,
    );

    expect(interpreterSante(plages['Santé!A2:A']).compteLlm.statut).toBe('actif');
    expect(plages['Réglages!A2:B2']).toEqual([['TICK_MINUTES', '10']]);

    const tele = interpreterTelemetrie(plages['Télémétrie!A2:D']);
    expect(tele.coutDollars).toBe(4.25);
    expect(tele.freinDollars).toBe(10);
    expect(tele.suiviClassements?.docClasse).toBe(42);

    const couts = interpreterCoutsResume(plages['Coûts!A2:D40']);
    expect(couts.total?.dollars).toBe(4.25);
    expect(couts.postes[0].part).toBe(80);

    const prog = interpreterProgression(plages['Progression!A2:D']);
    expect(prog[0].cle).toBe('migration');
    expect(prog[0].operation).toBe('Migration taxonomie');

    const cartes = interpreterCartesCopilote(plages['Copilote!A2:J']);
    expect(cartes).toHaveLength(1);
    expect(cartes[0].statut).toBe('proposé');
    expect(cartes[0].action.fileId).toBe('f_10');

    const sigs = interpreterSignaux(plages['Signaux!A2:L']);
    expect(sigs[0].montant).toBe(89.5);
    expect(sigs[0].statutReclamation).toBe('a-reclamer');

    const ents = interpreterEntites(plages['Entités!A2:I']);
    expect(ents[0].statut).toBe('validée');

    const acts = interpreterActions(plages['Actions!A2:H']);
    expect(acts).toHaveLength(1);
    expect(acts[0].id).toBe('act-demo0001');
    expect(acts[0].statut).toBe('appliqué');

    const liens = interpreterLiens(plages['Liens!A2:H']);
    expect(liens[0].threadId).toBe('th_1');
    expect(liens[0].fileId).toBe('f_10');

    expect(plages['Index!A2:H']).toEqual([]);
    expect(plages['Journal!A2:D']).toEqual([]);
    expect(plages['Réorg!A2:H']).toEqual([]);
  });

  it('google.ts en mode firestore: lit toutes les plages via firestoreMirror sans appeler sheets.googleapis.com', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'cle-fictive-test');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'projet-test');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:000:web:abc');
    vi.stubEnv('VITE_OWNER_UID', 'uid_proprio_test');

    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/config') {
        return creerReponseJson({ ok: true, firestoreDatabaseId: 'driveai' });
      }
      throw new Error(`Appel réseau inattendu: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    mocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        sante: ['Dernier passage OK : 2026-12-11 12:00'],
        reglages: [{ cle: 'TICK_MINUTES', valeur: '5' }],
        telemetrie: [],
        couts: [],
        progression: [{ operation: 'tri-gmail', statut: 'Tri Gmail', restant: 3, estimation: '10' }],
      }),
    });
    mocks.getDocs.mockResolvedValue({ docs: [] });

    const { chargerConfigServeur } = await import('../src/config');
    expect(await chargerConfigServeur()).toBe(true);

    const google = await import('../src/google');
    expect(google.estModeMiroirFirestore()).toBe(true);

    const lot = await google.lirePlagesEnLot([
      { onglet: 'Santé', plage: 'A2:A' },
      { onglet: 'Index', plage: 'A2:H' },
    ]);
    expect(lot['Santé!A2:A']).toEqual([['Dernier passage OK : 2026-12-11 12:00']]);
    expect(lot['Index!A2:H']).toEqual([]);

    const sante = await google.lirePlage('Santé', 'A2:A');
    expect(sante).toEqual([['Dernier passage OK : 2026-12-11 12:00']]);

    const prog = await google.lireProgressionLive();
    expect(prog).toEqual([['tri-gmail', 'Tri Gmail', '3', '10']]);

    // Seul /api/config a été appelé, jamais sheets.googleapis.com
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/config');

    google.seDeconnecter();
    expect(mocks.signOut).toHaveBeenCalled();
  });

  it('App.tsx bloque l’ouverture tant que onAuthStateChanged n’a pas confirmé OWNER_UID + emailVerified', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'cle-fictive-test');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'projet-test');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:000:web:abc');
    vi.stubEnv('VITE_OWNER_UID', 'uid_proprio_test');

    // Même avec un cache sessionStorage résiduel, la coquille ne doit pas s'ouvrir avant Firebase Auth.
    sessionStorage.setItem('driveai.jeton', 'vieux-jeton');
    sessionStorage.setItem('driveai.config.v1', JSON.stringify({ spreadsheetId: 'firestore:driveai', webappUrl: '' }));

    let authCb: ((u: unknown) => void) | null = null;
    const authObj = { currentUser: null as unknown };
    mocks.getAuth.mockReturnValue(authObj);
    mocks.onAuthStateChanged.mockImplementation((_auth: unknown, cb: (u: unknown) => void) => {
      authCb = cb;
      return () => {};
    });

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/config') return creerReponseJson({ ok: true, firestoreDatabaseId: 'driveai' });
      return creerReponseJson({}, 404);
    }));
    mocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ sante: ['Dernier passage OK : 2026-12-11 12:00'], reglages: [], telemetrie: [], couts: [], progression: [] }),
    });
    mocks.getDocs.mockResolvedValue({ docs: [] });

    const { App } = await import('../src/App');
    const { container } = render(createElement(App));

    // 1. Avant onAuthStateChanged : écran "Vérification de session…", ni bouton connexion ni coquille.
    expect(screen.getByText('Vérification de session…')).toBeDefined();
    expect(screen.queryByRole('button', { name: /Se connecter/ })).toBeNull();
    expect(container.querySelector('.accueil')).toBeNull();

    // 2. Compte non autorisé : session purgée, écran de connexion avec erreur d'accès refusé.
    await act(async () => {
      authCb?.({ uid: 'intrus', emailVerified: true, getIdToken: async () => 'x' });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Se connecter avec Google' })).toBeDefined();
    });
    expect(screen.getByText(/ce compte Google n’est pas autorisé/)).toBeDefined();
    expect(container.querySelector('.accueil')).toBeNull();

    // 3. Propriétaire vérifié : hydratation du jeton + config + ouverture de l'app.
    const proprio = { uid: 'uid_proprio_test', emailVerified: true, getIdToken: async () => 'jwt-proprio-valide' };
    authObj.currentUser = proprio;
    await act(async () => {
      authCb?.(proprio);
    });
    await waitFor(() => {
      expect(container.querySelector('.accueil')).not.toBeNull();
    });
  });

  it('google.ts en mode firestore: route Drive (lister, rechercher, lire, ariane, créer, déplacer) et Réglages/Important via /api/engine/action sans appel direct Google API', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'cle-fictive-test');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'projet-test');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:000:web:abc');
    vi.stubEnv('VITE_OWNER_UID', 'uid_proprio_test');

    const getIdTokenMock = vi.fn(async (force?: boolean) => (force ? 'jwt-rafraichi' : 'jwt-initial'));
    mocks.getAuth.mockReturnValue({
      currentUser: {
        uid: 'uid_proprio_test',
        emailVerified: true,
        getIdToken: getIdTokenMock,
      },
    });

    const appelsRelais: Array<{ action: string; payload: Record<string, unknown>; auth: string }> = [];
    let premierLister = true;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/config') {
        return creerReponseJson({ ok: true, firestoreDatabaseId: 'driveai', bridgeConfigured: true });
      }
      if (url === '/api/engine/action') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action: string; payload: Record<string, unknown> };
        const headers = (init?.headers ?? {}) as Record<string, string>;
        appelsRelais.push({ action: body.action, payload: body.payload, auth: headers.Authorization ?? '' });

        // Vérifie aussi le retry automatique sur 401 avec force-refresh Firebase ID Token
        if (body.action === 'drive-lister' && premierLister) {
          premierLister = false;
          return creerReponseJson({ ok: false, error: 'Unauthorized' }, 401);
        }
        if (body.action === 'drive-lister') {
          return creerReponseJson({
            ok: true,
            rootId: 'ROOT_REEL_01',
            elements: [
              { id: 'DIR_FIN_01', name: '02 · Finances', mimeType: 'application/vnd.google-apps.folder', parents: ['ROOT_REEL_01'] },
            ],
          });
        }
        if (body.action === 'drive-rechercher') {
          return creerReponseJson({
            ok: true,
            elements: [{ id: 'F_01', name: '2026-12_Facture.pdf', mimeType: 'application/pdf', parents: ['DIR_FIN_01'] }],
            tronque: false,
          });
        }
        if (body.action === 'drive-lire') {
          if (body.payload.fileId === 'DIR_SOUS_01') {
            return creerReponseJson({
              ok: true,
              fichier: { id: 'DIR_SOUS_01', name: 'Hydro', mimeType: 'application/vnd.google-apps.folder', parents: ['DIR_FIN_01'] },
            });
          }
          return creerReponseJson({
            ok: true,
            fichier: { id: 'DIR_FIN_01', name: '02 · Finances', mimeType: 'application/vnd.google-apps.folder', parents: ['ROOT_REEL_01'] },
          });
        }
        if (body.action === 'drive-creer-dossier') {
          return creerReponseJson({
            ok: true,
            dossier: { id: 'DIR_CREE_01', name: String(body.payload.nom), mimeType: 'application/vnd.google-apps.folder', parents: [String(body.payload.parentId)] },
          });
        }
        if (body.action === 'drive-deplacer') {
          return creerReponseJson({ ok: true, deplace: true });
        }
        if (body.action === 'reglage-tick') {
          return creerReponseJson({ ok: true, minutes: String(body.payload.minutes) });
        }
        if (body.action === 'marquer-important-fait') {
          return creerReponseJson({ ok: true });
        }
      }
      throw new Error(`Appel direct interdit en mode SSO Firebase : ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { chargerConfigServeur } = await import('../src/config');
    expect(await chargerConfigServeur()).toBe(true);

    const google = await import('../src/google');
    const page = await google.listerEnfants('root');
    expect(page.elements[0].name).toBe('02 · Finances');
    expect(getIdTokenMock).toHaveBeenCalledWith(true);

    const rech = await google.rechercherDrive('Facture');
    expect(rech.elements).toHaveLength(1);

    const ariane = await google.resoudreCheminDossier('DIR_SOUS_01');
    expect(ariane.etapes.map((e) => e.nom)).toEqual(['Mon Drive', '02 · Finances', 'Hydro']);

    const cree = await google.creerDossier('Archives 2026', 'DIR_FIN_01');
    expect(cree.id).toBe('DIR_CREE_01');

    const dep = await google.deplacerFichierManuel({ fileId: 'F_01', nouveauParent: 'DIR_CREE_01', nomCible: 'Archives 2026' });
    expect(dep).toBe(true);

    await google.ecrireCellule('Réglages', 'A2', 'TICK_MINUTES');
    await google.ecrireCellule('Réglages', 'B2', '10');
    await google.ajouterLigne('Index', ['important|m_01', '2026-12-11 16:00', 'Avis impôt', '', '', 'important-fait', '', '']);

    // Aucun appel vers googleapis.com/drive ou sheets.googleapis.com
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('googleapis.com'))).toBe(false);
    expect(appelsRelais.map((a) => a.action)).toEqual([
      'drive-lister',
      'drive-lister',
      'drive-rechercher',
      'drive-lire',
      'drive-creer-dossier',
      'drive-deplacer',
      'reglage-tick',
      'marquer-important-fait',
    ]);
  });
});
