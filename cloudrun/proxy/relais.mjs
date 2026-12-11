// cloudrun/proxy/relais.mjs — Relais HTTP same-origin (/api/**, /.well-known/oauth-*, /api/mcp*)
// de DriveAI sur Cloud Run (Node 24 ESM + mcp-core).
import { timingSafeEqual } from 'node:crypto';
import {
    ECOSYSTEM_BUS_DB_ID,
    errorResponse,
    firestoreClient,
    handleAiGenerate,
    jsonResponse,
    resetFirestoreTestState,
    resetOauthTestState,
    resetSecurityGuardCache,
    verifyFirebaseOwnerJwt,
} from './mcp-core/index.mjs';
import { resetMcpTestState, traiterMcpDriveAI } from './mcp.mjs';
import { fetchMirrorFromWebApp, isSanctuaryProtected, syncMirrorToFirestore } from './mirror-sync.mjs';

export const ALLOWED_ORIGINS = new Set([
    ...(process.env.DRIVEAI_ALLOWED_ORIGINS
        ? process.env.DRIVEAI_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
        : []),
    'https://drive-hub-qc.web.app',
    'https://drive-hub-qc.firebaseapp.com',
    'https://drive-hub.web.app',
    'https://drive-hub.firebaseapp.com',
]);

const FIREBASE_PREVIEW_ORIGIN = /^https:\/\/(drive-hub|[a-z0-9-]+-qc)(?:--[a-z0-9-]{1,63})?\.(web\.app|firebaseapp\.com)$/;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

const SAFE_ENGINE_ACTIONS = new Set([
    'pas-suspect',
    'gardes-app',
    'annuler-action',
    'copilote-executer',
    'copilote-pack',
    'copilote-checklist',
    'copilote-regle',
    'tick',
    'drive-lister',
    'drive-rechercher',
    'drive-lire',
    'drive-creer-dossier',
    'drive-deplacer',
    'reglage-tick',
    'marquer-important-fait',
]);

const SANCTUARY_CHECKED_ACTIONS = new Set([
    'annuler-action',
    'copilote-executer',
    'copilote-pack',
    'copilote-checklist',
    'copilote-regle',
    'drive-creer-dossier',
    'drive-deplacer',
]);

export function isOriginAllowed(origin) {
    if (!origin) return true;
    return ALLOWED_ORIGINS.has(origin) || FIREBASE_PREVIEW_ORIGIN.test(origin) || LOCAL_ORIGIN.test(origin);
}

function timingSafeMatches(a, b) {
    const ba = Buffer.from(String(a ?? ''), 'utf8');
    const bb = Buffer.from(String(b ?? ''), 'utf8');
    if (ba.length === 0 || ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
}

function resolveClients(opts = {}) {
    const projectId = String(opts.projectId ?? opts.driveaiProjectId ?? 'ecosystem-hubperso').trim();
    const dbId = String(opts.firestoreDatabaseId ?? 'driveai').trim();
    const firestore = opts.firestore ?? firestoreClient(projectId, dbId, { fetchImpl: opts.fetchImpl, now: opts.now });
    const busFirestore = opts.busFirestore ?? firestore.sibling(ECOSYSTEM_BUS_DB_ID);
    return { projectId, dbId, firestore, busFirestore };
}

function corsHeadersFor(request) {
    const origin = request.headers.get('origin');
    if (!origin || !isOriginAllowed(origin)) return {};
    return {
        'access-control-allow-origin': origin,
        vary: 'Origin',
    };
}

async function handleMirrorSync(request, opts) {
    const syncSecretHeader = request.headers.get('x-driveai-sync-secret') ?? '';
    const hasValidSecret =
        (Boolean(opts.syncSecret) && timingSafeMatches(syncSecretHeader, opts.syncSecret)) ||
        (Boolean(opts.webappSecret) && timingSafeMatches(syncSecretHeader, opts.webappSecret));

    if (!hasValidSecret) {
        const auth = await verifyFirebaseOwnerJwt(request.headers.get('authorization'), {
            projectId: opts.hubProjectId ?? opts.projectId,
            ownerUid: opts.ownerUid,
            ownerEmail: opts.ownerEmail,
            certsUrl: opts.certsUrl,
            certsStore: opts.certsStore,
            fetchImpl: opts.fetchImpl,
            now: opts.now,
            signal: request.signal,
        });
        if (!auth.ok) {
            return errorResponse(401, 'Unauthorized mirror sync.', 'unauthorized');
        }
    }

    let body = {};
    try {
        const txt = await request.text();
        if (txt.trim()) body = JSON.parse(txt);
    } catch {
        return errorResponse(400, 'Invalid JSON body.', 'invalid_json');
    }

    const { projectId, dbId, firestore, busFirestore } = resolveClients(opts);
    let mirror = body?.mirror ?? null;
    const pullSecret = opts.syncSecret || opts.webappSecret;
    if (!mirror) {
        if (!opts.webappUrl || !pullSecret) {
            return errorResponse(400, 'Mirror payload missing and WebApp pull credentials not configured.', 'mirror_unconfigured');
        }
        try {
            mirror = await fetchMirrorFromWebApp({
                webappUrl: opts.webappUrl,
                syncSecret: pullSecret,
                fetchImpl: opts.fetchImpl,
                signal: request.signal,
            });
        } catch (err) {
            return errorResponse(502, `WebApp mirror pull failed: ${err?.message || 'error'}`, 'webapp_pull_failed');
        }
    }

    const result = await syncMirrorToFirestore({
        mirror,
        driveaiFirestore: firestore,
        busFirestore,
        projectId,
        firestoreDatabaseId: dbId,
        ownerUid: opts.ownerUid ?? 'owner',
        fetchImpl: opts.fetchImpl,
        now: opts.now,
    });
    return jsonResponse(result, 200, corsHeadersFor(request));
}

async function handleEngineAction(request, opts) {
    const auth = await verifyFirebaseOwnerJwt(request.headers.get('authorization'), {
        projectId: opts.hubProjectId ?? opts.projectId,
        ownerUid: opts.ownerUid,
        ownerEmail: opts.ownerEmail,
        certsUrl: opts.certsUrl,
        certsStore: opts.certsStore,
        fetchImpl: opts.fetchImpl,
        now: opts.now,
        signal: request.signal,
    });
    if (!auth.ok) {
        return errorResponse(401, 'Unauthorized.', 'unauthorized');
    }

    let body;
    try {
        body = await request.json();
    } catch {
        return errorResponse(400, 'Invalid JSON body.', 'invalid_json');
    }

    const action = String(body?.action ?? '').trim();
    if (!SAFE_ENGINE_ACTIONS.has(action)) {
        return errorResponse(403, `Action not permitted on engine bridge: ${action || '(empty)'}`, 'action_forbidden');
    }

    const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {};
    if (SANCTUARY_CHECKED_ACTIONS.has(action)) {
        const targetCandidate = `${payload.domaine ?? ''} ${payload.chemin ?? ''} ${payload.targetPath ?? ''} ${payload.nomCible ?? ''} ${payload.nom ?? ''}`;
        if (isSanctuaryProtected(targetCandidate, payload.domaine)) {
            return errorResponse(403, 'Sanctuary folders (04 · Immigration, Observatoire IA, Anna) are strictly protected.', 'sanctuary_protected');
        }
    }

    const webappUrl = String(opts.webappUrl ?? '').trim();
    const webappSecret = String(opts.webappSecret ?? '').trim();
    if (!webappUrl || !webappSecret) {
        return errorResponse(503, 'DriveAI WebApp bridge is not configured.', 'bridge_unconfigured');
    }

    const u = new URL(webappUrl);
    if (action !== 'tick') u.searchParams.set('action', action);
    u.searchParams.set('secret', webappSecret);

    const rep = await (opts.fetchImpl ?? fetch)(u.toString(), {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify(payload),
        signal: request.signal,
    });
    if (!rep.ok) {
        return errorResponse(502, `Engine bridge HTTP ${rep.status}`, 'bridge_upstream_error');
    }
    const json = await rep.json().catch(() => ({ ok: false, erreur: 'Invalid upstream JSON' }));
    return jsonResponse(json, json?.ok === false ? 400 : 200, corsHeadersFor(request));
}

export async function traiter(request, opts = {}) {
    const url = new URL(request.url);
    const { pathname } = url;

    const origin = request.headers.get('origin');
    if (origin && !isOriginAllowed(origin) && !pathname.startsWith('/.well-known/') && !pathname.startsWith('/api/oauth/') && !pathname.startsWith('/api/mcp')) {
        return errorResponse(403, 'Origin not allowed.', 'origin_forbidden');
    }

    if (
        pathname.startsWith('/.well-known/oauth-') ||
        pathname.startsWith('/api/oauth/') ||
        pathname === '/api/mcp' ||
        pathname.startsWith('/api/mcp/')
    ) {
        return traiterMcpDriveAI(request, opts);
    }

    if (pathname === '/api/sante' && request.method === 'GET') {
        return jsonResponse({
            ok: true,
            service: 'driveai-proxy',
            adr: 'ADR-0007',
            firestoreDatabaseId: opts.firestoreDatabaseId ?? 'driveai',
        }, 200, corsHeadersFor(request));
    }

    if (pathname === '/api/config' && request.method === 'GET') {
        return jsonResponse({
            ok: true,
            appId: 'driveai',
            firestoreDatabaseId: opts.firestoreDatabaseId ?? 'driveai',
            aiMonthlyCapCad: 10,
            aiConfigured: Boolean(opts.geminiApiKey),
            bridgeConfigured: Boolean(opts.webappUrl && opts.webappSecret),
        }, 200, corsHeadersFor(request));
    }

    if (pathname === '/api/ai/generate') {
        const { projectId, firestore, busFirestore } = resolveClients(opts);
        const rep = await handleAiGenerate(request, {
            hubProjectId: opts.hubProjectId ?? projectId,
            projectId,
            ownerUid: opts.ownerUid,
            ownerEmail: opts.ownerEmail,
            geminiApiKey: opts.geminiApiKey,
            appId: 'driveai',
            firestore,
            busFirestore,
            certsUrl: opts.certsUrl,
            certsStore: opts.certsStore,
            fetchImpl: opts.fetchImpl,
            now: opts.now,
        });
        return rep;
    }

    if (pathname === '/api/mirror/sync') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeadersFor(request) });
        if (request.method !== 'POST') return errorResponse(405, 'Method not allowed.', 'method_not_allowed');
        return handleMirrorSync(request, opts);
    }

    if (pathname === '/api/engine/action') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeadersFor(request) });
        if (request.method !== 'POST') return errorResponse(405, 'Method not allowed.', 'method_not_allowed');
        return handleEngineAction(request, opts);
    }

    return errorResponse(404, `Not found: ${pathname}`, 'not_found');
}

export function resetAllTestState() {
    resetMcpTestState();
    resetOauthTestState();
    resetFirestoreTestState();
    resetSecurityGuardCache();
}
