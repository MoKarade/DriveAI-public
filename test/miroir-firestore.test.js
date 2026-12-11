'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./harness');

function propsStub(obj) {
  return {
    getScriptProperties: () => ({
      getProperty: (k) => (k in obj ? String(obj[k]) : null),
    }),
  };
}

test('construireSnapshotMiroirPure_ : ADR-0007 zéro texte brut et masquage des sanctuaires', () => {
  const ctx = load(['Config.gs', 'MiroirFirestore.gs']);
  const snap = ctx.construireSnapshotMiroirPure_({
    updatedAt: '2026-12-11T12:00:00Z',
    versionMoteur: 'test-1',
    heartbeatMs: 1700000000000,
    sante: [['Dernier passage OK : 2026-12-11 12:00']],
    signaux: [
      ['file_pub_1', 'facture', 'Hydro-Quebec', '03 · Logement & véhicule', '03 · Logement & véhicule/Électricité', '2026-12-01', '', '142.50', 'CAD', '', '', 'a-reclamer'],
      ['file_imm_1', 'identite', 'IRCC', '04 · Immigration', '04 · Immigration/Citoyennete', '2026-12-01', '2030-01-01', '500', 'CAD', '', '', ''],
      ['file_anna_1', 'facture', 'Clinique', 'Anna', 'Anna/Sante', '2026-12-01', '', '200', 'CAD', '', '', 'a-reclamer'],
      ['file_obs_1', 'veille', 'Blog IA', 'Observatoire IA', 'Observatoire IA/Sources', '2026-12-01', '', '0', 'CAD', '', '', ''],
    ],
    copilote: [
      ['cop_1', '2026-12-11T10:00:00Z', 'Finances', 'facture-hausse', '02 · Finances', '02 · Finances/Factures', 'Hausse Bell +15%', '{}', 'proposé', 8],
      ['cop_imm', '2026-12-11T10:00:00Z', 'Immigration', 'expiration', '04 · Immigration', '04 · Immigration/Permis', 'Renouvellement secret', '{}', 'proposé', 9],
    ],
    entites: [
      ['Hydro Québec', '03 · Logement & véhicule', 'Fournisseur', 'organisme', 'validée', 'dos_hydro', '2026-01-01', '', 12],
      ['Anna', 'Anna', 'Personne', 'personne', 'validée', 'dos_anna', '2026-01-01', '', 4],
    ],
    liens: [
      ['2026-12-11T10:00:00Z', 'th_1', 'msg_1', 'facture@bell.ca', '02 · Finances', '02 · Finances/Bell', 'file_bell_1', '2026-12-01_Bell.pdf'],
    ],
    actions: [
      ['act_123456', '2026-12-11T10:00:00Z', 'drive-deplacer', '02 · Finances/Bell', '', '', 'appliqué', 'ok'],
    ],
    rapportPaies: [
      ['Employeur Exemple', 11, 1, '2026-11'],
    ],
    fiche: [
      ['facture@telecom.exemple.test', 10, 8, 1, 2, 1, 'th_1', '2026-12-11'],
    ],
    triApprisCount: 12,
    confianceCount: 5,
    ficheCount: 1,
    quotaGmailSuspendu: false,
  });

  const json = JSON.stringify(snap);
  for (const cleInterdite of ['rawText', 'rawContent', 'emailBody', 'ocrText', 'texteOCR', 'corps']) {
    assert.equal(json.includes(cleInterdite), false, `clé interdite: ${cleInterdite}`);
  }
  assert.equal(snap.adr, 'ADR-0007');
  assert.equal(snap.signaux.length, 4);
  assert.equal(snap.signaux[0].montant, 142.5);
  assert.equal(snap.signaux[1].sanctuaire, true);
  assert.equal(snap.signaux[1].fournisseur, '[Sanctuaire protégé]');
  assert.equal(snap.signaux[1].montant, null);
  assert.equal(snap.signaux[2].sanctuaire, true);
  assert.equal(snap.signaux[3].sanctuaire, true);
  assert.equal(snap.copilote[1].title, '[Sanctuaire protégé]');
  assert.equal(snap.entites[1].nom, '[Sanctuaire protégé]');
  assert.equal(snap.mailBrain.fiches[0].domaineExpediteur, 'telecom.exemple.test');
  assert.equal(snap.rapportsPaies.totalManquants, 1);
});

test('WebApp.gs action=mirror-snapshot : exige DriveAI_SYNC_SECRET et retourne le miroir', () => {
  const sheets = {
    Santé: [['Santé'], ['Dernier passage OK : 2026-12-11 12:00']],
    Télémétrie: [['Clé', 'Valeur', 'Détail']],
    Coûts: [['Opération', 'Appels', 'Dollars']],
    Réglages: [['Clé', 'Valeur'], ['TICK_MINUTES', 5]],
    Progression: [['Opération', 'Statut', 'Restant', 'Estimation']],
    Signaux: [['FileId', 'Categorie', 'Fournisseur', 'Domaine', 'Chemin', 'DateDoc', 'DateExpiration', 'Montant', 'Devise', 'FinGarantie', 'DelaiRetour', 'StatutReclamation']],
    Copilote: [['Id', 'Horodatage', 'Catégorie', 'Type', 'Domaine', 'Chemin', 'Titre', 'ActionJson', 'Statut', 'Validations']],
    Entités: [['Entité', 'Domaine', 'Catégorie', 'Type', 'Statut', 'Dossier ID', 'Ajoutée le', 'Variante possible ?', 'Vu N fois']],
    Liens: [['Horodatage', 'ThreadId', 'MessageId', 'Expéditeur', 'Domaine', 'Chemin', 'FileId', 'Fichier']],
    Actions: [['Id', 'Horodatage', 'Type', 'Cible', 'Avant', 'Après', 'Statut', 'Détail']],
    RapportPaies: [['Employeur', 'Presents', 'ManquantsCount', 'Manquants']],
    TriAppris: [['Adresse', 'Libellé', 'Appris le']],
    Confiance: [['Adresse', 'Ajouté le']],
    Fiche: [['Adresse', 'Fils vus', 'Lus', 'Répondus', 'Étoilés', 'Sans lire', 'Dernier fil', 'Mis à jour']],
  };
  const ctx = load(['Config.gs', 'Journal.gs', 'MiroirFirestore.gs', 'WebApp.gs'], {
    PropertiesService: propsStub({ DriveAI_SYNC_SECRET: 'sync_secret_test', DriveAI_SHEET_ID: 'sheet_123' }),
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({ setMimeType: () => ({ getContent: () => txt }) }),
    },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: (name) => {
          const rows = sheets[name];
          if (!rows) return null;
          return {
            getLastRow: () => rows.length,
            getRange: (r, c, nr, nc) => ({
              getValues: () => rows.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc)),
              getValue: () => rows[r - 1]?.[c - 1] ?? '',
            }),
          };
        },
      }),
    },
  });

  const refus = JSON.parse(ctx.doPost({ parameter: { action: 'mirror-snapshot', secret: 'faux' } }).getContent());
  assert.equal(refus.ok, false);

  const ok = JSON.parse(ctx.doPost({ parameter: { action: 'mirror-snapshot', secret: 'sync_secret_test' } }).getContent());
  assert.equal(ok.ok, true);
  assert.equal(ok.mirror.adr, 'ADR-0007');
  assert.equal(ok.mirror.stateEngine.reglages[0].cle, 'TICK_MINUTES');
});

test('notifierMiroirCloudRun_ : no-op sans config, POST sécurisé sinon', () => {
  const ctxSans = load(['Config.gs', 'Journal.gs', 'MiroirFirestore.gs'], {
    PropertiesService: propsStub({}),
  });
  const resSans = ctxSans.notifierMiroirCloudRun_();
  assert.equal(resSans.envoye, false);

  const appels = [];
  const ctxAvec = load(['Config.gs', 'Journal.gs', 'MiroirFirestore.gs'], {
    PropertiesService: propsStub({
      DriveAI_PROXY_URL: 'https://driveai-proxy.example.run.app',
      DriveAI_SYNC_SECRET: 'sync_secret_test',
    }),
    UrlFetchApp: {
      fetch: (url, opts) => {
        appels.push({ url, opts });
        return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      },
    },
  });
  ctxAvec.construireSnapshotMiroir_ = () => ({ schemaVersion: 1, adr: 'ADR-0007', stateEngine: {} });
  const resAvec = ctxAvec.notifierMiroirCloudRun_();
  assert.equal(resAvec.ok, true);
  assert.equal(resAvec.envoye, true);
  assert.equal(appels[0].url, 'https://driveai-proxy.example.run.app/api/mirror/sync');
  assert.equal(appels[0].opts.headers['x-driveai-sync-secret'], 'sync_secret_test');

  const appelsFallback = [];
  const ctxFallback = load(['Config.gs', 'Journal.gs', 'MiroirFirestore.gs', 'WebApp.gs'], {
    PropertiesService: propsStub({
      DriveAI_WEBAPP_SECRET: 'webapp_secret_test',
    }),
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({ setMimeType: () => ({ getContent: () => txt }) }),
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        appelsFallback.push({ url, opts });
        return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      },
    },
  });
  assert.equal(ctxFallback.verifierSecretMiroir_({ parameter: { secret: 'webapp_secret_test' } }), true);
  assert.equal(ctxFallback.verifierSecretSync_({ parameter: { secret: 'webapp_secret_test' } }), false);
  ctxFallback.construireSnapshotMiroir_ = () => ({ schemaVersion: 1, adr: 'ADR-0007', stateEngine: {} });
  const resFallback = ctxFallback.notifierMiroirCloudRun_();
  assert.equal(resFallback.ok, true);
  assert.equal(resFallback.envoye, true);
  assert.equal(appelsFallback[0].url, 'https://drive-hub-qc.web.app/api/mirror/sync');
  assert.equal(appelsFallback[0].opts.headers['x-driveai-sync-secret'], 'webapp_secret_test');

  const appelsBoth = [];
  const ctxBoth = load(['Config.gs', 'Journal.gs', 'MiroirFirestore.gs'], {
    PropertiesService: propsStub({
      DriveAI_SYNC_SECRET: 'old_ci_secret',
      DriveAI_WEBAPP_SECRET: 'webapp_secret_test',
    }),
    UrlFetchApp: {
      fetch: (url, opts) => {
        appelsBoth.push({ url, opts });
        return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      },
    },
  });
  ctxBoth.construireSnapshotMiroir_ = () => ({ schemaVersion: 1, adr: 'ADR-0007', stateEngine: {} });
  const resBoth = ctxBoth.notifierMiroirCloudRun_();
  assert.equal(resBoth.ok, true);
  assert.equal(appelsBoth[0].opts.headers['x-driveai-sync-secret'], 'webapp_secret_test');
});
