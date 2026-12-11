import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRIVEAI_TOOLS, resetMcpTestState, traiterMcpDriveAI } from '../mcp.mjs';
import { redirectUriAdmises } from '../mcp-core/oauth-mcp-core.mjs';
import { syncMirrorToFirestore } from '../mirror-sync.mjs';
import { makeFakeFirestore } from './helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const proxyRoot = path.resolve(__dirname, '..');

async function callMcp(method, params, extraOpts = {}) {
    const req = new Request('https://drive-hub.web.app/api/mcp', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'accept': 'application/json, text/event-stream',
            'x-mcp-token': 'mcp_secret_test',
            'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const rep = await traiterMcpDriveAI(req, {
        projectId: 'ecosystem-hubperso',
        ownerUid: 'uid_marc',
        mcpToken: 'mcp_secret_test',
        ...extraOpts,
    });
    return { status: rep.status, body: await rep.json() };
}

test('MCP exposes exact 5 tools and write tool description starts with [DriveAI] ÉCRIT.', async () => {
    resetMcpTestState();
    const expected = [
        'driveai_overview',
        'driveai_copilote',
        'driveai_taxonomy',
        'driveai_mail_brain',
        'driveai_manage_engine_and_actions',
    ];
    assert.deepEqual(DRIVEAI_TOOLS.map((t) => t.name), expected);
    const writeTool = DRIVEAI_TOOLS.find((t) => t.name === 'driveai_manage_engine_and_actions');
    assert.ok(writeTool.description.startsWith('[DriveAI] ÉCRIT.'));

    const db = makeFakeFirestore('ecosystem-hubperso', 'driveai');
    const bus = db.sibling('ecosystem-bus');
    const res = await callMcp('tools/list', {}, { firestore: db, busFirestore: bus });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.result.tools.map((t) => t.name), expected);
});

test('Zero copilote-question calls or endpoints in cloudrun/proxy/', () => {
    const files = readdirSync(proxyRoot).filter((f) => f.endsWith('.mjs') && !f.startsWith('engines.bundle'));
    for (const f of files) {
        const src = readFileSync(path.join(proxyRoot, f), 'utf8');
        assert.equal(src.includes('copilote-question'), false, `${f} must not reference copilote-question`);
    }
});

test('MCP read tools mask sanctuaries (04 · Immigration, Observatoire IA, Anna) & zero raw text', async () => {
    resetMcpTestState();
    const db = makeFakeFirestore('ecosystem-hubperso', 'driveai');
    const bus = db.sibling('ecosystem-bus');

    await syncMirrorToFirestore({
        driveaiFirestore: db,
        busFirestore: bus,
        projectId: 'ecosystem-hubperso',
        ownerUid: 'uid_marc',
        mirror: {
            stateEngine: {
                versionMoteur: 'v2-unified',
                heartbeatMs: Date.now() - 60_000,
                sante: ['Dernier passage OK : 2026-12-11 12:00'],
                reglages: [{ cle: 'TICK_MINUTES', valeur: '5' }],
            },
            signaux: [
                { fileId: 'sig_imm', categorie: 'passeport', fournisseur: 'IRCC Secret', domaine: '04 · Immigration', chemin: '04 · Immigration/Citoyennete', montant: 900, rawText: 'LEAK' },
                { fileId: 'sig_obs', categorie: 'veille', fournisseur: 'DeepMind', domaine: 'Observatoire IA', chemin: 'Observatoire IA/Papers' },
                { fileId: 'sig_anna', categorie: 'sante', fournisseur: 'Clinique Anna', domaine: 'Anna', chemin: 'Anna/Medical', montant: 120 },
                { fileId: 'sig_veh', categorie: 'facture', fournisseur: 'Garage Lajeunesse', domaine: '03 · Logement & véhicule', chemin: '03 · Logement & véhicule/Véhicule', dateDoc: '2026-12-10', montant: 325.4, devise: 'CAD' },
            ],
            copilote: [
                { cardId: 'cop_imm', domain: '04 · Immigration', chemin: '04 · Immigration/Permis', title: 'Passeport Confidentiel', status: 'pending' },
                { cardId: 'cop_bell', domain: '02 · Finances', chemin: '02 · Finances/Telecom', title: 'Hausse Telecom +15% +12$', kind: 'facture-hausse', status: 'pending', haussePct: 15, hausseMontant: 12 },
            ],
            entites: [
                { slug: 'anna_sec', nom: 'Anna Clinic', domaine: 'Anna', statut: 'validee' },
                { slug: 'fin_telecom', nom: 'Telecom Exemple', domaine: '02 · Finances', statut: 'validee', vuCount: 9 },
            ],
            mailBrain: { triApprisCount: 15, confianceCount: 8, ficheCount: 1, fiches: [{ domaineExpediteur: 'telecom.exemple.test', filsVus: 10, lus: 9, repondus: 2, etoiles: 1, sansLire: 1 }] },
            rapportsPaies: { employeurs: [{ employeur: 'Employeur Exemple', presentsCount: 11, manquantsCount: 1, manquants: ['2026-11'] }] },
        },
    });

    const ov = await callMcp('tools/call', { name: 'driveai_overview', arguments: {} }, { firestore: db, busFirestore: bus });
    const ovJson = JSON.parse(ov.body.result.content[0].text);
    assert.equal(ovJson.ok, true);
    assert.equal(ovJson.overview.paiesTotalManquants, 1);

    const cop = await callMcp('tools/call', { name: 'driveai_copilote', arguments: {} }, { firestore: db, busFirestore: bus });
    const copText = cop.body.result.content[0].text;
    assert.equal(copText.includes('Passeport Confidentiel'), false);
    assert.equal(copText.includes('IRCC Secret'), false);
    assert.equal(copText.includes('Clinique Anna'), false);
    assert.equal(copText.includes('LEAK'), false);
    assert.ok(copText.includes('[Sanctuaire protégé]'));

    const tax = await callMcp('tools/call', { name: 'driveai_taxonomy', arguments: {} }, { firestore: db, busFirestore: bus });
    const taxText = tax.body.result.content[0].text;
    assert.equal(taxText.includes('Anna Clinic'), false);
    assert.ok(taxText.includes('Telecom Exemple'));

    const mb = await callMcp('tools/call', { name: 'driveai_mail_brain', arguments: {} }, { firestore: db, busFirestore: bus });
    const mbJson = JSON.parse(mb.body.result.content[0].text);
    assert.equal(mbJson.mailBrain.triApprisCount, 15);
    assert.equal(mbJson.mailBrain.fiches[0].domaineExpediteur, 'telecom.exemple.test');
});

test('MCP write tool enforces sanctuary refusal + dryRun -> confirmToken OCC flow', async () => {
    resetMcpTestState();
    const db = makeFakeFirestore('ecosystem-hubperso', 'driveai');
    const bus = db.sibling('ecosystem-bus');
    await syncMirrorToFirestore({
        driveaiFirestore: db,
        busFirestore: bus,
        projectId: 'ecosystem-hubperso',
        ownerUid: 'uid_marc',
        mirror: {
            copilote: [
                { cardId: 'cop_imm', domain: '04 · Immigration', chemin: '04 · Immigration/Permis', title: 'Secret', status: 'pending' },
                { cardId: 'cop_ok', domain: '02 · Finances', chemin: '02 · Finances/Bell', title: 'Trier facture Bell', status: 'pending' },
            ],
        },
    });

    // 1. Sanctuary card MUST be refused even with dryRun
    const sanctRes = await callMcp('tools/call', {
        name: 'driveai_manage_engine_and_actions',
        arguments: { action: 'approve_copilote', cardId: 'cop_imm', dryRun: true },
    }, { firestore: db, busFirestore: bus });
    assert.equal(sanctRes.body.result.isError, true);
    assert.ok(sanctRes.body.result.content[0].text.includes('SANCTUARY_PROTECTED'));

    // 2. Sanctuary target path queued action MUST be refused
    const annaRes = await callMcp('tools/call', {
        name: 'driveai_manage_engine_and_actions',
        arguments: { action: 'queue_action', targetId: 'Anna/Med', payload: { domaine: 'Observatoire IA' }, dryRun: true },
    }, { firestore: db, busFirestore: bus });
    assert.equal(annaRes.body.result.isError, true);
    assert.ok(annaRes.body.result.content[0].text.includes('SANCTUARY_PROTECTED'));

    // 3. Normal card dryRun -> confirmToken -> execute
    const dry = await callMcp('tools/call', {
        name: 'driveai_manage_engine_and_actions',
        arguments: { action: 'approve_copilote', cardId: 'cop_ok', dryRun: true },
    }, { firestore: db, busFirestore: bus });
    const dryData = JSON.parse(dry.body.result.content[0].text);
    assert.equal(dryData.dryRun, true);
    assert.ok(dryData.confirmToken);

    const exec = await callMcp('tools/call', {
        name: 'driveai_manage_engine_and_actions',
        arguments: { action: 'approve_copilote', cardId: 'cop_ok', confirmToken: dryData.confirmToken },
    }, { firestore: db, busFirestore: bus });
    const execData = JSON.parse(exec.body.result.content[0].text);
    assert.equal(execData.executed, true);
    assert.equal(execData.status, 'approved');

    const stored = await db.get('copilote/cop_ok');
    assert.equal(stored.data.status, 'approved');
});

test('OAuth redirectUriAdmises allows Gemini & localhost, rejects claude.ai', () => {
    assert.equal(redirectUriAdmises('https://oauth-redirect.googleusercontent.com/r/123'), true);
    assert.equal(redirectUriAdmises('http://127.0.0.1:8787/callback'), true);
    assert.equal(redirectUriAdmises('https://claude.ai/api/mcp/auth_callback'), false);
});

test('driveai_overview auto-pulls cold mirror via webappUrl + webappSecret', async () => {
    resetMcpTestState();
    const db = makeFakeFirestore('ecosystem-hubperso', 'driveai');
    const bus = db.sibling('ecosystem-bus');
    let pullUrl = '';
    const fakeFetch = async (url) => {
        pullUrl = String(url);
        return new Response(JSON.stringify({
            ok: true,
            mirror: {
                stateEngine: { versionMoteur: 'v-cold-pull', heartbeatMs: Date.now(), sante: ['OK'] },
                signaux: [{ fileId: 'sig_1', categorie: 'facture', fournisseur: 'Bell', domaine: '02 · Finances' }],
            },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const ov = await callMcp('tools/call', { name: 'driveai_overview', arguments: {} }, {
        firestore: db,
        busFirestore: bus,
        webappUrl: 'https://script.google.com/macros/s/test/exec',
        webappSecret: 'webapp_secret_pull',
        fetchImpl: fakeFetch,
    });
    const ovJson = JSON.parse(ov.body.result.content[0].text);
    assert.equal(ovJson.ok, true);
    assert.equal(ovJson.overview.versionMoteur, 'v-cold-pull');
    assert.equal(ovJson.overview.signauxCount, 1);
    assert.ok(pullUrl.includes('action=mirror-snapshot'));
});
