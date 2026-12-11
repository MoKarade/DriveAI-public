# GEMINI.md — DriveAI (`DriveAI-public`)

## Architecture unifiée (Écosystème Hubperso)
- **Moteur Apps Script (`src/*.gs`)** : tri Gmail, classification et routage Drive 100 % Gemini (`Gemini.gs`), métadonnées uniquement (`ADR-0007`, 0 texte brut), sanctuaires en lecture seule (`04 · Immigration`, `Observatoire IA`, `Anna`).
- **Base Firestore dédiée** : `databases/driveai` dans le projet maître `ecosystem-hubperso` (`state/engine`, `signaux/{fileId}`, `copilote/{cardId}`, `entites/{slug}`, `liens/{id}`, `mailBrain/state`, `actions/{id}`, `rapports/paies`), synchronisée en temps réel depuis la Google Sheet `DriveAI — État` + pont `WebApp.gs`.
- **Événements `ecosystem-bus/events`** : fiches de paie / T4 / RL-1 / RL-31, hausses de factures (`>= 10 %` et `>= 5 $`), remboursements `a-reclamer`, factures véhicule (`03 · Logement & véhicule/Véhicule`).
- **Cloud Run Proxy (`cloudrun/proxy/`)** : Node 24 ESM (`node:24-alpine`, utilisateur non-root `node`), embarquant `mcp-core`, 5 outils MCP (`driveai_overview`, `driveai_copilote`, `driveai_taxonomy`, `driveai_mail_brain`, `driveai_manage_engine_and_actions`), 0 appel `copilote-question`, et `/api/ai/generate` sous `aiSpendGuard`.
- **Application web (`app/`)** : React 19 + Vite 8 + TypeScript, Firebase Auth SSO (`OWNER_UID`), App Check, Firestore `driveai`, et `/api/ai/generate` (zéro clé Gemini côté client).

## Commandes
- Tests moteur V8 : `npm test`
- Lint syntaxe `.gs` : `npm run lint`
- Typecheck & build app : `npm run typecheck && npm run build`
- Tests app : `npm --prefix app test`
- Tests proxy MCP : `npm --prefix cloudrun/proxy test`
