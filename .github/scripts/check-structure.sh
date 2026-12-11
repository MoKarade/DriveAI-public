#!/usr/bin/env bash
# Vérifie la présence des fichiers de référence du projet.
set -uo pipefail

ROOT="${1:-.}"

required=(
  GEMINI.md README.md PLAN.md BACKLOG.md HANDOVER.md firebase.json
  docs/ARCHITECTURE.md docs/TAXONOMY.md docs/NAMING.md docs/WORKFLOW.md docs/LESSONS.md docs/DEPLOIEMENT.md
  cloudrun/proxy/server.mjs
  cloudrun/proxy/mcp.mjs
  .github/workflows/ci.yml
)

missing=0
for f in "${required[@]}"; do
  if [ ! -f "$ROOT/$f" ]; then
    echo "❌ Fichier requis manquant : $f"
    missing=1
  fi
done

[ "$missing" -eq 0 ] && echo "✅ Structure complète."
exit "$missing"
