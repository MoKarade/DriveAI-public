/**
 * etatGlobal.tsx — état PARTAGÉ de l'app (P1/C28-02, plan architecte validé 2026-07-08).
 *
 * Avant : chaque vue faisait son propre `lirePlage` UNE fois au montage → données figées tant
 * qu'on ne changeait pas de section (app ouverte = photo de l'ouverture, à jamais), lectures
 * redondantes, états de chargement hétérogènes. Désormais UN cycle : le fournisseur charge les
 * onglets de la Sheet en un `Promise.all`, les vues consomment, et un rafraîchissement
 * périodique (5 min — le moteur n'écrit que par ticks de 5 min) + manuel (bouton ⟳) invalide le
 * cache et relit. L'Index est servi en ÉTAT COURANT (`etatCourantIndex` : dédoublonné par
 * fil/fichier — la section Suspects redevient honnête).
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import * as google from './google';
import { LigneIndex, LigneProgression, dernierPassageDepuisSante, etatCourantIndex, interpreterIndex, interpreterProgression, interpreterSante } from './etat';
import { firebaseEstConfigure } from './services/firebaseClient';
import { abonnerMiroirDriveAI, type EtatMoteurMiroir } from './services/firestoreMirror';

export interface DonneesEtat {
  index: LigneIndex[];       // état COURANT (dédoublonné) — les vues n'ont plus à le faire
  santeBrut: string[][];
  journalBrut: string[][];
  reglagesBrut: string[][];
  telemetrieBrut: string[][]; // onglet Télémétrie (C28-24) — page Moteur
  coutsBrut: string[][];      // onglet Coûts (C28-58) — graphique « Réglages » (idée Marc, 29/09)
  reorgBrut?: string[][];     // onglet Réorg (propositions + dossiers vides) — synthèse R3
  actionsBrut?: string[][];   // onglet Actions (ADR-0081 vague 3b) — journal réversible
  copiloteBrut?: string[][];  // onglet Copilote (Lot 2B) — cartes proactives & démarches
  liensBrut?: string[][];     // onglet Liens (Lot 2B) — courriels liés aux documents Drive
  signauxBrut?: string[][];   // onglet Signaux (Lot 3B) — factures, expirations & remboursements
  entitesBrut?: string[][];   // onglet Entités (Lot 4B-2) — sujets de vie pour Fiches 360°
  telemetriePlusFraiche?: boolean; // vrai quand Télémétrie vient d'une passe plus récente que l'Index encore en mémoire
}

interface EtatGlobal {
  donnees: DonneesEtat | null; // null = premier chargement pas encore abouti
  erreur: string;
  synchroA: Date | null;       // horodatage de la dernière lecture réussie (badge d'en-tête)
  chargementComplet?: boolean; // true une fois la Vague 2 (Index + Journal) terminée
  rafraichir: (forcer?: boolean) => Promise<void>;
}

const Ctx = createContext<EtatGlobal>({
  donnees: null, erreur: '', synchroA: null, chargementComplet: true, rafraichir: async () => {},
});

export function useEtatGlobal(): EtatGlobal {
  return useContext(Ctx);
}

const INTERVALLE_MS = 5 * 60 * 1000; // aligné sur le tick moteur — filet de sécurité complet
const VEILLE_PASSE_MS = 30 * 1000;   // veille légère Santé + Télémétrie pour détecter chaque nouvelle passe
const CLE_SANTE_RAPIDE = 'driveai.santeRapide.v1';
const CLE_SNAPSHOT_HERITE = 'driveai.etatSnapshot.v1';
const TAILLE_MAX_SNAPSHOT = 1_500_000;
const abonnesProgression = new Set<() => void>();

// Cache complet en mémoire vive uniquement (jamais persisté en storage — ADR-0007).
let cacheEtatMemoire: { donnees: DonneesEtat; synchroA: Date } | null = null;

function viderCacheEtatMemoire(): void {
  cacheEtatMemoire = null;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('driveai:deconnexion', viderCacheEtatMemoire);
}

// Remplace les 12 lectures individuelles (dont lirePlage('Coûts', 'A2:D40')) par 2 vagues `values:batchGet`.
const PLAGES_VAGUE_1: Array<{ onglet: string; plage: string }> = [
  { onglet: 'Santé', plage: 'A2:A' },
  { onglet: 'Réglages', plage: 'A2:B2' },
  { onglet: 'Télémétrie', plage: 'A2:D' },
  { onglet: 'Coûts', plage: 'A2:D40' },
  { onglet: 'Copilote', plage: 'A2:J' },
  { onglet: 'Signaux', plage: 'A2:L' },
  { onglet: 'Entités', plage: 'A2:I' },
  { onglet: 'Actions', plage: 'A2:H' },
  { onglet: 'Liens', plage: 'A2:H' },
  { onglet: 'Réorg', plage: 'A2:H' },
];

const PLAGES_VAGUE_2: Array<{ onglet: string; plage: string }> = [
  // Fenêtres OUVERTES (`A2:H` et `A2:D`) : l'Index et le Journal sont append-only.
  { onglet: 'Index', plage: 'A2:H' },
  { onglet: 'Journal', plage: 'A2:D' },
];

/**
 * Snapshot technique non nominatif (ADR-0007) : uniquement les 4 onglets techniques
 * (`Santé`, `Réglages`, `Télémétrie`, `Coûts`) — jamais `Index`, `Journal`, `Copilote`,
 * `Signaux`, `Liens`, `Entités`, `Actions` ni `Réorg`.
 */
interface SnapshotSanteRapide {
  v: 1;
  sauvegardeA?: string;
  santeBrut: string[][];
  reglagesBrut: string[][];
  telemetrieBrut: string[][];
  coutsBrut: string[][];
}

function lireSnapshotEtat(): { donnees: DonneesEtat; synchroA: Date | null } | null {
  if (cacheEtatMemoire) {
    return { donnees: cacheEtatMemoire.donnees, synchroA: cacheEtatMemoire.synchroA };
  }
  try {
    if (typeof sessionStorage === 'undefined') return null;
    sessionStorage.removeItem(CLE_SNAPSHOT_HERITE);
    const brut = sessionStorage.getItem(CLE_SANTE_RAPIDE);
    if (!brut || brut.length > TAILLE_MAX_SNAPSHOT) return null;
    const parsed = JSON.parse(brut) as Partial<SnapshotSanteRapide>;
    if (
      parsed?.v !== 1 ||
      !Array.isArray(parsed.santeBrut) ||
      !Array.isArray(parsed.reglagesBrut) ||
      !Array.isArray(parsed.telemetrieBrut) ||
      !Array.isArray(parsed.coutsBrut)
    ) {
      return null;
    }
    const date = parsed.sauvegardeA ? new Date(parsed.sauvegardeA) : null;
    const synchroA = date && !Number.isNaN(date.getTime()) ? date : null;
    return {
      donnees: {
        index: [],
        santeBrut: parsed.santeBrut,
        journalBrut: [],
        reglagesBrut: parsed.reglagesBrut,
        telemetrieBrut: parsed.telemetrieBrut,
        coutsBrut: parsed.coutsBrut,
        reorgBrut: [],
        actionsBrut: [],
        copiloteBrut: [],
        liensBrut: [],
        signauxBrut: [],
        entitesBrut: [],
      },
      synchroA,
    };
  } catch {
    return null;
  }
}

function sauvegarderSnapshotEtat(donnees: DonneesEtat, horodatage: Date): void {
  cacheEtatMemoire = { donnees, synchroA: horodatage };
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.removeItem(CLE_SNAPSHOT_HERITE);
    if (Object.keys(google).includes('estConnecte') && typeof google.estConnecte === 'function' && !google.estConnecte()) {
      return;
    }
    const snap: SnapshotSanteRapide = {
      v: 1,
      sauvegardeA: horodatage.toISOString(),
      santeBrut: donnees.santeBrut,
      reglagesBrut: donnees.reglagesBrut,
      telemetrieBrut: donnees.telemetrieBrut,
      coutsBrut: donnees.coutsBrut,
    };
    const json = JSON.stringify(snap);
    if (json.length <= TAILLE_MAX_SNAPSHOT) {
      sessionStorage.setItem(CLE_SANTE_RAPIDE, json);
    } else {
      sessionStorage.removeItem(CLE_SANTE_RAPIDE);
    }
  } catch {
    /* quota dépassé ou stockage indisponible : ignoré sans casser l'app */
  }
}

async function lireLot(plages: Array<{ onglet: string; plage: string }>): Promise<Record<string, string[][]>> {
  // Vérifie par ownKeys pour ne pas déclencher le proxy Vitest des tests qui ne bouchent que `lirePlage`.
  if (Object.keys(google).includes('lirePlagesEnLot') && typeof google.lirePlagesEnLot === 'function') {
    return google.lirePlagesEnLot(plages);
  }
  const entrees = await Promise.all(
    plages.map(async ({ onglet, plage }) => [`${onglet}!${plage}`, await google.lirePlage(onglet, plage)] as const),
  );
  return Object.fromEntries(entrees);
}

async function lireVague1(): Promise<Record<string, string[][]>> {
  try {
    return await lireLot(PLAGES_VAGUE_1);
  } catch (e) {
    // Si un onglet optionnel n'existe pas encore dans la Sheet (HTTP 400 sur batchGet),
    // repli tolérant pour les onglets optionnels tout en propageant les pannes réelles.
    if (!/Google API 400\b/.test(String(e))) throw e;
    const entrees = await Promise.all(
      PLAGES_VAGUE_1.map(async ({ onglet, plage }) => {
        const cle = `${onglet}!${plage}`;
        if (onglet === 'Santé') return [cle, await google.lirePlage(onglet, plage)] as const;
        return [cle, await google.lirePlage(onglet, plage).catch(() => [] as string[][])] as const;
      }),
    );
    return Object.fromEntries(entrees);
  }
}

const PLAGES_VEILLE_PASSE: Array<{ onglet: string; plage: string }> = [
  { onglet: 'Santé', plage: 'A2:A' },
  { onglet: 'Télémétrie', plage: 'A2:D' },
];

export function FournisseurEtat({ children }: { children: ReactNode }) {
  const [snapshotInitial] = useState(lireSnapshotEtat);
  const [donnees, setDonnees] = useState<DonneesEtat | null>(() => snapshotInitial?.donnees ?? null);
  const [erreur, setErreur] = useState('');
  const [synchroA, setSynchroA] = useState<Date | null>(() => snapshotInitial?.synchroA ?? null);
  const [chargementComplet, setChargementComplet] = useState(false);
  const promesseEnCours = useRef<Promise<void> | null>(null);
  const forcerSuivant = useRef(false);
  const veilleEnCours = useRef(false);
  const donneesRef = useRef<DonneesEtat | null>(snapshotInitial?.donnees ?? null);
  const passeSynchroniseeRef = useRef<string>(
    snapshotInitial ? dernierPassageDepuisSante(interpreterSante(snapshotInitial.donnees.santeBrut).lignes) : '',
  );
  const estMonte = useRef(true);

  useEffect(() => {
    estMonte.current = true;
    return () => { estMonte.current = false; };
  }, []);

  const lireCycle = useCallback(async (forcerCourant: boolean) => {
    try {
      if (forcerCourant) {
        google.viderCachePlages(); // relire VRAIMENT (le cache 60 s servirait la même photo)
        abonnesProgression.forEach((cb) => cb());
      }
      const pVague1 = lireVague1();
      const pVague2 = lireLot(PLAGES_VAGUE_2).then(
        (val) => ({ ok: true as const, val }),
        (err: unknown) => ({ ok: false as const, err }),
      );

      const v1 = await pVague1;
      if (!estMonte.current) return;
      const sante = v1['Santé!A2:A'] ?? [];
      const reglages = v1['Réglages!A2:B2'] ?? [];
      const telemetrie = v1['Télémétrie!A2:D'] ?? [];
      const couts = v1['Coûts!A2:D40'] ?? [];
      const copilote = v1['Copilote!A2:J'] ?? [];
      const signaux = v1['Signaux!A2:L'] ?? [];
      const entites = v1['Entités!A2:I'] ?? [];
      const actions = v1['Actions!A2:H'] ?? [];
      const liens = v1['Liens!A2:H'] ?? [];
      const reorg = v1['Réorg!A2:H'] ?? [];

      // Vague 1 : publication immédiate sans attendre Index ni Journal.
      setDonnees((prec) => {
        const suivant: DonneesEtat = {
          index: prec?.index ?? [],
          santeBrut: sante,
          journalBrut: prec?.journalBrut ?? [],
          reglagesBrut: reglages,
          telemetrieBrut: telemetrie,
          coutsBrut: couts,
          reorgBrut: reorg,
          actionsBrut: actions,
          copiloteBrut: copilote,
          liensBrut: liens,
          signauxBrut: signaux,
          entitesBrut: entites,
          telemetriePlusFraiche: (prec?.index?.length ?? 0) > 0,
        };
        donneesRef.current = suivant;
        return suivant;
      });

      const res2 = await pVague2;
      if (!estMonte.current) return;
      if (!res2.ok) throw res2.err;
      const v2 = res2.val;
      const index = v2['Index!A2:H'] ?? [];
      const journal = v2['Journal!A2:D'] ?? [];
      const complet: DonneesEtat = {
        index: etatCourantIndex(interpreterIndex(index)),
        santeBrut: sante,
        journalBrut: journal,
        reglagesBrut: reglages,
        telemetrieBrut: telemetrie,
        coutsBrut: couts,
        reorgBrut: reorg,
        actionsBrut: actions,
        copiloteBrut: copilote,
        liensBrut: liens,
        signauxBrut: signaux,
        entitesBrut: entites,
        telemetriePlusFraiche: false,
      };
      const passeComplete = dernierPassageDepuisSante(interpreterSante(sante).lignes);
      if (passeComplete) passeSynchroniseeRef.current = passeComplete;
      donneesRef.current = complet;
      const maintenant = new Date();
      setDonnees(complet);
      setErreur('');
      setSynchroA(maintenant);
      setChargementComplet(true);
      sauvegarderSnapshotEtat(complet, maintenant);
    } catch (e) {
      setErreur(String(e)); // les données PRÉCÉDENTES restent affichées (bandeau + Réessayer)
    }
  }, []);

  const rafraichir = useCallback((forcer = false): Promise<void> => {
    if (promesseEnCours.current) {
      if (forcer) forcerSuivant.current = true;
      return promesseEnCours.current;
    }
    const cycle = (async () => {
      let forcerCourant = forcer;
      try {
        do {
          forcerSuivant.current = false;
          await lireCycle(forcerCourant);
          forcerCourant = true;
        } while (forcerSuivant.current);
      } finally {
        promesseEnCours.current = null;
      }
    })();
    promesseEnCours.current = cycle;
    return cycle;
  }, [lireCycle]);

  const verifierNouvellePasse = useCallback(async () => {
    if (!estMonte.current || promesseEnCours.current || veilleEnCours.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    veilleEnCours.current = true;
    try {
      if (Object.keys(google).includes('viderCachePlages') && typeof google.viderCachePlages === 'function') {
        google.viderCachePlages('Santé');
        google.viderCachePlages('Télémétrie');
      }
      const lot = await lireLot(PLAGES_VEILLE_PASSE);
      if (!estMonte.current) return;
      const sante = lot['Santé!A2:A'] ?? [];
      const telemetrie = lot['Télémétrie!A2:D'] ?? [];
      const nouvellePasse = dernierPassageDepuisSante(interpreterSante(sante).lignes);
      const aChangePasse = nouvellePasse !== '' && nouvellePasse !== passeSynchroniseeRef.current;

      const prec = donneesRef.current;
      if (prec) {
        const memSante = JSON.stringify(prec.santeBrut) === JSON.stringify(sante);
        const memTele = JSON.stringify(prec.telemetrieBrut) === JSON.stringify(telemetrie);
        if (!memSante || !memTele) {
          const suivant: DonneesEtat = {
            ...prec,
            santeBrut: sante.length > 0 ? sante : prec.santeBrut,
            telemetrieBrut: telemetrie.length > 0 ? telemetrie : prec.telemetrieBrut,
            telemetriePlusFraiche: prec.index.length > 0 && !memTele ? true : prec.telemetriePlusFraiche,
          };
          donneesRef.current = suivant;
          setDonnees(suivant);
          sauvegarderSnapshotEtat(suivant, new Date());
        }
      }

      if (aChangePasse) {
        passeSynchroniseeRef.current = nouvellePasse;
        void rafraichir(true);
      }
    } catch {
      /* veille légère en arrière-plan : le cycle complet remontera toute panne persistante */
    } finally {
      veilleEnCours.current = false;
    }
  }, [rafraichir]);

  useEffect(() => {
    void rafraichir();
    const tComplet = setInterval(() => void rafraichir(true), INTERVALLE_MS);
    const tVeille = setInterval(() => void verifierNouvellePasse(), VEILLE_PASSE_MS);
    const surVisibilite = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void verifierNouvellePasse();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', surVisibilite);
    }
    const unsubFirestore = firebaseEstConfigure()
      ? abonnerMiroirDriveAI({
          surEngine: (engine: EtatMoteurMiroir | null) => {
            if (!engine?.sante?.length) return;
            const prec = donneesRef.current;
            if (!prec) return;
            const santeRows = engine.sante.map((ligne) => [ligne]);
            const suivant: DonneesEtat = { ...prec, santeBrut: santeRows };
            donneesRef.current = suivant;
            setDonnees(suivant);
          },
        })
      : () => {};
    return () => {
      unsubFirestore();
      clearInterval(tComplet);
      clearInterval(tVeille);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', surVisibilite);
      }
    };
  }, [rafraichir, verifierNouvellePasse]);

  return (
    <Ctx.Provider value={{ donnees, erreur, synchroA, chargementComplet, rafraichir }}>
      {children}
    </Ctx.Provider>
  );
}

/* ---------- Progression LIVE (C28-18) ---------- */

// 15 s : le moteur écrit l'onglet Progression en FIN de tick — un poll léger dédié (petite plage,
// hors cache 60 s) montre chaque saut d'avancement sans toucher au cycle 5 min du gros état.
const PROGRESSION_POLL_MS = 15 * 1000;

/**
 * Suivi LIVE des opérations du moteur (onglet Progression). État LOCAL au composant qui l'utilise
 * (jamais dans le contexte global : son rythme est le sien). Une lecture en échec est silencieuse —
 * le poll suivant réessaie, les dernières lignes restent affichées.
 */
export function useProgressionLive(): LigneProgression[] {
  const [lignes, setLignes] = useState<LigneProgression[]>([]);
  useEffect(() => {
    let vivant = true;
    const lire = async () => {
      try {
        const brut = await google.lireProgressionLive();
        if (vivant) setLignes(interpreterProgression(brut));
      } catch {
        /* silencieux : réessayé au poll suivant */
      }
    };
    const relire = () => { void lire(); };
    abonnesProgression.add(relire);
    void lire();
    const t = setInterval(relire, PROGRESSION_POLL_MS);
    return () => { vivant = false; abonnesProgression.delete(relire); clearInterval(t); };
  }, []);
  return lignes;
}
