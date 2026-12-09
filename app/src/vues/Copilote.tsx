/**
 * Copilote.tsx — espace Assistant IA épuré au centre, avec 3 panneaux repliés par défaut
 * à la demande (`À faire`, `Règles`, `Activité`) préservant toutes les capacités Copilote.
 */

import { Fragment, useState, type FormEvent } from 'react';
import type { Section } from '../navigation';
import { useEtatGlobal } from '../etatGlobal';
import {
  annulerActionMoteur,
  creerPackCopilote,
  demanderPassageMoteur,
  executerDecisionCopilote,
  gererRegleCopilote,
  majChecklistCopilote,
  poserQuestionCopilote,
  type DecisionCopilote,
  type ReponseCopilotePack,
} from '../google';
import { BanniereErreur, EntetePage, IndicateurChargement } from '../composants/UI';
import { Fiche360 } from '../composants/Fiche360';
import { Icone, type NomIcone } from '../composants/Icone';
import { RenduVisuelAssistant } from '../composants/RenduVisuelAssistant';
import {
  SUGGESTIONS_ASSISTANT,
  estRequeteAnalytiqueLocale,
  fusionnerReponseAssistant,
  repondreLocalementAssistant,
  validerActionAssistant,
  type ActionProposeeAssistant,
  type MessageAssistant,
} from '../assistant';
import {
  construireActionsSemaine,
  construireFiches360,
  construireVueSignauxCopilote,
  extraireExclusionsSignauxCopilote,
  extraireMouvementsDrive,
  fileIdsPourChecklist,
  filtrerMouvementsDrive,
  formaterMontantSignal,
  interpreterCartesCopilote,
  interpreterChecklistsCopilote,
  interpreterEntites,
  interpreterLiens,
  interpreterReglesCopilote,
  interpreterSignaux,
  liensPourCarte,
  peutPasserEnAuto,
  syntheseSemaineCopilote,
  urlDriveSure,
  type CarteCopilote,
  type CategorieMouvementDrive,
  type ChecklistCopilote,
  type FiltreMouvementDrive,
  type MouvementDrive,
  type RegleCopilote,
  type SignalRepli,
  type TypeCarteCopilote,
} from '../copilote';
import { formaterDateCourte } from '../explorateur';
import { t, type CleTexte, type Langue } from '../i18n';

type PanneauCopilote = 'afaire' | 'regles' | 'activite' | null;

const FILTRES: ReadonlyArray<{ id: FiltreMouvementDrive; cle: CleTexte }> = [
  { id: 'tous', cle: 'copiloteFiltreTous' },
  { id: 'dossier', cle: 'copiloteFiltreDossiers' },
  { id: 'fichier', cle: 'copiloteFiltreFichiers' },
  { id: 'apprentissage', cle: 'copiloteFiltreApprentissages' },
];
const ICONES_CATEGORIE: Record<CategorieMouvementDrive, NomIcone> = {
  dossier: 'dossier',
  fichier: 'fichier',
  apprentissage: 'coche',
};
const PASTILLES_CATEGORIE: Record<CategorieMouvementDrive, { classe: string; cle: CleTexte }> = {
  dossier: { classe: 'pastille cat', cle: 'copiloteBadgeDossier' },
  fichier: { classe: 'pastille douce', cle: 'copiloteBadgeFichier' },
  apprentissage: { classe: 'pastille ok', cle: 'copiloteBadgeApprentissage' },
};
const TYPES_CARTE_UI: Record<
  TypeCarteCopilote,
  { icone: NomIcone; badge: CleTexte; actionCle?: CleTexte; decision?: DecisionCopilote }
> = {
  cascade: { icone: 'deplacer', badge: 'copiloteTypeCascade', actionCle: 'copiloteActionRegrouper', decision: 'executer' },
  'doublon-dossier': { icone: 'dossier', badge: 'copiloteTypeDoublon', actionCle: 'copiloteActionFusionner', decision: 'executer' },
  'dossier-vide': { icone: 'dossier', badge: 'copiloteTypeVide', actionCle: 'copiloteActionArchiver', decision: 'executer' },
  'alerte-corbeille': { icone: 'alerte', badge: 'copiloteTypeCorbeille', actionCle: 'copiloteActionRestaurer', decision: 'restaurer' },
  'demarche-active': { icone: 'copilote', badge: 'copiloteTypeDemarche' },
  expiration: { icone: 'horloge', badge: 'copiloteTypeExpiration' },
  'piece-manquante': { icone: 'alerte', badge: 'copiloteTypePieceManquante' },
  'facture-hausse': { icone: 'alerte', badge: 'copiloteTypeFactureHausse' },
  'facture-doublon': { icone: 'fichier', badge: 'copiloteTypeFactureDoublon' },
  renouvellement: { icone: 'horloge', badge: 'copiloteTypeRenouvellement' },
  remboursement: { icone: 'coche', badge: 'copiloteTypeRemboursement', actionCle: 'copiloteActionReclame', decision: 'reclame' },
  'retour-garantie': { icone: 'horloge', badge: 'copiloteTypeRetourGarantie' },
};

function metaMouvement(m: MouvementDrive, locale: string): string {
  const dateFormatee = formaterDateCourte(m.date, locale);
  return [m.chemin, m.detail, dateFormatee !== '—' ? dateFormatee : m.date].filter(Boolean).join(' · ');
}

export function Copilote({ langue, onAller }: { langue: Langue; onAller: (s: Section) => void }) {
  const { donnees, rafraichir } = useEtatGlobal();
  const [panneau, setPanneau] = useState<PanneauCopilote>(null);
  const [filtre, setFiltre] = useState<FiltreMouvementDrive>('tous');
  const [enCoursId, setEnCoursId] = useState<string | null>(null);
  const [statutsLocaux, setStatutsLocaux] = useState<Record<string, string>>({});
  const [retour, setRetour] = useState<{ texte: string; actionIds: string[] } | null>(null);
  const [erreurAction, setErreurAction] = useState('');
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<MessageAssistant[]>([]);
  const [cochesLocaux, setCochesLocaux] = useState<Record<string, boolean>>({});
  const [packsCrees, setPacksCrees] = useState<Record<string, ReponseCopilotePack>>({});
  const [phraseRegle, setPhraseRegle] = useState('');
  const [reglesLocaux, setReglesLocaux] = useState<Record<string, { auto?: boolean; supprime?: boolean }>>({});
  const [reglesCreees, setReglesCreees] = useState<RegleCopilote[]>([]);
  if (!donnees) return <IndicateurChargement langue={langue} />;
  const donneesActives = donnees;

  const locale = langue === 'fr' ? 'fr-CA' : 'en-CA';
  const tousMouvements = extraireMouvementsDrive(donneesActives, { limite: Number.MAX_SAFE_INTEGER });
  const synthese = syntheseSemaineCopilote(tousMouvements);
  const mouvements = tousMouvements.slice(0, 50);
  const visibles = filtrerMouvementsDrive(mouvements, filtre);
  const liens = interpreterLiens(donneesActives.liensBrut);
  const signaux = interpreterSignaux(donneesActives.signauxBrut);
  const vue = construireVueSignauxCopilote(
    interpreterCartesCopilote(donneesActives.copiloteBrut),
    signaux,
    statutsLocaux,
    undefined,
    extraireExclusionsSignauxCopilote(donneesActives.copiloteBrut),
  );
  const checklists = interpreterChecklistsCopilote(donneesActives.copiloteBrut, cochesLocaux);
  const fiches = construireFiches360({
    index: donneesActives.index,
    signaux,
    liens,
    entites: interpreterEntites(donneesActives.entitesBrut),
  });
  const reglesBase = interpreterReglesCopilote(donneesActives.copiloteBrut, reglesLocaux);
  const idsBase = new Set(reglesBase.map((r) => r.id));
  const regles = [
    ...reglesCreees
      .filter((r) => !idsBase.has(r.id) && !reglesLocaux[r.id]?.supprime)
      .map((r) => ({ ...r, auto: reglesLocaux[r.id]?.auto ?? r.auto })),
    ...reglesBase,
  ];
  const actionsSemaine = construireActionsSemaine({ vueSignaux: vue, checklists, regles, fiches });
  const repliExp = vue.signauxRepli.filter((s) => s.section === 'expiration');
  const repliArg = vue.signauxRepli.filter((s) => s.section === 'argent');
  const totalArgent = vue.totauxAReclamer.map((x) => formaterMontantSignal(x.montant, x.devise, locale)).join(' + ');
  const nbAFaire =
    vue.propositions.length
    + vue.expirations.length
    + vue.factures.length
    + vue.argent.length
    + vue.signauxRepli.length
    + checklists.filter((c) => !c.termine).length;

  async function executer(cle: string, fn: () => Promise<void>) {
    if (enCoursId) return;
    setEnCoursId(cle);
    setErreurAction('');
    try {
      await fn();
      void rafraichir(true).catch(() => {});
    } catch (e) {
      setErreurAction(String(e));
    } finally {
      setEnCoursId(null);
    }
  }

  const agir = (id: string, decision: DecisionCopilote) =>
    executer(id, async () => {
      setRetour(null);
      const rep = await executerDecisionCopilote(id, decision);
      if (rep.statut) setStatutsLocaux((prev) => ({ ...prev, [id]: rep.statut! }));
      setRetour({ texte: rep.message || t('copiloteActionOk', langue), actionIds: rep.actionIds ?? [] });
    });

  const annulerDerniere = (actionIds: string[]) =>
    actionIds.length
      ? executer('undo', async () => {
          for (const aid of actionIds) await annulerActionMoteur(aid);
          setRetour({ texte: t('actionAnnuleeOk', langue), actionIds: [] });
        })
      : Promise.resolve();

  function envoyerQuestion(texteBrut: string) {
    const q = texteBrut.trim().slice(0, 600);
    if (!q || enCoursId) return;
    setQuestion('');
    const idUser = `u-${Date.now()}-${messages.length}`;
    const idRep = `a-${Date.now()}-${messages.length + 1}`;
    const historique = messages.slice(-6).map((m) => ({ role: m.role, texte: m.texte.slice(0, 300) }));

    if (estRequeteAnalytiqueLocale(q)) {
      const local = repondreLocalementAssistant(q, donneesActives, langue);
      setMessages((prev) => [
        ...prev,
        { id: idUser, role: 'user', texte: q },
        {
          id: idRep,
          role: 'assistant',
          texte: local.reponse,
          sourceMode: 'local',
          visuel: local.visuel,
          actions: local.actions,
        },
      ]);
      return;
    }

    setMessages((prev) => [...prev, { id: idUser, role: 'user', texte: q }]);
    void executer('question', async () => {
      const rep = await poserQuestionCopilote(q, historique.length > 0 ? historique : undefined);
      const fusion = fusionnerReponseAssistant(q, donneesActives, langue, rep);
      setMessages((prev) => [
        ...prev,
        {
          id: idRep,
          role: 'assistant',
          texte: fusion.texte,
          sourceMode: fusion.sourceMode,
          modele: fusion.modele,
          visuel: fusion.visuel,
          sources: fusion.sources,
          actions: fusion.actions,
        },
      ]);
    });
  }

  const soumettreQuestion = (e: FormEvent) => {
    e.preventDefault();
    envoyerQuestion(question);
  };

  function executerActionAssistant(act: ActionProposeeAssistant) {
    if (!validerActionAssistant(act)) return;
    if (act.type === 'ouvrir-vue') {
      const vueCible = String(act.params.vue) as Section;
      onAller(vueCible);
      return;
    }
    if (act.type === 'lancer-passage') {
      void executer('passage-assistant', async () => {
        const msg = await demanderPassageMoteur();
        setRetour({ texte: msg, actionIds: [] });
      });
      return;
    }
    if (act.type === 'executer-carte') {
      const id = String(act.params.id ?? '');
      const decision = (act.params.decision ? String(act.params.decision) : 'executer') as DecisionCopilote;
      void agir(id, decision);
      return;
    }
    if (act.type === 'creer-pack') {
      const pack = String(act.params.pack ?? '');
      const fids = Array.isArray(act.params.fileIds) ? act.params.fileIds : undefined;
      const titre = typeof act.params.titre === 'string' ? act.params.titre : undefined;
      void lancerPack(`asst-${pack}`, pack, fids, titre);
      return;
    }
    if (act.type === 'creer-regle') {
      const phrase = String(act.params.phrase ?? '').trim();
      void executer('regle-asst', async () => {
        const rep = await gererRegleCopilote({ mode: 'creer', phrase });
        if (rep.regleId) {
          setReglesCreees((prev) => [
            {
              id: rep.regleId!,
              phrase,
              domaine: '',
              chemin: '',
              auto: Boolean(rep.auto),
              validations: 0,
              statut: rep.auto ? 'auto' : 'proposé',
              canal: 'les-deux',
              action: 'deplacer',
              zoneProtegee: false,
            },
            ...prev.filter((x) => x.id !== rep.regleId),
          ]);
        }
        setRetour({ texte: rep.message || t('copiloteActionOk', langue), actionIds: [] });
      });
    }
  }

  const basculerCheck = (c: ChecklistCopilote, cle: string, coche: boolean) =>
    executer(`chk-${c.id}-${cle}`, async () => {
      const rep = await majChecklistCopilote({ checklistId: c.id, demarche: c.demarche, item: cle, coche });
      setCochesLocaux((prev) => ({ ...prev, [`${c.id}|${cle}`]: coche }));
      setRetour({ texte: rep.message || t('copiloteActionOk', langue), actionIds: [] });
    });

  const lancerPack = (cle: string, pack: string, fileIds?: string[], titre?: string) =>
    executer(`pack-${cle}`, async () => {
      const rep = await creerPackCopilote({ pack, ...(fileIds?.length ? { fileIds } : {}), ...(titre ? { titre } : {}) });
      setPacksCrees((prev) => ({ ...prev, [cle]: rep }));
      setRetour({ texte: rep.message || t('copiloteActionOk', langue), actionIds: [] });
    });

  const soumettreRegle = (e: FormEvent) => {
    e.preventDefault();
    const p = phraseRegle.trim().slice(0, 240);
    if (p.length >= 5) {
      void executer('regle-creer', async () => {
        const rep = await gererRegleCopilote({ mode: 'creer', phrase: p });
        setPhraseRegle('');
        if (rep.regleId) {
          setReglesCreees((prev) => [
            {
              id: rep.regleId!,
              phrase: p,
              domaine: '',
              chemin: '',
              auto: Boolean(rep.auto),
              validations: 0,
              statut: rep.auto ? 'auto' : 'proposé',
              canal: 'les-deux',
              action: 'deplacer',
              zoneProtegee: false,
            },
            ...prev.filter((x) => x.id !== rep.regleId),
          ]);
        }
        setRetour({ texte: rep.message || t('copiloteActionOk', langue), actionIds: [] });
      });
    }
  };

  const agirRegle = (r: RegleCopilote, mode: 'basculer-auto' | 'supprimer-auto') =>
    executer(`reg-${r.id}`, async () => {
      const rep = await gererRegleCopilote({ mode, regleId: r.id });
      setReglesLocaux((prev) => ({
        ...prev,
        [r.id]: mode === 'supprimer-auto' ? { supprime: true } : { auto: rep.auto ?? !r.auto },
      }));
      setRetour({ texte: rep.message || t('copiloteActionOk', langue), actionIds: [] });
    });

  const rendreRepli = (s: SignalRepli) => (
    <article key={s.id} className="prop-carte">
      <div className="prop-tete">
        <Icone nom={s.section === 'expiration' ? 'horloge' : 'coche'} className="accent" />
        <b>{s.titre}</b>
        <span className="sp" />
        {s.montant ? <span className="pastille ok">{formaterMontantSignal(s.montant, s.devise, locale)}</span> : null}
        <span className="pastille douce">
          {t(s.section === 'expiration' ? 'copiloteTypeExpiration' : 'copiloteAReclamerBadge', langue)}
        </span>
      </div>
      {s.chemin && <div className="prop-chemin">{s.chemin}</div>}
      <div className="prop-actions">
        <a className="bouton-ligne" href={s.lienDrive} target="_blank" rel="noreferrer">
          {t('copiloteOuvrirFichier', langue)} <Icone nom="externe" className="chev" />
        </a>
      </div>
    </article>
  );

  const rendreCarte = (c: CarteCopilote) => {
    const cfg = TYPES_CARTE_UI[c.type];
    const assoc = liensPourCarte(c, liens);
    const echs = Array.isArray(c.action.echeances) ? c.action.echeances : [];
    return (
      <article key={c.id} className="prop-carte">
        <div className="prop-tete">
          <Icone nom={cfg.icone} className="accent" />
          <b>{c.titre}</b>
          <span className="sp" />
          <span className="pastille douce">{t(cfg.badge, langue)}</span>
          {c.statut === 'auto' && <span className="pastille ok">{t('copiloteBadgeAuto', langue)}</span>}
        </div>
        {(c.chemin || c.domaine) && <div className="prop-chemin">{c.chemin || c.domaine}</div>}
        {c.type === 'demarche-active' && (
          <>
            <small>
              {t('copiloteDemarcheResume', langue)
                .replace('{docs}', String(c.action.nbDocs ?? (c.action.ids?.length || 0)))
                .replace('{mails}', String(c.action.tids?.length || assoc.length))}
              {echs.length ? ` · ${echs.join(', ')}` : ''}
            </small>
            {assoc.length > 0 && (
              <div className="copilote-liens">
                {assoc.map((l) => (
                  <a
                    key={`${l.threadId}|${l.fileId}`}
                    className="bouton-ligne"
                    href={`https://drive.google.com/file/d/${encodeURIComponent(l.fileId)}/view`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {l.fichier || l.expediteur} <Icone nom="externe" className="chev" />
                  </a>
                ))}
              </div>
            )}
          </>
        )}
        <div className="prop-actions">
          {cfg.actionCle && cfg.decision && (
            <button type="button" className="bouton-ligne" disabled={enCoursId !== null} onClick={() => void agir(c.id, cfg.decision!)}>
              {t(cfg.actionCle, langue)}
            </button>
          )}
          {c.type !== 'demarche-active' && c.action.fileId && (
            <a
              className="bouton-ligne"
              href={`https://drive.google.com/file/d/${encodeURIComponent(c.action.fileId)}/view`}
              target="_blank"
              rel="noreferrer"
            >
              {t('copiloteOuvrirFichier', langue)} <Icone nom="externe" className="chev" />
            </a>
          )}
          <button type="button" className="bouton-ligne" disabled={enCoursId !== null} onClick={() => void agir(c.id, 'ignorer')}>
            {t('copiloteActionIgnorer', langue)}
          </button>
          {c.statut === 'auto' ? (
            <button type="button" className="bouton-ligne" disabled={enCoursId !== null} onClick={() => void agir(c.id, 'desactiver-auto')}>
              {t('copiloteDesactiverAuto', langue)}
            </button>
          ) : peutPasserEnAuto(c) ? (
            <button type="button" className="bouton-ligne" disabled={enCoursId !== null} onClick={() => void agir(c.id, 'passer-auto')}>
              {t('copilotePasserAuto', langue)}
            </button>
          ) : null}
        </div>
      </article>
    );
  };

  const basculerPanneau = (cible: Exclude<PanneauCopilote, null>) => {
    setPanneau((cur) => (cur === cible ? null : cible));
  };

  return (
    <div className="colonnes copilote-vue assistant-page">
      <EntetePage
        etiquette="DriveAI"
        titre={t('copilote', langue)}
        actions={
          <div className="assistant-pilules" role="group" aria-label={t('copilote', langue)}>
            <button
              type="button"
              className={'gf-chip' + (panneau === 'afaire' ? ' actif' : '')}
              aria-expanded={panneau === 'afaire'}
              onClick={() => basculerPanneau('afaire')}
            >
              <span>{t('assistantPiluleAFaire', langue)}</span>
              {nbAFaire > 0 && <span className="badge">{nbAFaire}</span>}
            </button>
            <button
              type="button"
              className={'gf-chip' + (panneau === 'regles' ? ' actif' : '')}
              aria-expanded={panneau === 'regles'}
              onClick={() => basculerPanneau('regles')}
            >
              <span>{t('assistantPiluleRegles', langue)}</span>
              {regles.length > 0 && <span className="badge">{regles.length}</span>}
            </button>
            <button
              type="button"
              className={'gf-chip' + (panneau === 'activite' ? ' actif' : '')}
              aria-expanded={panneau === 'activite'}
              onClick={() => basculerPanneau('activite')}
            >
              <span>{t('assistantPiluleActivite', langue)}</span>
            </button>
          </div>
        }
      />

      <BanniereErreur langue={langue} erreur={erreurAction} onFermer={() => setErreurAction('')} />
      {retour && (
        <p className="bandeau-ok" role="status">
          <span>{retour.texte}</span>
          {retour.actionIds.length > 0 && (
            <button
              type="button"
              className="bouton-ligne"
              disabled={enCoursId !== null}
              onClick={() => void annulerDerniere(retour.actionIds)}
            >
              {t('annulerAction', langue)}
            </button>
          )}
        </p>
      )}

      {panneau === null && (
        <section className="carte assistant-espace" aria-label={t('copilote', langue)}>
          {messages.length === 0 && <p className="explication assistant-intro">{t('assistantIntro', langue)}</p>}

          <div className="puces-actions assistant-suggestions">
            {SUGGESTIONS_ASSISTANT.map((s) => (
              <button
                key={s.id}
                type="button"
                className="puce-action"
                disabled={enCoursId !== null}
                onClick={() => envoyerQuestion(langue === 'fr' ? s.promptFr : s.promptEn)}
              >
                <Icone nom="copilote" className="chev" />
                <span>{langue === 'fr' ? s.labelFr : s.labelEn}</span>
              </button>
            ))}
          </div>

          {messages.length > 0 && (
            <div className="assistant-fil">
              {messages.map((m) => (
                <article key={m.id} className={`assistant-bulle ${m.role}`}>
                  <div className="assistant-bulle-tete">
                    <Icone nom={m.role === 'assistant' ? 'copilote' : 'recherche'} className="accent" />
                    <span className="sp" />
                    {m.role === 'assistant' && (
                      <span className="pastille douce">
                        {t(m.sourceMode === 'ia' ? 'copiloteQuestionIa' : 'copiloteQuestionLocal', langue)}
                      </span>
                    )}
                    {m.modele && <span className="pastille douce">{m.modele}</span>}
                  </div>
                  <p className="assistant-bulle-texte">{m.texte}</p>
                  {m.visuel && <RenduVisuelAssistant visuel={m.visuel} langue={langue} />}
                  {m.sources && m.sources.length > 0 && (
                    <div className="copilote-liens">
                      {m.sources.map((s, i) => {
                        const u = urlDriveSure(s.lien);
                        return u ? (
                          <a key={`${s.fileId ?? i}`} className="bouton-ligne" href={u} target="_blank" rel="noreferrer">
                            {s.nom} <Icone nom="externe" className="chev" />
                          </a>
                        ) : (
                          <span key={`${s.fileId ?? i}`} className="pastille douce">{s.nom}</span>
                        );
                      })}
                    </div>
                  )}
                  {m.actions && m.actions.length > 0 && (
                    <div className="prop-actions">
                      {m.actions.filter(validerActionAssistant).map((act, idx) => (
                        <button
                          key={`${act.type}-${idx}`}
                          type="button"
                          className="bouton-ligne"
                          disabled={enCoursId !== null}
                          onClick={() => executerActionAssistant(act)}
                        >
                          {act.libelle}
                        </button>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}

          <form className="recherche assistant-envoi" onSubmit={soumettreQuestion}>
            <Icone nom="copilote" className="chev" />
            <input
              type="search"
              maxLength={600}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t('copiloteQuestionPlaceholder', langue)}
              aria-label={t('copiloteQuestionPlaceholder', langue)}
            />
            {messages.length > 0 && (
              <button
                type="button"
                className="bouton-ligne"
                disabled={enCoursId !== null}
                onClick={() => setMessages([])}
              >
                {t('assistantNouvelleConv', langue)}
              </button>
            )}
            <button type="submit" className="recherche-soumettre" disabled={enCoursId !== null || !question.trim()}>
              {t('copiloteQuestionBtn', langue)}
            </button>
          </form>
        </section>
      )}

      {panneau === 'afaire' && (
        <div className="copilote-cartes">
          <section className="carte">
            <h2>{t('copiloteSemaineTitre', langue)}</h2>
            <div className="tuiles-3">
              <div className="tuile"><b>{synthese.totalMouvements}</b><small>{t('copiloteStatMouvements', langue)}</small></div>
              <div className="tuile"><b>{synthese.dossiers}</b><small>{t('copiloteStatDossiers', langue)}</small></div>
              <div className="tuile"><b>{synthese.apprentissages}</b><small>{t('copiloteStatApprentissages', langue)}</small></div>
            </div>
            {actionsSemaine.length > 0 && (
              <>
                <p className="explication"><b>{t('copiloteSemaineActions', langue)}</b></p>
                <ul className="copilote-liste">
                  {actionsSemaine.map((a) => (
                    <li key={a.id}>
                      <span className={'pastille ' + (a.priorite === 1 ? 'attn' : a.priorite === 2 ? 'cat' : 'douce')}>P{a.priorite}</span>
                      <span><b>{a.titre}</b>{a.detail ? ` · ${a.detail}` : ''}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="copilote-pied">
              <p className="explication">{t('copiloteSemaineNote', langue)}</p>
              <button type="button" className="bouton-ligne" onClick={() => onAller('documents')}>
                {t('ouvrirDocuments', langue)} <Icone nom="chevron" className="chev" />
              </button>
            </div>
          </section>

          <section className="copilote-cartes">
            <h2 className="titre-liste">
              {t('copiloteProactifTitre', langue)}
              {vue.propositions.length > 0 && <span className="badge">{vue.propositions.length}</span>}
            </h2>
            {vue.propositions.length === 0 ? (
              <p className="explication">{t('copiloteAucuneCarte', langue)}</p>
            ) : (
              <div className="propositions">{vue.propositions.map(rendreCarte)}</div>
            )}
            {[
              { titre: t('copiloteExpirationsTitre', langue), vide: t('copiloteExpirationsVide', langue), items: vue.expirations, repli: repliExp },
              { titre: t('copiloteFacturesTitre', langue), vide: t('copiloteFacturesVide', langue), items: vue.factures, repli: [] as SignalRepli[] },
              { titre: t('copiloteArgentTitre', langue), vide: t('copiloteArgentVide', langue), items: vue.argent, repli: repliArg, total: totalArgent },
            ].map((sec) => (
              <Fragment key={sec.titre}>
                <h2 className="titre-liste">
                  {sec.titre}
                  {(sec.items.length + sec.repli.length) > 0 && <span className="badge">{sec.items.length + sec.repli.length}</span>}
                  {sec.total && <span className="pastille copilote-total-argent">{t('copiloteTotalAReclamer', langue).replace('{total}', sec.total)}</span>}
                </h2>
                {(sec.items.length + sec.repli.length) === 0 ? (
                  <p className="explication">{sec.vide}</p>
                ) : (
                  <div className="propositions">{sec.items.map(rendreCarte)}{sec.repli.map(rendreRepli)}</div>
                )}
              </Fragment>
            ))}
          </section>

          <section className="copilote-cartes">
            <h2 className="titre-liste">
              {t('copiloteChecklistsTitre', langue)}
              {checklists.length > 0 && <span className="badge">{checklists.length}</span>}
            </h2>
            {checklists.length === 0 ? (
              <p className="explication">{t('copiloteChecklistsVide', langue)}</p>
            ) : (
              checklists.map((c) => {
                const packRes = packsCrees[c.id];
                const packUrl = urlDriveSure(packRes?.dossierUrl);
                const fids = fileIdsPourChecklist(c, donneesActives.index);
                return (
                  <article key={c.id} className="prop-carte">
                    <div className="prop-tete">
                      <Icone nom="coche" className="accent" />
                      <b>{c.titre}</b>
                      <span className="sp" />
                      <span className="pastille douce">{c.faits}/{c.total}</span>
                      {c.termine && <span className="pastille ok">{t('copiloteTermineBadge', langue)}</span>}
                    </div>
                    <div className="copilote-checklist">
                      {c.items.map((it) => (
                        <button
                          key={it.cle}
                          type="button"
                          role="checkbox"
                          aria-checked={it.fait}
                          className="copilote-check-item"
                          disabled={enCoursId !== null}
                          onClick={() => void basculerCheck(c, it.cle, !it.fait)}
                        >
                          <span className={'copilote-case' + (it.fait ? ' coche' : '')}>
                            {it.fait && <Icone nom="coche" className="chev" />}
                          </span>
                          <span className="copilote-check-lib">{it.libelle}{it.nb ? ` (${it.nb})` : ''}</span>
                        </button>
                      ))}
                    </div>
                    <div className="prop-actions">
                      {(c.type !== 'changement-vie' || fids.length > 0) && (
                        <button
                          type="button"
                          className="bouton-ligne"
                          disabled={enCoursId !== null}
                          onClick={() => void lancerPack(c.id, c.packCle, fids, c.titre)}
                        >
                          <Icone nom="dossier" className="chev" /> {t('copilotePackBtn', langue)}
                        </button>
                      )}
                      {packUrl && (
                        <a className="bouton-ligne" href={packUrl} target="_blank" rel="noreferrer">
                          {t('copilotePackPret', langue).replace('{n}', String(packRes?.nbRaccourcis ?? 0))} <Icone nom="externe" className="chev" />
                        </a>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </section>

          <Fiche360
            langue={langue}
            locale={locale}
            fiches={fiches}
            enCours={enCoursId !== null}
            packsCrees={packsCrees}
            onCreerPack={(cle, pack, fids, titre) => void lancerPack(cle, pack, fids, titre)}
          />
        </div>
      )}

      {panneau === 'regles' && (
        <section className="copilote-cartes">
          <h2 className="titre-liste">
            {t('copiloteReglesTitre', langue)}
            {regles.length > 0 && <span className="badge">{regles.length}</span>}
          </h2>
          <form className="recherche" onSubmit={soumettreRegle}>
            <Icone nom="plus" className="chev" />
            <input
              type="text"
              maxLength={240}
              value={phraseRegle}
              onChange={(e) => setPhraseRegle(e.target.value)}
              placeholder={t('copiloteReglePlaceholder', langue)}
              aria-label={t('copiloteReglePlaceholder', langue)}
            />
            <button type="submit" className="recherche-soumettre" disabled={enCoursId !== null || phraseRegle.trim().length < 5}>
              {t('copiloteRegleCreer', langue)}
            </button>
          </form>
          {regles.length === 0 ? (
            <p className="explication">{t('copiloteReglesVide', langue)}</p>
          ) : (
            regles.map((r) => (
              <article key={r.id} className="prop-carte">
                <div className="prop-tete">
                  <Icone nom="copilote" className="accent" />
                  <b>{r.phrase}</b>
                  <span className="sp" />
                  <span className="pastille douce">{t('copiloteRegleVal', langue).replace('{n}', String(r.validations))}</span>
                  <span className={r.auto ? 'pastille ok' : 'pastille douce'}>
                    {t(r.auto ? 'copiloteBadgeAuto' : 'copiloteReglePropose', langue)}
                  </span>
                  {r.zoneProtegee && (
                    <span className="pastille attn">
                      <Icone nom="cadenas" className="chev" /> {t('copiloteLectureSeule', langue)}
                    </span>
                  )}
                </div>
                {(r.chemin || r.domaine) && <div className="prop-chemin">{r.chemin || r.domaine}</div>}
                <div className="prop-actions">
                  {!r.zoneProtegee && (
                    <button type="button" className="bouton-ligne" disabled={enCoursId !== null} onClick={() => void agirRegle(r, 'basculer-auto')}>
                      {t(r.auto ? 'copiloteRegleCouper' : 'copiloteRegleActiver', langue)}
                    </button>
                  )}
                  <button type="button" className="bouton-ligne" disabled={enCoursId !== null} onClick={() => void agirRegle(r, 'supprimer-auto')}>
                    {t('copiloteRegleSuppr', langue)}
                  </button>
                </div>
              </article>
            ))
          )}
        </section>
      )}

      {panneau === 'activite' && (
        <section>
          <h2 className="titre-liste">
            {t('copiloteFilTitre', langue)}
            {visibles.length > 0 && <span className="badge">{visibles.length}</span>}
          </h2>
          <div className="gf-chips" role="group" aria-label={t('copiloteFiltresLabel', langue)} style={{ marginBottom: '0.65rem' }}>
            {FILTRES.map((f) => (
              <button
                key={f.id}
                type="button"
                className={'gf-chip' + (filtre === f.id ? ' actif' : '')}
                aria-pressed={filtre === f.id}
                onClick={() => setFiltre(f.id)}
              >
                {t(f.cle, langue)}
              </button>
            ))}
          </div>
          <div className="carte lignes">
            {visibles.length === 0 && (
              <p className="ligne vide">{mouvements.length === 0 ? t('copiloteAucunMouvement', langue) : t('copiloteAucunFiltre', langue)}</p>
            )}
            {visibles.map((m) => {
              const pastille = PASTILLES_CATEGORIE[m.categorie];
              const contenu = (
                <>
                  <Icone nom={ICONES_CATEGORIE[m.categorie]} className={m.categorie === 'dossier' ? 'accent' : undefined} />
                  <span className="t">
                    <b className={m.categorie === 'fichier' ? 'mono' : undefined}>{m.titre}</b>
                    <small>{metaMouvement(m, locale)}</small>
                  </span>
                  <span className="copilote-badges">
                    <span className={pastille.classe}>{t(pastille.cle, langue)}</span>
                    {m.annule && <span className="pastille attn">{t('actionStatutAnnule', langue)}</span>}
                  </span>
                  {m.lienDrive && <Icone nom="externe" className="chev" />}
                </>
              );
              return m.lienDrive ? (
                <a key={m.id} className="ligne" href={m.lienDrive} target="_blank" rel="noreferrer">{contenu}</a>
              ) : (
                <div key={m.id} className="ligne">{contenu}</div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
