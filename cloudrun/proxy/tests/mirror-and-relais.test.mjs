import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetAllTestState, traiter } from '../relais.mjs';
import { extractEcosystemSignalsAndEvents, sanitizeMirrorSnapshot, syncMirrorToFirestore } from '../mirror-sync.mjs';
import { makeFakeFirestore, makeFirebaseAuthFixture } from './helpers.mjs';

test('Mirror sync publishes snapshot & all 4 typed ecosystem-bus events while skipping sanctuaries', async () => {
    resetAllTestState();
    const db = makeFakeFirestore('ecosystem-hubperso', 'driveai');
    const bus = db.sibling('ecosystem-bus');

    const mirror = {
        stateEngine: { versionMoteur: 'v2', heartbeatMs: 1700000000000, sante: ['OK'] },
        signaux: [
            { fileId: 'sig_paie', categorie: 'Relevé de paie T4', fournisseur: 'Employeur Exemple', domaine: '02 · Finances', chemin: '02 · Finances/Revenus/Employeur Exemple', dateDoc: '2026-12-01', montant: 3200, devise: 'CAD', rawText: 'FORBIDDEN' },
            { fileId: 'sig_reclam', categorie: 'Assurance santé', fournisseur: 'Assureur Exemple', domaine: '01 · Santé', chemin: '01 · Santé/Remboursements', dateDoc: '2026-12-05', montant: 145, devise: 'CAD', statutReclamation: 'a-reclamer' },
            { fileId: 'sig_veh', categorie: 'Facture entretien', fournisseur: 'Garage Exemple', domaine: '03 · Logement & véhicule', chemin: '03 · Logement & véhicule/Véhicule/Entretien', dateDoc: '2026-12-08', montant: 480.25, devise: 'CAD' },
            { fileId: 'sig_small_hike', categorie: 'facture', fournisseur: 'Operateur Fictif', domaine: '02 · Finances', chemin: '02 · Finances/Télécom', haussePct: 12, hausseMontant: 3 },
            { fileId: 'sig_imm_reclam', categorie: 'facture', fournisseur: 'IRCC', domaine: '04 · Immigration', chemin: '04 · Immigration/Frais', montant: 500, statutReclamation: 'a-reclamer' },
        ],
        copilote: [
            { cardId: 'cop_hike_big', domain: '02 · Finances', chemin: '02 · Finances/Energie', title: 'Hausse Energie +18% +24$', kind: 'facture-hausse', status: 'pending', haussePct: 18, hausseMontant: 24 },
            { cardId: 'cop_hike_small_pct', domain: '02 · Finances', chemin: '02 · Finances/Internet', title: 'Hausse Internet +5% +6$', kind: 'facture-hausse', status: 'pending', haussePct: 5, hausseMontant: 6 },
        ],
        entites: [{ slug: 'employeur_exemple', nom: 'Employeur Exemple', domaine: '02 · Finances', statut: 'validee' }],
        liens: [{ id: 'lnk_1', sourceId: 'th_1', targetId: 'sig_paie', domaine: '02 · Finances', label: '2026-12-01_Paie.pdf' }],
        actions: [{ id: 'act_1', actionType: 'drive-deplacer', targetId: '02 · Finances/Revenus (contact@bell.ca)', status: 'done' }],
        mailBrain: { triApprisCount: 7, confianceCount: 3, ficheCount: 0, fiches: [] },
        rapportsPaies: { employeurs: [{ employeur: 'Employeur Exemple', presentsCount: 11, manquantsCount: 1, manquants: ['2026-11'] }] },
    };

    const sanitized = sanitizeMirrorSnapshot(mirror, 'uid_marc');
    assert.equal(JSON.stringify(sanitized).includes('FORBIDDEN'), false);
    assert.equal(JSON.stringify(sanitized).includes('contact@bell.ca'), false);

    const extracted = extractEcosystemSignalsAndEvents(sanitized);
    const types = extracted.events.map((e) => e.type);
    assert.ok(types.includes('driveai.fiscal_career_doc'));
    assert.ok(types.includes('driveai.reimbursement_claimable'));
    assert.ok(types.includes('driveai.vehicle_invoice'));
    assert.ok(types.includes('driveai.bill_hike'));
    // Small hikes (<10% or <5$) and sanctuary items MUST NOT emit events
    assert.equal(extracted.events.filter((e) => e.type === 'driveai.bill_hike').length, 1);
    assert.equal(extracted.events.filter((e) => e.type === 'driveai.reimbursement_claimable').length, 1);

    const syncRes = await syncMirrorToFirestore({
        mirror,
        driveaiFirestore: db,
        busFirestore: bus,
        projectId: 'ecosystem-hubperso',
        ownerUid: 'uid_marc',
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.emittedEvents.length, 4);

    // Verify all 8 databases/driveai collections/docs & ecosystem-bus snapshot
    assert.ok(await db.get('state/engine'));
    assert.ok(await db.get('mailBrain/state'));
    assert.ok(await db.get('rapports/paies'));
    assert.equal((await db.list('signaux')).documents.length, 5);
    assert.equal((await db.list('copilote')).documents.length, 2);
    assert.equal((await db.list('entites')).documents.length, 1);
    assert.equal((await db.list('liens')).documents.length, 1);
    assert.equal((await db.list('actions')).documents.length, 1);

    const busSnap = await bus.get('snapshots/driveai');
    assert.equal(busSnap.data.fiscalSignals.length, 1);
    assert.equal(busSnap.data.vehicleDocSignals.length, 1);
    assert.equal(busSnap.data.pendingActionsCount, 2);

    // 2nd sync deduplicates events cleanly
    const sync2 = await syncMirrorToFirestore({
        mirror,
        driveaiFirestore: db,
        busFirestore: bus,
        projectId: 'ecosystem-hubperso',
        ownerUid: 'uid_marc',
    });
    assert.ok(sync2.emittedEvents.every((e) => e.deduplicated === true));
});

test('Relais routes: /api/sante, /api/mirror/sync, /api/engine/action, and /api/ai/generate spend-guard', async () => {
    resetAllTestState();
    const db = makeFakeFirestore('ecosystem-hubperso', 'driveai');
    const bus = db.sibling('ecosystem-bus');
    const auth = makeFirebaseAuthFixture({ projectId: 'ecosystem-hubperso', ownerUid: 'uid_marc', ownerEmail: 'marc@example.com' });
    const jwt = auth.signJwt();

    const commonOpts = {
        projectId: 'ecosystem-hubperso',
        hubProjectId: 'ecosystem-hubperso',
        firestoreDatabaseId: 'driveai',
        firestore: db,
        busFirestore: bus,
        ownerUid: 'uid_marc',
        ownerEmail: 'marc@example.com',
        certsStore: auth.certsStore,
        syncSecret: 'sync_secret_123',
        webappUrl: 'https://script.google.com/macros/s/test/exec',
        webappSecret: 'webapp_secret_123',
        geminiApiKey: 'fake_gemini_key_for_unit_test_only',
    };

    // 1. /api/sante
    const santeRep = await traiter(new Request('https://drive-hub.web.app/api/sante'), commonOpts);
    assert.equal(santeRep.status, 200);

    // 2. /api/mirror/sync rejects bad secret and accepts valid secret
    const badSync = await traiter(new Request('https://drive-hub.web.app/api/mirror/sync', {
        method: 'POST',
        headers: { 'x-driveai-sync-secret': 'wrong', 'content-type': 'application/json' },
        body: JSON.stringify({ mirror: {} }),
    }), commonOpts);
    assert.equal(badSync.status, 401);

    const okSync = await traiter(new Request('https://drive-hub.web.app/api/mirror/sync', {
        method: 'POST',
        headers: { 'x-driveai-sync-secret': 'sync_secret_123', 'content-type': 'application/json' },
        body: JSON.stringify({ mirror: { stateEngine: { sante: ['OK'] } } }),
    }), commonOpts);
    assert.equal(okSync.status, 200);

    const okWebappSecretSync = await traiter(new Request('https://drive-hub-qc.web.app/api/mirror/sync', {
        method: 'POST',
        headers: { 'x-driveai-sync-secret': 'webapp_secret_123', 'content-type': 'application/json' },
        body: JSON.stringify({ mirror: { stateEngine: { sante: ['OK'] } } }),
    }), { ...commonOpts, syncSecret: undefined });
    assert.equal(okWebappSecretSync.status, 200);

    // 3. /api/engine/action blocks legacy question action and sanctuary mutations
    const legacyQuestionName = ['copilote', 'question'].join('-');
    const blockedQuestion = await traiter(new Request('https://drive-hub.web.app/api/engine/action', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: legacyQuestionName, payload: { question: 'test' } }),
    }), commonOpts);
    assert.equal(blockedQuestion.status, 403);

    const blockedSanctuary = await traiter(new Request('https://drive-hub.web.app/api/engine/action', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'copilote-executer', payload: { domaine: '04 · Immigration', id: 'c1', decision: 'executer' } }),
    }), commonOpts);
    assert.equal(blockedSanctuary.status, 403);

    // 3b. /api/engine/action permet les actions Drive en lecture (même avec termes sanctuaires) mais bloque les mutations vers sanctuaire
    const forwardedUrls = [];
    const okDriveSearch = await traiter(new Request('https://drive-hub-qc.web.app/api/engine/action', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'drive-rechercher', payload: { requete: 'Observatoire IA', dossierId: 'root' } }),
    }), {
        ...commonOpts,
        fetchImpl: async (u) => {
            forwardedUrls.push(String(u));
            return new Response(JSON.stringify({ ok: true, elements: [], tronque: false }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
    });
    assert.equal(okDriveSearch.status, 200);
    assert.ok(forwardedUrls[0]?.includes('action=drive-rechercher'));

    const blockedDriveMove = await traiter(new Request('https://drive-hub-qc.web.app/api/engine/action', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'drive-deplacer', payload: { fileId: 'F1', nouveauParent: 'D_OBS', nomCible: 'Observatoire IA — Sources Notebook' } }),
    }), commonOpts);
    assert.equal(blockedDriveMove.status, 403);

    // 4. /api/ai/generate enforces spend guard via ecosystem-bus/governance/aiSpendGuard
    const fakeGeminiFetch = async () => new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Résumé DriveAI ok' }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });

    const aiRep = await traiter(new Request('https://drive-hub.web.app/api/ai/generate', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gemini-2.5-flash', contents: [{ role: 'user', parts: [{ text: 'Analyse' }] }] }),
    }), { ...commonOpts, fetchImpl: fakeGeminiFetch });
    assert.equal(aiRep.status, 200);
    const aiData = await aiRep.json();
    assert.equal(aiData.ok, true);
    const guardDoc = await bus.get('governance/aiSpendGuard');
    assert.ok(guardDoc.data.byApp.driveai.spendCad > 0);
});
