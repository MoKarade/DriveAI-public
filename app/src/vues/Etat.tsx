/**
 * Etat.tsx — onglet « État » épuré (issue 102) :
 *  - En-tête sobre, bandeau moteur unique, alertes actives uniquement si présentes
 *  - 3 tuiles KPI exactes, Plafonds, Classement & Tri, À revoir & Actions récentes repliés
 */

import { useState } from 'react';
import type { Section } from '../navigation';
import { useEtatGlobal, useProgressionLive } from '../etatGlobal';
import { formaterHeureExacte, messageRetourSynchro, usePassageMoteur } from '../composants/ActionsMoteur';
import { EntetePage, IndicateurChargement } from '../composants/UI';
import { Icone } from '../composants/Icone';
import {
  EtatMoteur, syntheseEtat, SyntheseEtat, familleStatut, FamilleStatut, formaterAgeMinutes,
  nettoyerDetailSante, cleErreurJournal, grouperErreursJournal, lireErreursVues, enregistrerErreursVues,
  interpreterActions, calculerJaugePlafond, calculerAvancementClassement, LigneAction, LigneProgression,
} from '../etat';
import { annulerActionMoteur } from '../google';
import { erreurSimple } from '../erreurSimple';
import { formaterMontant } from '../explorateur';
import { CleTexte, Langue, t } from '../i18n';

const BUDGET_CROISIERE = 10; // plafond mensuel IA (décision propriétaire 07/12/2026)
const ERREURS_MAX = 8;
const ACTIONS_MAX = 12;

type Alerte = { cle: string; libelle: string; ton: 'crit' | 'attn'; badge: string; detail?: string };
type Cellule = [CleTexte, number | null, string?];

const LIBELLES_STATUT: Record<FamilleStatut, CleTexte> = {
  encours: 'stEnCours', recensement: 'stRecensement', attente: 'stEnAttente', suspendu: 'stSuspendu',
  pause: 'stPause', termine: 'stTermine', erreur: 'stErreur', inactif: 'stInactif', ajour: 'stAJour',
};
const TITRES_ETAT: Record<EtatMoteur, CleTexte> = {
  ok: 'moteurVivant', retard: 'moteurCourtRetard', mort: 'moteurCourtMort', inconnu: 'moteurInconnu',
};
const LIBELLES_ACTIONS: Record<string, CleTexte> = {
  'drive-deplacer': 'actionTypeDriveDeplacer', 'drive-renommer': 'actionTypeDriveRenommer',
  'gmail-libelle': 'actionTypeGmailLibelle', 'drive-dossier': 'actionTypeDriveDossier',
};

function BarrePlafond({ libelle, texte, jauge, tonForce, suite }: {
  libelle: string; texte?: string; jauge: { pctBarre: number; niveau: 'ok' | 'attn' | 'crit' } | null;
  tonForce?: 'cat'; suite?: string;
}) {
  const tonP = tonForce ?? (!jauge ? '' : jauge.niveau === 'crit' ? 'crit' : jauge.niveau === 'attn' ? 'attn' : 'ok');
  const tonB = tonForce ? undefined : (!jauge ? undefined : jauge.niveau === 'crit' ? 'crit' : jauge.niveau === 'attn' ? 'pleine' : 'ok');
  return (
    <div className="plafond-ligne">
      <div className="plafond-entete">
        <span>{libelle}</span>
        <span className="etat-valeur">{jauge && texte ? <span className={`pastille ${tonP}`}>{texte}</span> : (!suite && <b>—</b>)}{suite && <b>{suite}</b>}</span>
      </div>
      {jauge && <div className="jauge" aria-hidden="true"><i className={tonB} style={{ width: `${jauge.pctBarre}%` }} /></div>}
    </div>
  );
}

function GrilleStatuts({ cellules, langue, locale }: { cellules: Cellule[]; langue: Langue; locale: string }) {
  return (
    <div className="statuts-grille">
      {cellules.map(([cle, val, ton]) => (
        <div key={cle} className={`statut-cellule${ton ? ` ${ton}` : ''}`}><b>{val !== null ? val.toLocaleString(locale) : '—'}</b><span>{t(cle, langue)}</span></div>
      ))}
    </div>
  );
}

function construireAlertes(
  syn: SyntheseEtat, opsKo: LigneProgression[], jTemps: ReturnType<typeof calculerJaugePlafond>,
  jBudget: ReturnType<typeof calculerJaugePlafond>, plafondMin: number, langue: Langue, locale: string,
): Alerte[] {
  const res: Alerte[] = [];
  const cout = syn.quotasCouts.coutMoisDollars;
  const min = syn.quotasCouts.tickTempsJourMin;
  if (syn.moteur.compteLlm.statut === 'panne') res.push({ cle: 'llm', libelle: t('compteLlmLibelle', langue), ton: 'crit', badge: t('compteLlmPanne', langue), detail: nettoyerDetailSante(syn.moteur.compteLlm.detail) });
  if (syn.moteur.triGmailSante.statut === 'arret') res.push({ cle: 'tri', libelle: t('triGmailLibelle', langue), ton: 'crit', badge: t('triGmailArret', langue), detail: nettoyerDetailSante(syn.moteur.triGmailSante.detail) });
  if (syn.gmail.quotaSuspendu || syn.erreurs.quotaGmailJournalAujourdhui) res.push({ cle: 'qg', libelle: t('quotaGmailResume', langue), ton: 'attn', badge: t('quotaEtatSuspendu', langue), detail: syn.gmail.quotaDetail || t('noteQuota', langue) });
  if (syn.moteur.fraicheur === 'mort') res.push({ cle: 'moteur', libelle: t('etat', langue), ton: 'crit', badge: t('moteurCourtMort', langue), detail: t('moteurBloqueAlerte', langue) });
  if (min !== null && min >= 75 && jTemps) {
    const dep = jTemps.niveau === 'crit';
    res.push({ cle: 'qj', libelle: t('rythmeJourLibelle', langue), ton: dep ? 'crit' : 'attn', badge: `${min.toLocaleString(locale)} / ${plafondMin.toLocaleString(locale)} min · ${jTemps.pctReel.toLocaleString(locale)} %`, detail: t(dep ? 'quotaJourDepasseAlerte' : 'quotaJourProcheAlerte', langue) });
  }
  if (jBudget?.niveau === 'crit' && cout !== null) {
    res.push({ cle: 'budget', libelle: t('coutMoisLibelle', langue), ton: 'crit', badge: `${formaterMontant(cout, locale)} / ${formaterMontant(BUDGET_CROISIERE, locale, 0)} · ${jBudget.pctReel.toLocaleString(locale)} %`, detail: t('budgetMaxAtteintAlerte', langue) });
  }
  for (const op of opsKo) res.push({ cle: `op-${op.cle}`, libelle: op.operation, ton: 'crit', badge: t(LIBELLES_STATUT[familleStatut(op.statut)], langue), detail: op.derniereErreur || op.detail || undefined });
  if ((syn.erreurs.nbReorgRefus ?? 0) > 0) res.push({ cle: 'reorg', libelle: t('reorgRefusesLibelle', langue), ton: 'crit', badge: String(syn.erreurs.nbReorgRefus) });
  return res;
}

function pastilleSante(ok: boolean, ko: boolean, cles: [CleTexte, CleTexte, CleTexte], langue: Langue): [string, string] {
  return ok ? ['ok', t(cles[0], langue)] : ko ? ['crit', t(cles[1], langue)] : ['douce', t(cles[2], langue)];
}

function construireGrilles(syn: SyntheseEtat, archivesMesurees: boolean, archivesJour: number | null) {
  const drive: Cellule[] = [
    ['statutClasse', syn.fichiers.classe, 'ton-ok'], ['statutATrier', syn.fichiers.aTrier],
    ['aVerifierCourt', syn.fichiers.aVerifier, syn.fichiers.aVerifier > 0 ? 'ton-attn' : undefined],
    ['statutDoublon', syn.fichiers.doublon], ['statutManuel', syn.fichiers.manuel],
    ['statutErreur', syn.fichiers.quarantaineOuErreur, syn.fichiers.quarantaineOuErreur > 0 ? 'ton-crit' : undefined],
    ['statutConfianceBasse', syn.fichiers.confianceBasse, syn.fichiers.confianceBasse > 0 ? 'ton-attn' : undefined],
    ['statutTechnique', syn.fichiers.technique], ['statutMedia', syn.fichiers.media],
  ];
  const gmail: Cellule[] = [
    ['triFilsTriesLibelle', syn.gmail.tries, 'ton-ok'], ['triAVerifier', syn.gmail.aVerifier, syn.gmail.aVerifier > 0 ? 'ton-attn' : undefined],
    ['triSuspects', syn.gmail.suspects, syn.gmail.suspects > 0 ? 'ton-attn' : undefined], ['triErreurs', syn.gmail.erreurs, syn.gmail.erreurs > 0 ? 'ton-crit' : undefined],
    ['mailATraiter', syn.gmail.importantsAFaire, syn.gmail.importantsAFaire > 0 ? 'ton-accent' : undefined], ['triArchivesJour', archivesMesurees ? archivesJour : null],
  ];
  const revue: Array<[CleTexte, number | string, string?]> = [
    ['triSuspects', syn.fileRevue.suspects, syn.fileRevue.suspects > 0 ? 'attention' : undefined],
    ['aVerifierCourt', syn.fileRevue.aVerifier, syn.fileRevue.aVerifier > 0 ? 'attention' : undefined],
    ['mailATraiter', syn.fileRevue.importants, syn.fileRevue.importants > 0 ? 'accent' : undefined],
  ];
  if (syn.fileRevue.reorgDisponible) {
    revue.push(['reorgAValider', syn.fileRevue.reorgPropositions ?? '—'], ['dossiersVidesCourt', syn.fileRevue.videsCandidats ?? '—']);
    if ((syn.fileRevue.videsBloquees ?? 0) > 0) revue.push(['videsBloqueesLibelle', syn.fileRevue.videsBloquees!]);
    if ((syn.fileRevue.reorgRefus ?? 0) > 0) revue.push(['reorgRefusesLibelle', syn.fileRevue.reorgRefus!, 'erreur']);
  }
  return { drive, gmail, revue };
}

export function Etat({ langue, onAller }: { langue: Langue; onAller?: (s: Section) => void }) {
  const { donnees, erreur, synchroA, rafraichir } = useEtatGlobal();
  const progression = useProgressionLive();
  const [synchro, setSynchro] = useState<{ enCours: boolean; tente: boolean; erreur: string; date: Date | null }>({ enCours: false, tente: false, erreur: '', date: null });
  const [erreursVues, setErreursVues] = useState<string[]>(lireErreursVues);
  const [actionEnCours, setActionEnCours] = useState('');
  const [actionsAnnulees, setActionsAnnulees] = useState<string[]>([]);
  const [retourAction, setRetourAction] = useState<{ type: 'ok' | 'erreur'; texte: string } | null>(null);
  const passageAction = usePassageMoteur(langue);

  async function gererAnnulationAction(action: LigneAction) {
    if (actionEnCours) return;
    setActionEnCours(action.id); setRetourAction(null);
    try {
      const msg = (await annulerActionMoteur(action.id)).trim();
      setActionsAnnulees((prev) => Array.from(new Set([...prev, action.id])));
      setRetourAction({ type: 'ok', texte: msg || t('actionAnnuleeOk', langue) });
      void rafraichir(true).catch(() => {});
    } catch (e) { setRetourAction({ type: 'erreur', texte: `${t('erreur', langue)} : ${erreurSimple(String(e), langue).slice(0, 180)}` }); }
    finally { setActionEnCours(''); }
  }

  const locale = langue === 'fr' ? 'fr-CA' : 'en-CA';
  const retourSynchro = messageRetourSynchro({ enCours: synchro.enCours, tente: synchro.tente, dateAffichee: synchro.date ?? synchroA, erreurLocale: synchro.erreur, erreurGlobale: erreur, langue });
  const bandeauSynchro = retourSynchro.type !== 'aucun' && <p className={retourSynchro.type === 'erreur' ? 'erreur bandeau-erreur' : 'ok bandeau-ok'} role={retourSynchro.type === 'erreur' ? 'alert' : 'status'}>{retourSynchro.texte}</p>;
  const barreActions = (
    <div className="etat-entete-actions">
      <button type="button" className="discret bouton-icone-texte" disabled={synchro.enCours} aria-busy={synchro.enCours} title={t('rafraichir', langue)} onClick={() => { if (synchro.enCours) return; setSynchro((s) => ({ ...s, tente: true, erreur: '', enCours: true })); void rafraichir(true).then(() => setSynchro((s) => ({ ...s, date: new Date() }))).catch((e) => setSynchro((s) => ({ ...s, erreur: String(e) }))).finally(() => setSynchro((s) => ({ ...s, enCours: false }))); }}>
        <span className={synchro.enCours ? 'icone-tourne' : undefined} aria-hidden="true"><Icone nom="rafraichir" /></span><span>{synchro.enCours ? t('synchroEnCoursLibelle', langue) : t('rafraichir', langue)}</span>
      </button>
      <button type="button" className="bouton-ligne principal" disabled={passageAction.enCours} aria-busy={passageAction.enCours} onClick={() => void passageAction.lancer()}>
        <Icone nom="horloge" /><span>{passageAction.enCours ? t('lancementPassage', langue) : t('lancerPassage', langue)}</span>
      </button>
    </div>
  );

  if (!donnees) return <div className="colonnes etat-vue"><EntetePage etiquette="DriveAI" titre={t('etat', langue)} actions={barreActions} />{bandeauSynchro}<IndicateurChargement langue={langue} /></div>;

  const syn = syntheseEtat(donnees, { progression, maintenant: new Date() });
  const { fraicheur: etat, dernierePasseOk: passage, ageMinutes: age } = syn.moteur;
  const opsKo = progression.filter((op) => op.cle !== 'hub-resume' && (familleStatut(op.statut) === 'erreur' || familleStatut(op.statut) === 'suspendu'));
  const vuesSet = new Set(erreursVues);
  const erreursNonVues = syn.erreurs.journal7j.filter((l) => !vuesSet.has(cleErreurJournal(l)));
  const nbErreursMasquees = syn.erreurs.journal7j.length - erreursNonVues.length;
  const groupesErreurs = grouperErreursJournal(erreursNonVues).slice(0, ERREURS_MAX);
  const passesEnCours = syn.moteur.dernieresPassesProgression.filter((op) => familleStatut(op.statut) === 'encours' || familleStatut(op.statut) === 'recensement');
  const tickPlafondMin = syn.quotasCouts.tickPlafondJourMin ?? 90;
  const jaugeTempsGoogle = calculerJaugePlafond(syn.quotasCouts.tickTempsJourMin, tickPlafondMin);
  const jaugeGmailJour = syn.gmail.telemetriePresente && syn.gmail.jauges.fond ? calculerJaugePlafond(syn.gmail.jauges.fond.lus, syn.gmail.jauges.fond.plafond) : null;
  const avancement = calculerAvancementClassement(syn.fichiers);
  const coutAffiche = syn.quotasCouts.coutMoisDollars;
  const jaugeBudget = calculerJaugePlafond(coutAffiche, BUDGET_CROISIERE);
  const alertes = construireAlertes(syn, opsKo, jaugeTempsGoogle, jaugeBudget, tickPlafondMin, langue, locale);
  const archivesJour = syn.gmail.archivage.archivesJour;
  const archivesMesurees = archivesJour !== null && Number.isFinite(archivesJour);
  const lectureAffiche = synchroA ?? synchro.date;
  const actionsRecentes = interpreterActions(donnees.actionsBrut ?? []).slice(0, ACTIONS_MAX);
  const annuleesSet = new Set(actionsAnnulees);
  const { drive: cellulesDrive, gmail: cellulesGmail, revue: lignesRevue } = construireGrilles(syn, archivesMesurees, archivesJour);
  const [classeLlm, libLlm] = pastilleSante(syn.moteur.compteLlm.statut === 'actif', syn.moteur.compteLlm.statut === 'panne', ['compteLlmActif', 'compteLlmPanne', 'compteLlmInconnu'], langue);
  const [classeTri, libTri] = pastilleSante(syn.moteur.triGmailSante.statut === 'normal', syn.moteur.triGmailSante.statut === 'arret', ['triGmailNormal', 'triGmailArret', 'triGmailInconnu'], langue);

  return (
    <div className="colonnes etat-vue">
      <EntetePage etiquette="DriveAI" titre={t('etat', langue)} actions={barreActions} />
      {bandeauSynchro}
      {passageAction.retour && <p className="ok bandeau-ok" role="status">{passageAction.retour}</p>}
      {passageAction.erreur && <p className="erreur bandeau-erreur" role="alert">{passageAction.erreur}</p>}

      <section className={`carte moteur-bandeau ${etat}`} aria-label={t('etatMoteurTitre', langue)}>
        <div className="moteur-bandeau-principal">
          <div className="moteur-bandeau-titre-ligne"><span className="pm-point" aria-hidden="true" /><b className="moteur-bandeau-titre">{t(TITRES_ETAT[etat], langue)}</b></div>
          <p className="moteur-bandeau-meta">{passage || '—'}{age !== null && <> · {formaterAgeMinutes(age, langue)}</>}{lectureAffiche && <> · {t('derniereLecture', langue).replace('{heure}', formaterHeureExacte(lectureAffiche, langue))}</>}</p>
        </div>
        <div className="moteur-bandeau-pastilles">
          <span className={`pastille ${classeLlm}`}>{t('compteLlmLibelle', langue)} · {libLlm}</span>
          <span className={`pastille ${classeTri}`}>{t('triGmailLibelle', langue)} · {libTri}</span>
          <span className={`pastille ${erreursNonVues.length > 0 ? 'crit' : 'ok'}`}>{t('erreurs7j', langue)} · {erreursNonVues.length}</span>
          {nbErreursMasquees > 0 && <button type="button" className="discret" onClick={() => { enregistrerErreursVues([]); setErreursVues([]); }}>{t('reafficherErreursVues', langue).replace('{n}', String(nbErreursMasquees))}</button>}
        </div>
      </section>

      {(alertes.length > 0 || erreursNonVues.length > 0) && (
        <section className="carte alerte-etat" role="region" aria-label={t('alertesActivesTitre', langue)}>
          <h2><Icone nom="alerte" className="erreur" />{t('alertesActivesTitre', langue)}</h2>
          <div className="etat-lignes">{alertes.map((a) => <div key={a.cle} className="etat-ligne"><span>{a.libelle}</span><span className="etat-valeur"><span className={`pastille ${a.ton}`}>{a.badge}</span>{a.detail && <span className="variante">{a.detail}</span>}</span></div>)}</div>
          {groupesErreurs.length > 0 && (
            <div className="erreurs-liste">
              {groupesErreurs.map((g, i) => (
                <div key={`${cleErreurJournal(g.derniere)}-${i}`} className="erreur-item">
                  <span className="date">{g.derniere.date}</span><span className="pastille crit">{g.derniere.source}</span>
                  {g.occurrences > 1 && <span className="pastille douce">×{g.occurrences}</span>}
                  <span className="erreur-msg">{g.derniere.message}</span>
                  <button type="button" className="discret bouton-icone-texte erreur-vu" aria-label={`${t('marquerVu', langue)} — ${g.derniere.source} ${g.derniere.date}`} onClick={() => setErreursVues((p) => { const m = Array.from(new Set([...p, ...g.cles])); enregistrerErreursVues(m); return m; })}>
                    <Icone nom="coche" /><span>{t('marquerVu', langue)}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="tuiles-3 gf-quote-strip">
        <div className="tuile">
          <b>{syn.fichiers.classe.toLocaleString(locale)}</b><small>{t('documentsClasses', langue)}</small>
          {(syn.fichiers.traitesAujourdhui > 0 || avancement !== null) && <span className="d ok">{syn.fichiers.traitesAujourdhui > 0 ? `+${syn.fichiers.traitesAujourdhui} ${t('aujourdhuiCourt', langue)}` : ''}{syn.fichiers.traitesAujourdhui > 0 && avancement !== null ? ' · ' : ''}{avancement !== null ? `${avancement.pourcentage.toLocaleString(locale)} %` : ''}</span>}
        </div>
        <div className="tuile">
          <b>{syn.gmail.totalTries.toLocaleString(locale)}</b><small>{t('filsTries', langue)}</small>
          {(syn.gmail.triesAujourdhui > 0 || (archivesMesurees && archivesJour > 0)) && <span className="d ok">+{syn.gmail.triesAujourdhui > 0 ? syn.gmail.triesAujourdhui : archivesJour} {t('aujourdhuiCourt', langue)}</span>}
        </div>
        <div className="tuile">
          <b>{jaugeBudget !== null && coutAffiche !== null ? formaterMontant(coutAffiche, locale) : '—'}</b>
          <small>{t('coutMoisCourt', langue)} · {formaterMontant(BUDGET_CROISIERE, locale, 0)}{jaugeBudget !== null ? ` · ${jaugeBudget.pctReel} %` : ''}</small>
          {jaugeBudget !== null && <div className="jauge" role="img" aria-label={`${formaterMontant(coutAffiche!, locale)} / ${formaterMontant(BUDGET_CROISIERE, locale, 0)}`}><i className={jaugeBudget.niveau === 'crit' ? 'crit' : jaugeBudget.niveau === 'attn' ? 'pleine' : undefined} style={{ width: `${jaugeBudget.pctBarre}%` }} /></div>}
        </div>
      </div>

      <section className="carte" aria-label={t('plafondsTitre', langue)}>
        <h2>{t('plafondsTitre', langue)}</h2>
        <div className="etat-lignes">
          <BarrePlafond libelle={t('rythmeJourLibelle', langue)} jauge={jaugeTempsGoogle} texte={jaugeTempsGoogle ? `${syn.quotasCouts.tickTempsJourMin!.toLocaleString(locale)} / ${tickPlafondMin.toLocaleString(locale)} min · ${jaugeTempsGoogle.pctReel.toLocaleString(locale)} %` : undefined} />
          {jaugeGmailJour && syn.gmail.jauges.fond && <BarrePlafond libelle={t('triGmailJourLibelle', langue)} jauge={jaugeGmailJour} texte={`${syn.gmail.jauges.fond.lus.toLocaleString(locale)} / ${jaugeGmailJour.plafond.toLocaleString(locale)} · ${jaugeGmailJour.pctReel.toLocaleString(locale)} %`} />}
          {jaugeBudget && coutAffiche !== null && <BarrePlafond libelle={t('coutMoisLibelle', langue)} jauge={jaugeBudget} texte={`${formaterMontant(coutAffiche, locale)} / ${formaterMontant(BUDGET_CROISIERE, locale, 0)} · ${jaugeBudget.pctReel.toLocaleString(locale)} %`} />}
        </div>
        {passesEnCours.length > 0 && (
          <div className="etat-sousbloc">
            <h3>{t('enCoursMaintenantTitre', langue)}</h3>
            <div className="etat-lignes">
              {passesEnCours.map((op) => {
                const jOp = op.base !== undefined && op.base !== null && op.base > 0 && op.traites !== undefined ? calculerJaugePlafond(op.traites, op.base) : null;
                return <BarrePlafond key={op.cle} libelle={op.operation} jauge={jOp} tonForce="cat" suite={op.dernierePasse || undefined} texte={jOp && op.traites !== undefined ? `${op.traites.toLocaleString(locale)} / ${op.base!.toLocaleString(locale)} · ${jOp.pctReel.toLocaleString(locale)} %` : undefined} />;
              })}
            </div>
          </div>
        )}
      </section>

      <section className="carte" aria-label={t('statutsIndexTitre', langue)}>
        <h2>{t('statutsIndexTitre', langue)}</h2>
        {avancement !== null && (
          <div className="avancement-bloc">
            <div className="avancement-entete">
              <span><b>{t('avancementClassement', langue)}</b></span>
              <span className="etat-valeur"><span className={`pastille ${avancement.restants === 0 ? 'ok' : 'cat'}`}>{`${avancement.pourcentage.toLocaleString(locale)} %`}</span><span className="variante">{`${avancement.traites.toLocaleString(locale)} / ${avancement.total.toLocaleString(locale)}`}{avancement.restants > 0 ? ` · ${t('avancementRestants', langue).replace('{n}', avancement.restants.toLocaleString(locale))}` : ''}</span></span>
            </div>
            <div className="jauge" aria-hidden="true"><i className="ok" style={{ width: `${avancement.pourcentage}%` }} /></div>
          </div>
        )}
        <GrilleStatuts cellules={cellulesDrive} langue={langue} locale={locale} />
        <div className="etat-sousbloc"><h3>{t('triGmailLibelle', langue)}</h3><GrilleStatuts cellules={cellulesGmail} langue={langue} locale={locale} /></div>
      </section>

      <details className="carte" aria-label={t('fileRevueTitre', langue)}>
        <summary><span>{t('fileRevueTitre', langue)} · {syn.fileRevue.total.toLocaleString(locale)}</span></summary>
        <div className="etat-revue-carte">
          {syn.fileRevue.total === 0 && <p className="revue-tout-bon"><span className="pastille ok">{t('toutEstAJour', langue)}</span></p>}
          <div className="etat-lignes">{lignesRevue.map(([cle, val, cls]) => <div key={cle} className="etat-ligne"><span>{t(cle, langue)}</span><span className="etat-valeur"><b className={cls}>{val}</b></span></div>)}</div>
          {onAller && (syn.fileRevue.suspects + syn.fileRevue.aVerifier + syn.fileRevue.importants > 0 || syn.fileRevue.aVerifier + (syn.fileRevue.reorgPropositions ?? 0) + (syn.fileRevue.videsCandidats ?? 0) > 0) && (
            <div className="etat-actions-revue">
              {syn.fileRevue.suspects + syn.fileRevue.aVerifier + syn.fileRevue.importants > 0 && <button type="button" className="discret bouton-icone-texte" onClick={() => onAller('aujourdhui')}><span>{t('ouvrirAujourdhui', langue)}</span><Icone nom="chevron" /></button>}
              {syn.fileRevue.aVerifier + (syn.fileRevue.reorgPropositions ?? 0) + (syn.fileRevue.videsCandidats ?? 0) > 0 && <button type="button" className="discret bouton-icone-texte" onClick={() => onAller('documents')}><span>{t('ouvrirDocuments', langue)}</span><Icone nom="chevron" /></button>}
            </div>
          )}
        </div>
      </details>

      <details className="carte" aria-label={t('actionsRecentesTitre', langue)}>
        <summary><span>{t('actionsRecentesTitre', langue)} · {actionsRecentes.length.toLocaleString(locale)}</span></summary>
        {retourAction && <p className={retourAction.type === 'erreur' ? 'erreur bandeau-erreur' : 'ok bandeau-ok'} role={retourAction.type === 'erreur' ? 'alert' : 'status'}>{retourAction.texte}</p>}
        {actionsRecentes.length === 0 ? <p className="variante">{t('aucuneActionRecente', langue)}</p> : (
          <div className="actions-liste">
            {actionsRecentes.map((a) => (
              <div key={a.id} className="action-item">
                {a.horodatage && <span className="date">{a.horodatage}</span>}
                <span className="pastille douce">{LIBELLES_ACTIONS[a.type] ? t(LIBELLES_ACTIONS[a.type], langue) : a.type || '—'}</span>
                <span className="action-resume">{a.resume || a.cible}</span>
                <span className={`pastille ${a.statut === 'annulé' || annuleesSet.has(a.id) ? 'douce' : 'ok'}`}>{a.statut === 'annulé' || annuleesSet.has(a.id) ? t('actionStatutAnnule', langue) : t('actionStatutApplique', langue)}</span>
                {a.annulable && a.statut !== 'annulé' && !annuleesSet.has(a.id) && <button type="button" className="discret bouton-icone-texte action-annuler" disabled={actionEnCours !== ''} aria-busy={actionEnCours === a.id} aria-label={`${t('annulerAction', langue)} — ${a.resume || a.cible}`} onClick={() => void gererAnnulationAction(a)}><span>{actionEnCours === a.id ? t('annulationEnCours', langue) : t('annulerAction', langue)}</span></button>}
              </div>
            ))}
          </div>
        )}
      </details>
    </div>
  );
}
