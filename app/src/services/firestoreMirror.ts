/**
 * firestoreMirror.ts — Abonnements temps réel et mutations validées sur la base nommée
 * Firestore `databases/driveai` (ADR-0007 : zéro texte brut, sanctuaires en lecture seule).
 */
import {
  collection,
  doc,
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
  updatedAt: string;
}

interface CarteCopiloteMiroir {
  cardId: string;
  title: string;
  domain: string;
  kind: string;
  status: 'pending' | 'approved' | 'dismissed' | 'executed';
  priority: number;
  metadata?: { sanctuaire?: boolean; chemin?: string };
  updatedAt: string;
}

interface SignalMiroir {
  fileId: string;
  categorie: string;
  fournisseur: string;
  domaine: string;
  chemin: string;
  dateDoc: string;
  montant: number | null;
  devise: string;
  statutReclamation: string;
  sanctuaire?: boolean;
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
