# ADR-0082 — Règle absolue Veille-IA (silence total, zéro boîte de réception, zéro Drive)

- **Statut** : **accepté le 10/12/2026** (demande explicite du propriétaire le 10/12/2026 ; audit comparatif lecture seule sur > 20 fils réels Gmail avant activation).
- **Complète** : ADR-0012 / ADR-0050 / ADR-0075 / ADR-0076 (tri Gmail natif), ADR-0081 (règles et libellés). **Inchangés** : ADR-0007 (aucun corps persisté, données publiques/fictives seules dans le dépôt), garde-fous §1 (`docs/claude/01-principes.md`, zéro suppression Gmail, `04 · Immigration` sanctuarisé).

## 1. Contexte et objectif

Le propriétaire s’abonne à de nombreuses infolettres de veille technologique/IA via un alias dédié (`+veilleia@`) ou sur son adresse principale. Dans le flux Gmail actuel :
- Le tri généraliste lit le sujet/corps via LLM, peut poser des libellés erronés (ex. `Sécurité/Validation` sur un code d’inscription, `À vérifier`, `⚠️ Suspect`, `⏰ À traiter`), laisser les messages non lus en boîte ou remonter des pièces jointes vers Drive.
- L’apprentissage d’importance (`Fiche.gs`) et le résumé hebdomadaire (`Resume.gs`) peuvent être bruités par ces flux de lecture passive.

**Objectif** : appliquer une **règle absolue, déterministe et prioritaire** à tout courriel adressé à `+veilleia@` ainsi qu’aux infolettres de veille IA listées ou Substacks IA, garantissant :
1. Pose immédiate du libellé `Veille-IA` seul (aucun libellé d’action/sécurité/alerte).
2. Archivage immédiat (retrait de la boîte de réception) et marquage comme **lu** (`markRead`).
3. Retrait immédiat du statut **Important** (`markUnimportant`) et de toute étoile (`unstar`).
4. **Zéro** brouillon, **zéro** rappel Agenda, **zéro** appel LLM, **zéro** fiche d’importance, **zéro** résumé hebdo, et **zéro** enregistrement de pièce jointe dans Google Drive.

## 2. Décision

### 2.1 Détection déterministe prioritaire (`CONFIG.VEILLE_IA_*`, `src/TriGmail.gs`)
Avant toute heuristique phishing, tout appel LLM ou toute prise de pièce jointe Drive :
1. **Alias dédié (`+veilleia`)** : tout message dont `To`, `Cc`, `Delivered-To` ou `X-Original-To` contient le tag `+veilleia@` (insensible à la casse), ou dont le fil porte déjà le libellé `Veille-IA`, est traité sans exception comme `Veille-IA` — y compris les messages de bienvenue, confirmations d’abonnement, codes ou éditions.
2. **Publications IA et Substacks IA (hors envois du propriétaire et hors zone protégée)** : si l’expéditeur/sujet/`List-Id` correspond à l’une des sources configurées (`CONFIG.VEILLE_IA_SOURCES`) ou à une infolettre `substack.com` portant un mot-clé IA/robotique (`CONFIG.VEILLE_IA_SUBSTACK_MOTIFS`), le fil est également routé en `Veille-IA`.
   - Contre-garde : tout envoi du propriétaire ou fil touchant la zone protégée (immigration/fiscalité) ne passe pas par l’heuristique de domaine/mot-clé (seul l’alias explicite `+veilleia@` ou le libellé déjà posé prime).
3. **Infolettres officielles Google IA/Tech sur adresse principale (`estInfolettreGoogleVeilleIa_`)** :
   - Cible `@blog.google`, `@deepmind.com` (avec signal infolettre) et `@google.com` (exige **à la fois** un éditeur IA/Tech dans `VEILLE_IA_GOOGLE_EDITEURS` et un signal éditorial `List-Unsubscribe`/`List-Id`/mot-clé infolettre dans `VEILLE_IA_GOOGLE_SIGNAUX`).
   - Exclut explicitement les expéditeurs et sujets transactionnels/sécurité/facturation/rapports demandés (`accounts.google.com`, `firebase`, `billing`, `payments`, `googleplay`, `workspace-deepresearch`, `cloudplatform-noreply`, « Deep Research report ready », « Your report: », alertes sécurité, factures, essais gratuits, et courriels 1-à-1 `@deepmind.com`).

### 2.2 Ordre strict des actions Gmail (`appliquerSilenceVeilleIa_`, `scanVeilleIa_`)
1. Poser le libellé `Veille-IA` (jamais `⏰ À traiter`, `À vérifier`, `⚠️ Suspect`).
2. Retirer de la boîte de réception (`moveToArchive`) et marquer lu (`markRead`).
3. Retirer `Important` (`markUnimportant`) et retirer toute étoile (`unstarMessages` / `unstar`).
4. Inscrire l’état idempotent dans `Index` sous `domaine = 'Veille-IA'` sans `important|`, sans `brouillon|`, sans `infolettre-desabo` et sans `TriAppris`.

Un scan dédié `scanVeilleIa_` s’exécute en tête de `trierFilsGmail_` (après `appliquerPasSuspect_`, avant `scanAvantTri_`) sur `CONFIG.VEILLE_IA_REQUETE` pour rattraper aussi tout fil `+veilleia` / `Veille-IA` déjà archivé ou hors des 30 jours non triés mais resté non lu, important ou étoilé.

### 2.3 Zéro Drive, zéro notification, zéro résumé
- `src/Main.gs` (`traiterFil_`, `traiterGmailHistorique_`) : arrêt immédiat (`return 0` / `continue`) dès qu’un fil matche `estFilVeilleIa_` — aucune pièce jointe n’est extraite ni copiée vers Google Drive.
- `src/Fiche.gs` (`apprendreFiche_`) et `src/Resume.gs` (`newslettersJamaisLues_`) : ignorent tout fil `estFilVeilleIa_`.
- `src/Libelles.gs` : `Veille-IA` est protégé contre tout remplacement ou suppression automatique.
- `src/TriGmail.gs` : aucun brouillon, aucun rappel Agenda, aucune entrée `important|` ni alerte.

### 2.4 Sanctuaire Drive « Observatoire IA — Sources Notebook »
- `CONFIG.DOSSIERS_INTACTS_DRIVE` protège `Observatoire IA — Sources Notebook` (normalisation insensible à la casse, aux accents et aux tirets `—`/`-`/`_`) :
  - `src/Maintenance.gs` (`estDossierIntactDrive_`, `chaineMonteVersProtege_`) : tout fichier ou sous-dossier descendant de ce dossier est vu comme protégé par `aParentProtege_` (abstention de tout déplacement/renommage/réorganisation dans `VeilleDrive`, `Maintenance`, `Consolidation`, `Reorg`, `Migration`, `Reset`, etc.).
  - `src/Reset.gs` (`estExcluDuReset_`) et `src/VeilleDrive.gs` (`estDossierExcluRacineVeille_`, `estSousZoneSystemeVeille_`) : ignorent le dossier et son contenu (jamais déplacé vers `00 · À trier` ni réorganisé).

## 3. Impact quotas, coûts, sécurité et zéro-PII
- **Coût LLM** : nul (0 appel LLM ; économise des appels sur toutes les infolettres reçues).
- **Quota Gmail** : au plus 1 `GmailApp.search` dédiée par tick quand aucun fil `+veilleia` n’attend ; zéro écriture inutile si le fil est déjà étiqueté `Veille-IA`, hors boîte, lu, non important et sans étoile.
- **Sécurité (`surface-gmail-ecriture.test.js`)** : aucune nouvelle API interdite (`moveToTrash`, `moveToSpam`, `removeFromThread`, `deleteLabel`, `Gmail.Users`, API REST).
- **Zéro PII (`AGENTS.md` / `driveai.md`)** : l’adresse personnelle complète du propriétaire n’apparaît nulle part dans le code, les tests, les ADR ni l’historique git ; seul le tag générique `+veilleia` est codé en dur.

## 4. Plan de validation
- Audit lecture seule sur ≥ 20 fils réels Gmail (courriels `+veilleia`, infolettres IA et courriels normaux/alertes Firebase non-IA).
- Suite complète `test/veille-ia.test.js` + `npm run lint && npm test && node --test test/e2e/flux-moteur.e2e.test.js`.
- Nettoyage immédiat des courriels `+veilleia` existants en boîte et vérification post-déploiement en production.
