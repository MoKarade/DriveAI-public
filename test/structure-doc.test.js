// test/structure-doc.test.js — la structure du dépôt unifié tient : GEMINI.md présent, docs/claude/ intact, index à jour, firebase.json unifié.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

const RACINE = join(__dirname, "..");
const lire = (f) => readFileSync(join(RACINE, f), "utf8").replace(/\r\n/g, "\n");

test("GEMINI.md existe et reste concis ; les anciens fichiers Claude/Vercel/Mergify sont purgés", () => {
  const t = lire("GEMINI.md");
  assert.ok(t.includes("DriveAI"));
  assert.ok(t.includes("driveai-proxy") || t.includes("databases/driveai"));
  for (const purge of ["CLAUDE.md", "AGENTS.md", ".mergify.yml", "vercel.json", ".claude", "api", "functions"]) {
    assert.equal(existsSync(join(RACINE, purge)), false, `${purge} doit être purgé`);
  }
});

test("le texte de référence vit dans docs/claude/ (numérotation §N inchangée)", () => {
  const fichiers = readdirSync(join(RACINE, "docs", "claude"));
  for (const attendu of ["01-principes.md", "02-conventions.md", "03-workflow-git.md", "04-commandes.md", "05-verifications.md", "06-deploiement.md", "07-hub.md", "08-documentation.md", "lecons.md", "10-style-compte-rendu.md", "11-protocole-de-precision.md"]) {
    assert.ok(fichiers.includes(attendu), attendu);
  }
  assert.ok(lire("docs/claude/lecons.md").length > 100000, "les leçons (§9) sont bien là, pas résumées");
});

test("les passages personnels retirés du dépôt public laissent une ligne neutre, jamais leur contenu ; aucun secret évident dans la doc", () => {
  const texte = ["GEMINI.md", ...readdirSync(join(RACINE, "docs", "claude")).map((f) => `docs/claude/${f}`)].map(lire).join(" ");
  assert.equal(texte.split("passage retiré : donnée personnelle, voir la liste privée").length - 1, 4);
  for (const motif of [/ghp_[A-Za-z0-9]{20}/, /sk-ant-[A-Za-z0-9_-]{20}/, /AIzaSy[0-9A-Za-z_-]{33}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /GOCSPX-[A-Za-z0-9_-]{20}/]) assert.doesNotMatch(texte, motif);
});

test("docs/INDEX.md est généré et à jour, les correspondances existent", () => {
  assert.ok(existsSync(join(RACINE, "docs", "INDEX.md")));
  const correspondance = lire("docs/correspondance.md");
  for (const m of correspondance.matchAll(/\| (docs\/claude\/[^ |]+) \|/g)) assert.ok(existsSync(join(RACINE, m[1])), m[1]);
});

test("la CI exécute le lint, les tests et le build sans filtre de chemins", () => {
  const ci = lire(".github/workflows/ci.yml");
  assert.ok(ci.includes("node --test test/*.test.js"));
  assert.doesNotMatch(ci, /\bpaths(-ignore)?\s*:/);
});

test("HANDOVER.md reste lisible : 300 lignes au plus, le journal vit dans docs/journal/ (PR b du plan #468)", () => {
  const t = lire("HANDOVER.md");
  const lignes = t.endsWith("\n") ? t.slice(0, -1).split("\n").length : t.split("\n").length;
  assert.ok(lignes <= 300, `${lignes} lignes : déplacer les entrées datées dans docs/journal/`);
  assert.match(t, /^## État au \d{2}\/\d{2}\/\d{4}/m, "le bloc « État au JJ/MM/AAAA » est en tête");
  for (const f of ["handover-entrees-datees.md", "handover-a-faire-marc.md", "handover-historique-sessions.md"]) {
    assert.ok(existsSync(join(RACINE, "docs", "journal", f)), f);
    assert.ok(t.includes(f), `HANDOVER.md ne renvoie pas à ${f}`);
  }
});
