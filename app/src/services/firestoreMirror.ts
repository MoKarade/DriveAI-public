/**
 * firestoreMirror.ts — Abonnements temps réel et mutations validées sur la base nommée
 * Firestore `databases/driveai` (ADR-0007 : zéro texte brut, sanctuaires en lecture seule).
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { normaliserCle } from '../garde-fous';
import { obtenirFirebaseBundle } from './firebaseClient';

export interface EtatMoteurMiroir {
  adr: string;
  versionMoteur: string;
  heartbeatMs: number;
  sante: string[];
  telemetrie: Array<{ cle: string; valeur: string; detail: string }>;
  couts: Array<{ operation: string; appels: number; dollars: number }>;
  reglages: Array<{ cle: string; valeur: string }>;
  progression?: Array<{ operation: string; statut: string; restant: number | null; estimation: string }>;
  updatedAt: string;
}

interface CarteCopiloteMiroir {
  cardId: string;
  title: string;
  domain: string;
  kind: string;
  status: 'pending' | 'approved' | 'dismissed' | 'executed';
  priority: number;
  targetFileId?: string;
  metadata?: { sanctuaire?: boolean; chemin?: string; haussePct?: number | null; hausseMontant?: number | null };
  createdAt?: string;
  updatedAt: string;
}

interface SignalMiroir {
  fileId: string;
  categorie: string;
  fournisseur: string;
  domaine: string;
  chemin: string;
  dateDoc: string;
  dateExpiration?: string;
  montant: number | null;
  devise: string;
  finGarantie?: string;
  delaiRetour?: string;
  statutReclamation: string;
  sanctuaire?: boolean;
}

interface EntiteMiroir {
  slug?: string;
  nom?: string;
  domaine?: string;
  categorie?: string;
  type?: string;
  statut?: string;
  dossierId?: string;
  vuCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface LienMiroir {
  id?: string;
  sourceId?: string;
  targetId?: string;
  label?: string;
  domaine?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface ActionMiroir {
  id?: string;
  actionType?: string;
  targetId?: string;
  status?: string;
  payload?: { sanctuaire?: boolean; horodatage?: string; avant?: string; apres?: string; detail?: string };
  createdAt?: string;
  updatedAt?: string;
}

interface RapportPaiesMiroir {
  employeurs?: Array<{ employeur?: string; presentsCount?: number; manquantsCount?: number; manquants?: string[] }>;
}

interface MailBrainMiroir {
  fiches?: Array<{
    domaineExpediteur?: string;
    filsVus?: number;
    lus?: number;
    repondus?: number;
    etoiles?: number;
    sansLire?: number;
  }>;
  updatedAt?: string;
}

export function estCheminSanctuaire(chemin?: string, domaine?: string): boolean {
  const segs = [domaine ?? '', ...(chemin ?? '').split('/')];
  return segs.some((seg) => {
    const n = normaliserCle(seg);
    return (
      n === '04 · immigration' ||
      n.startsWith('04 · immigration') ||
      n === 'observatoire ia' ||
      n.startsWith('observatoire ia') ||
      n === 'anna' ||
      n.startsWith('anna ')
    );
  });
}

export function abonnerMiroirDriveAI(
  handlers: {
    surEngine?: (engine: EtatMoteurMiroir | null) => void;
    surCopilote?: (cartes: CarteCopiloteMiroir[]) => void;
    surSignaux?: (signaux: SignalMiroir[]) => void;
    surErreur?: (err: Error) => void;
  },
  dbOverride?: Firestore | null,
): () => void {
  const db = dbOverride ?? obtenirFirebaseBundle()?.db ?? null;
  if (!db) return () => {};

  const unsubs: Array<() => void> = [];
  const onErr = (e: unknown) => handlers.surErreur?.(e instanceof Error ? e : new Error(String(e)));

  if (handlers.surEngine) {
    unsubs.push(
      onSnapshot(
        doc(db, 'state', 'engine'),
        (snap) => handlers.surEngine?.(snap.exists() ? (snap.data() as EtatMoteurMiroir) : null),
        onErr,
      ),
    );
  }
  if (handlers.surCopilote) {
    unsubs.push(
      onSnapshot(
        collection(db, 'copilote'),
        (snap) => handlers.surCopilote?.(snap.docs.map((d) => ({ cardId: d.id, ...(d.data() as Omit<CarteCopiloteMiroir, 'cardId'>) }))),
        onErr,
      ),
    );
  }
  if (handlers.surSignaux) {
    unsubs.push(
      onSnapshot(
        collection(db, 'signaux'),
        (snap) => handlers.surSignaux?.(snap.docs.map((d) => ({ fileId: d.id, ...(d.data() as Omit<SignalMiroir, 'fileId'>) }))),
        onErr,
      ),
    );
  }

  return () => {
    for (const u of unsubs) u();
  };
}

export async function trancherCarteCopiloteFirestore(
  card: Pick<CarteCopiloteMiroir, 'cardId' | 'domain' | 'metadata'>,
  status: 'approved' | 'dismissed',
  dbOverride?: Firestore | null,
): Promise<void> {
  if (card.metadata?.sanctuaire || estCheminSanctuaire(card.metadata?.chemin, card.domain)) {
    throw new Error('Sanctuaire protégé : mutation refusée');
  }
  const db = dbOverride ?? obtenirFirebaseBundle()?.db ?? null;
  if (!db) throw new Error('Firestore driveai indisponible');
  await updateDoc(doc(db, 'copilote', card.cardId), {
    status,
    updatedAt: new Date().toISOString(),
  });
}

export async function enregistrerActionFirestore(
  opts: { id: string; ownerUid: string; actionType: string; targetId: string; domaine?: string },
  dbOverride?: Firestore | null,
): Promise<void> {
  if (estCheminSanctuaire(opts.targetId, opts.domaine)) {
    throw new Error('Sanctuaire protégé : mutation refusée');
  }
  const db = dbOverride ?? obtenirFirebaseBundle()?.db ?? null;
  if (!db) throw new Error('Firestore driveai indisponible');
  const now = new Date().toISOString();
  await setDoc(doc(db, 'actions', opts.id), {
    ownerUid: opts.ownerUid,
    actionType: opts.actionType,
    targetId: opts.targetId,
    status: 'pending',
    payload: { source: 'web', sanctuaire: false },
    createdAt: now,
    updatedAt: now,
  });
}

function statutCopiloteVersSheet(status: unknown, kind: string): string {
  const s = String(status ?? '').trim();
  if (s === 'pending') {
    return kind === 'demarche-active' || kind === 'checklist' || kind === 'changement-vie'
      ? 'actif'
      : 'proposé';
  }
  if (s === 'approved') return 'auto';
  if (s === 'dismissed') return 'ignoré';
  if (s === 'executed') return 'appliqué';
  return s || 'proposé';
}

function statutEntiteVersSheet(statut: unknown): string {
  const s = String(statut ?? '').trim();
  if (s === 'validee') return 'validée';
  if (s === 'rejetee') return 'rejetée';
  if (s === 'ignoree') return 'ignoré';
  return s;
}

function statutActionVersSheet(status: unknown): string {
  const s = String(status ?? '').trim();
  if (s === 'done') return 'appliqué';
  if (s === 'failed') return 'annulé';
  if (s === 'running') return 'en cours';
  if (s === 'pending') return 'en attente';
  return s;
}

function normaliserIdActionMiroir(rawId: string): string {
  let clean = rawId.trim();
  if (clean.startsWith('act_act-')) clean = clean.slice(4);
  else if (clean.startsWith('act_')) clean = `act-${clean.slice(4)}`;
  else if (!clean.startsWith('act-')) clean = `act-${clean}`;
  clean = clean.replace(/[^A-Za-z0-9_-]/g, '_');
  if (clean.length < 10) clean = `${clean}______`.slice(0, 10);
  return clean.slice(0, 68);
}

function convertirEngineEnPlage(engine: Partial<EtatMoteurMiroir> | null, onglet: string, plage: string): string[][] {
  if (!engine) return [];
  switch (onglet) {
    case 'Santé':
      return (Array.isArray(engine.sante) ? engine.sante : []).map((l) => [String(l ?? '')]);
    case 'Réglages': {
      const reglages = Array.isArray(engine.reglages) ? engine.reglages : [];
      const tick = reglages.find((r) => r.cle === 'TICK_MINUTES');
      const autres = reglages.filter((r) => r.cle !== 'TICK_MINUTES');
      const ordonnes = tick ? [tick, ...autres] : reglages;
      const lignes = ordonnes.map((r) => [String(r.cle ?? ''), String(r.valeur ?? '')]);
      return plage === 'A2:B2' ? lignes.slice(0, 1) : lignes;
    }
    case 'Télémétrie':
      return (Array.isArray(engine.telemetrie) ? engine.telemetrie : []).map((t) => [
        String(t.cle ?? ''),
        String(t.valeur ?? ''),
        '',
        String(t.detail ?? ''),
      ]);
    case 'Coûts': {
      const couts = (Array.isArray(engine.couts) ? engine.couts : []).slice(0, 40);
      const ligneTotal = couts.find((c) => /^TOTAL LLM\b/i.test(String(c.operation ?? '').trim()));
      const totalDollars = ligneTotal
        ? Number(ligneTotal.dollars ?? 0)
        : couts.reduce((acc, c) => acc + (Number.isFinite(Number(c.dollars)) ? Number(c.dollars) : 0), 0);
      return couts.map((c) => {
        const dollars = Number.isFinite(Number(c.dollars)) ? Number(c.dollars) : 0;
        const part = totalDollars > 0 ? `${((dollars / totalDollars) * 100).toFixed(1)} %` : '';
        return [String(c.operation ?? ''), String(c.appels ?? 0), String(dollars), part];
      });
    }
    case 'Progression':
      return (Array.isArray(engine.progression) ? engine.progression : []).map((p) => [
        String(p.operation ?? ''),
        String(p.statut ?? ''),
        p.restant == null ? '' : String(p.restant),
        String(p.estimation ?? ''),
      ]);
    default:
      return [];
  }
}

function convertirCopiloteEnLignes(cartes: CarteCopiloteMiroir[]): string[][] {
  return cartes.map((c) => {
    const kind = String(c.kind ?? '').trim();
    const categorie =
      kind === 'demarche-active'
        ? 'demarche'
        : kind === 'checklist' || kind === 'changement-vie'
          ? 'checklist'
          : kind === 'regle-auto'
            ? 'regle'
            : 'carte';
    const chemin = String(c.metadata?.chemin ?? '').trim();
    const actionObj: Record<string, unknown> = {};
    if (c.targetFileId) actionObj.fileId = c.targetFileId;
    if (chemin) actionObj.chemin = chemin;
    if (c.metadata?.haussePct != null) actionObj.ecartPct = c.metadata.haussePct;
    if (c.metadata?.hausseMontant != null) actionObj.hausseMontant = c.metadata.hausseMontant;
    return [
      String(c.cardId ?? ''),
      String(c.createdAt || c.updatedAt || ''),
      categorie,
      kind,
      String(c.domain ?? ''),
      chemin,
      String(c.title ?? ''),
      JSON.stringify(actionObj),
      statutCopiloteVersSheet(c.status, kind),
      String(c.priority ?? 0),
    ];
  });
}

function convertirSignauxEnLignes(signaux: SignalMiroir[]): string[][] {
  return signaux.map((s) => [
    String(s.fileId ?? ''),
    String(s.categorie ?? ''),
    String(s.fournisseur ?? ''),
    String(s.domaine ?? ''),
    String(s.chemin ?? ''),
    String(s.dateDoc ?? ''),
    String(s.dateExpiration ?? ''),
    s.montant == null ? '' : String(s.montant),
    String(s.devise ?? ''),
    String(s.finGarantie ?? ''),
    String(s.delaiRetour ?? ''),
    String(s.statutReclamation ?? ''),
  ]);
}

function convertirEntitesEnLignes(entites: EntiteMiroir[]): string[][] {
  return entites.map((e) => [
    String(e.nom ?? ''),
    String(e.domaine ?? ''),
    String(e.categorie ?? ''),
    String(e.type ?? ''),
    statutEntiteVersSheet(e.statut),
    String(e.dossierId ?? ''),
    String(e.createdAt || e.updatedAt || ''),
    '',
    String(e.vuCount ?? 0),
  ]);
}

function convertirActionsEnLignes(actions: ActionMiroir[]): string[][] {
  const trie = [...actions].sort((a, b) => {
    const ha = String(a.payload?.horodatage || a.createdAt || a.updatedAt || '');
    const hb = String(b.payload?.horodatage || b.createdAt || b.updatedAt || '');
    return ha.localeCompare(hb);
  });
  return trie.map((a) => [
    normaliserIdActionMiroir(String(a.id ?? '')),
    String(a.payload?.horodatage || a.createdAt || a.updatedAt || ''),
    String(a.actionType ?? ''),
    String(a.targetId ?? ''),
    String(a.payload?.avant ?? ''),
    String(a.payload?.apres ?? ''),
    statutActionVersSheet(a.status),
    String(a.payload?.detail ?? (a.payload?.sanctuaire ? '[Sanctuaire protégé]' : '')),
  ]);
}

function convertirLiensEnLignes(liens: LienMiroir[]): string[][] {
  return liens.map((l) => [
    String(l.createdAt || l.updatedAt || ''),
    String(l.sourceId ?? ''),
    '',
    '',
    String(l.domaine ?? ''),
    '',
    String(l.targetId ?? ''),
    String(l.label ?? ''),
  ]);
}

function convertirRapportPaiesEnLignes(paies: RapportPaiesMiroir | null): string[][] {
  if (!paies?.employeurs) return [];
  return paies.employeurs.map((e) => [
    String(e.employeur ?? ''),
    String(e.presentsCount ?? 0),
    String(e.manquantsCount ?? 0),
    Array.isArray(e.manquants) ? e.manquants.join(', ') : '',
  ]);
}

function convertirMailBrainEnLignes(mailBrain: MailBrainMiroir | null): string[][] {
  if (!mailBrain?.fiches) return [];
  return mailBrain.fiches.map((f) => [
    String(f.domaineExpediteur ?? ''),
    String(f.filsVus ?? 0),
    String(f.lus ?? 0),
    String(f.repondus ?? 0),
    String(f.etoiles ?? 0),
    String(f.sansLire ?? 0),
    '',
    String(mailBrain.updatedAt ?? ''),
  ]);
}

const ONGLETS_ENGINE = new Set(['Santé', 'Réglages', 'Télémétrie', 'Coûts', 'Progression']);
const ONGLETS_FIRESTORE = new Set([
  ...ONGLETS_ENGINE,
  'Copilote',
  'Signaux',
  'Entités',
  'Actions',
  'Liens',
  'RapportPaies',
  'MailBrain',
  'Fiche',
]);

export async function lirePlagesDepuisMiroirFirestore(
  plages: Array<{ onglet: string; plage: string }>,
  dbOverride?: Firestore | null,
): Promise<Record<string, string[][]>> {
  const resultat: Record<string, string[][]> = {};
  if (plages.length === 0) return resultat;

  const onglets = new Set(plages.map((p) => p.onglet));
  const besoinDb = [...onglets].some((o) => ONGLETS_FIRESTORE.has(o));
  const db = dbOverride ?? obtenirFirebaseBundle()?.db ?? null;
  if (besoinDb && !db) throw new Error('Firestore driveai indisponible');

  let engine: Partial<EtatMoteurMiroir> | null = null;
  let copilote: CarteCopiloteMiroir[] = [];
  let signaux: SignalMiroir[] = [];
  let entites: EntiteMiroir[] = [];
  let actions: ActionMiroir[] = [];
  let liens: LienMiroir[] = [];
  let paies: RapportPaiesMiroir | null = null;
  let mailBrain: MailBrainMiroir | null = null;

  const taches: Promise<void>[] = [];

  if (db) {
    if ([...onglets].some((o) => ONGLETS_ENGINE.has(o))) {
      taches.push(
        getDoc(doc(db, 'state', 'engine')).then((snap) => {
          engine = snap.exists() ? (snap.data() as Partial<EtatMoteurMiroir>) : null;
        }),
      );
    }
    if (onglets.has('Copilote')) {
      taches.push(
        getDocs(collection(db, 'copilote')).then((snap) => {
          copilote = snap.docs.map((d) => ({
            cardId: d.id,
            ...(d.data() as Omit<CarteCopiloteMiroir, 'cardId'>),
          }));
        }),
      );
    }
    if (onglets.has('Signaux')) {
      taches.push(
        getDocs(collection(db, 'signaux')).then((snap) => {
          signaux = snap.docs.map((d) => ({
            fileId: d.id,
            ...(d.data() as Omit<SignalMiroir, 'fileId'>),
          }));
        }),
      );
    }
    if (onglets.has('Entités')) {
      taches.push(
        getDocs(collection(db, 'entites')).then((snap) => {
          entites = snap.docs.map((d) => ({
            slug: d.id,
            ...(d.data() as Omit<EntiteMiroir, 'slug'>),
          }));
        }),
      );
    }
    if (onglets.has('Actions')) {
      taches.push(
        getDocs(collection(db, 'actions')).then((snap) => {
          actions = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ActionMiroir, 'id'>),
          }));
        }),
      );
    }
    if (onglets.has('Liens')) {
      taches.push(
        getDocs(collection(db, 'liens')).then((snap) => {
          liens = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<LienMiroir, 'id'>),
          }));
        }),
      );
    }
    if (onglets.has('RapportPaies')) {
      taches.push(
        getDoc(doc(db, 'rapports', 'paies')).then((snap) => {
          paies = snap.exists() ? (snap.data() as RapportPaiesMiroir) : null;
        }),
      );
    }
    if (onglets.has('MailBrain') || onglets.has('Fiche')) {
      taches.push(
        getDoc(doc(db, 'mailBrain', 'state')).then((snap) => {
          mailBrain = snap.exists() ? (snap.data() as MailBrainMiroir) : null;
        }),
      );
    }
  }

  await Promise.all(taches);

  for (const { onglet, plage } of plages) {
    const cle = `${onglet}!${plage}`;
    if (ONGLETS_ENGINE.has(onglet)) {
      resultat[cle] = convertirEngineEnPlage(engine, onglet, plage);
    } else if (onglet === 'Copilote') {
      resultat[cle] = convertirCopiloteEnLignes(copilote);
    } else if (onglet === 'Signaux') {
      resultat[cle] = convertirSignauxEnLignes(signaux);
    } else if (onglet === 'Entités') {
      resultat[cle] = convertirEntitesEnLignes(entites);
    } else if (onglet === 'Actions') {
      resultat[cle] = convertirActionsEnLignes(actions);
    } else if (onglet === 'Liens') {
      resultat[cle] = convertirLiensEnLignes(liens);
    } else if (onglet === 'RapportPaies') {
      resultat[cle] = convertirRapportPaiesEnLignes(paies);
    } else if (onglet === 'MailBrain' || onglet === 'Fiche') {
      resultat[cle] = convertirMailBrainEnLignes(mailBrain);
    } else {
      // Index, Journal, Réorg : non stockés en miroir Firestore → tableaux vides sans erreur.
      resultat[cle] = [];
    }
  }

  return resultat;
}
