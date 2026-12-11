// cloudrun/proxy/mcp.mjs — Serveur MCP DriveAI 2025-11-25 (5 outils composites, 0 texte brut ADR-0007,
// sanctuaires 04 · Immigration / Observatoire IA / Anna protégés, aucune route question héritée).
import {
    assertNoSecretsOrPii,
    createEcosystemBridge,
    createMcpHandler,
    firestoreClient,
    issueConfirmToken,
    resetFirestoreTestState,
    resetOauthTestState,
    sanitizeAgainstPromptInjection,
    verifyAndConsumeConfirmToken,
    wrapUntrustedPromptData,
} from './mcp-core/index.mjs';
import {
    fraicheurMoteur,
    heureQuebec,
} from './engines.bundle.mjs';
import {
    extractEcosystemSignalsAndEvents,
    fetchMirrorFromWebApp,
    isSanctuaryProtected,
    normText,
    safeDocSlug,
    syncMirrorToFirestore,
} from './mirror-sync.mjs';

const TOOL_DESCRIPTIONS = {
    driveai_overview:
        'Read-only DriveAI executive overview: engine health, heartbeat freshness, telemetry/costs, pending copilote count, paystubs coverage gaps, and ecosystem-bus alerts. Strictly ADR-0007 metadata only (0 raw text); sanctuaries masked.',
    driveai_copilote:
        'Read-only DriveAI Copilote & Signals query: filter copilote cards (pending/approved/dismissed/executed), detected signals (bill hikes >=10% & >=5$, claimable reimbursements, vehicle invoices, expirations), and missing paystubs report. Strictly ADR-0007 metadata only; sanctuaries masked.',
    driveai_taxonomy:
        'Read-only DriveAI taxonomy & links query: search curated entities (`entites`), entity statuses (`validee`/`en_attente`), and Gmail-to-Drive structural links (`liens`). Sanctuaries (04 · Immigration, Observatoire IA, Anna) are masked.',
    driveai_mail_brain:
        'Read-only DriveAI Gmail brain counters (`mailBrain/state` and recent domain-level sender habit counters). Zero email subjects, zero email bodies, zero raw text (ADR-0007).',
    driveai_manage_engine_and_actions:
        '[DriveAI] ÉCRIT. Execute safe, reversible DriveAI actions: approve_copilote, dismiss_copilote, queue_action, rollback_action, or sync_mirror. Supports dryRun -> confirmToken OCC confirmation. Never deletes files and refuses any mutation targeting sanctuaries (04 · Immigration, Observatoire IA, Anna).',
};

export const DRIVEAI_TOOLS = [
    {
        name: 'driveai_overview',
        description: TOOL_DESCRIPTIONS.driveai_overview,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        inputSchema: {
            type: 'object',
            properties: {
                includeEcosystemAlerts: { type: 'boolean', description: 'Include recent cross-app ecosystem alerts (default true).' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'driveai_copilote',
        description: TOOL_DESCRIPTIONS.driveai_copilote,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        inputSchema: {
            type: 'object',
            properties: {
                status: { type: 'string', enum: ['all', 'pending', 'approved', 'dismissed', 'executed'] },
                domain: { type: 'string' },
                category: { type: 'string', enum: ['all', 'bill_hike', 'reimbursement', 'vehicle', 'fiscal', 'expiration'] },
                limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'driveai_taxonomy',
        description: TOOL_DESCRIPTIONS.driveai_taxonomy,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        inputSchema: {
            type: 'object',
            properties: {
                domain: { type: 'string' },
                statut: { type: 'string', enum: ['all', 'validee', 'en_attente', 'rejetee', 'ignoree'] },
                search: { type: 'string' },
                includeLinks: { type: 'boolean' },
                limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'driveai_mail_brain',
        description: TOOL_DESCRIPTIONS.driveai_mail_brain,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        inputSchema: {
            type: 'object',
            properties: {
                senderDomainFilter: { type: 'string' },
                limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'driveai_manage_engine_and_actions',
        description: TOOL_DESCRIPTIONS.driveai_manage_engine_and_actions,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        inputSchema: {
            type: 'object',
            required: ['action'],
            properties: {
                action: {
                    type: 'string',
                    enum: ['approve_copilote', 'dismiss_copilote', 'queue_action', 'rollback_action', 'sync_mirror'],
                },
                cardId: { type: 'string' },
                actionId: { type: 'string' },
                targetId: { type: 'string' },
                targetPath: { type: 'string' },
                actionType: { type: 'string' },
                payload: { type: 'object', additionalProperties: true },
                dryRun: { type: 'boolean' },
                confirmToken: { type: 'string' },
            },
            additionalProperties: false,
        },
    },
];

function toolError(code, message) {
    throw new Error(`${code}: ${message}`);
}

function toolOk(payload) {
    const out = { ok: true, adr: 'ADR-0007', ...payload };
    assertNoSecretsOrPii(out);
    return out;
}

function maskSanctuaryEntity(ent) {
    const sanctuaire = isSanctuaryProtected('', ent.domaine) || isSanctuaryProtected(ent.nom, ent.domaine);
    if (!sanctuaire) return ent;
    return {
        ...ent,
        nom: '[Sanctuaire protégé]',
        dossierId: undefined,
        sanctuaire: true,
    };
}

function resolveClients(opts = {}) {
    const projectId = String(opts.projectId ?? opts.driveaiProjectId ?? 'ecosystem-hubperso').trim();
    const dbId = String(opts.firestoreDatabaseId ?? 'driveai').trim();
    const firestore = opts.firestore ?? firestoreClient(projectId, dbId, { fetchImpl: opts.fetchImpl, now: opts.now });
    const busFirestore = opts.busFirestore ?? firestore.sibling('ecosystem-bus');
    return { projectId, dbId, firestore, busFirestore };
}

async function handleOverview(args, opts) {
    const { projectId, firestore, busFirestore } = resolveClients(opts);
    const nowMs = (opts.now ?? Date.now)();
    const pullSecret = opts.syncSecret || opts.webappSecret;

    let [engineDoc, paiesDoc, copiloteDocs, signauxDocs] = await Promise.all([
        firestore.get('state/engine'),
        firestore.get('rapports/paies'),
        firestore.list('copilote', { pageSize: 150 }),
        firestore.list('signaux', { pageSize: 200 }),
    ]);

    let mirrorColdWarning = null;
    if (!engineDoc?.data && opts.webappUrl && pullSecret) {
        try {
            const mirror = opts.mirrorOverride ?? await fetchMirrorFromWebApp({
                webappUrl: opts.webappUrl,
                syncSecret: pullSecret,
                fetchImpl: opts.fetchImpl,
            });
            await syncMirrorToFirestore({
                mirror,
                driveaiFirestore: firestore,
                busFirestore,
                projectId,
                firestoreDatabaseId: opts.firestoreDatabaseId ?? 'driveai',
                ownerUid: opts.ownerUid ?? 'owner',
                fetchImpl: opts.fetchImpl,
                now: opts.now,
            });
            [engineDoc, paiesDoc, copiloteDocs, signauxDocs] = await Promise.all([
                firestore.get('state/engine'),
                firestore.get('rapports/paies'),
                firestore.list('copilote', { pageSize: 150 }),
                firestore.list('signaux', { pageSize: 200 }),
            ]);
        } catch (err) {
            mirrorColdWarning = `Firestore mirror is empty and auto-pull failed: ${err?.message || 'error'}`;
        }
    }

    const engine = engineDoc?.data ?? {};
    const paies = paiesDoc?.data ?? {};
    const sante = Array.isArray(engine.sante) ? engine.sante : [];
    const tickLigne = (Array.isArray(engine.reglages) ? engine.reglages : []).find((r) => r?.cle === 'TICK_MINUTES');
    const tickMinutes = Number(tickLigne?.valeur) || 5;
    const freshness = fraicheurMoteur(sante, new Date(nowMs), tickMinutes);

    const cards = (copiloteDocs?.documents ?? copiloteDocs?.docs ?? []).map((d) => d.data);
    const pendingCards = cards.filter((c) => c.status === 'pending');

    let ecosystemAlerts = { count: 0, alerts: [] };
    if (args?.includeEcosystemAlerts !== false) {
        try {
            const bridge = createEcosystemBridge({
                projectId,
                selfAppId: 'driveai',
                firestore,
                busFirestore,
                fetchImpl: opts.fetchImpl,
                now: opts.now,
            });
            ecosystemAlerts = await bridge.getOverviewEcosystemAlerts({ maxAlerts: 5 });
        } catch {
            ecosystemAlerts = { count: 0, alerts: [] };
        }
    }

    return toolOk({
        overview: {
            versionMoteur: engine.versionMoteur ?? '',
            updatedAtQc: engine.updatedAt ? heureQuebec(engine.updatedAt) : null,
            heartbeatMs: Number(engine.heartbeatMs) || 0,
            freshness,
            santeSummary: sante.slice(0, 8),
            telemetrie: Array.isArray(engine.telemetrie) ? engine.telemetrie.slice(0, 20) : [],
            couts: Array.isArray(engine.couts) ? engine.couts.slice(0, 20) : [],
            copilotePendingCount: pendingCards.length,
            signauxCount: (signauxDocs?.documents ?? signauxDocs?.docs ?? []).length,
            paiesTotalManquants: Number(paies.totalManquants) || 0,
            ecosystemAlerts,
            ...(mirrorColdWarning ? { mirrorColdWarning } : {}),
        },
    });
}

async function handleCopilote(args, opts) {
    const { firestore } = resolveClients(opts);
    const statusFilter = String(args?.status ?? 'all');
    const domainFilter = normText(args?.domain ?? '');
    const catFilter = String(args?.category ?? 'all');
    const limit = Math.max(1, Math.min(100, Number(args?.limit) || 50));

    const [copiloteDocs, signauxDocs, paiesDoc] = await Promise.all([
        firestore.list('copilote', { pageSize: 150 }),
        firestore.list('signaux', { pageSize: 200 }),
        firestore.get('rapports/paies'),
    ]);

    let cards = (copiloteDocs?.documents ?? copiloteDocs?.docs ?? []).map((d) => d.data).map((c) => {
        const sanct = Boolean(c.metadata?.sanctuaire) || isSanctuaryProtected(c.metadata?.chemin, c.domain);
        if (!sanct) return c;
        return { ...c, title: '[Sanctuaire protégé]', metadata: { sanctuaire: true } };
    });
    if (statusFilter !== 'all') cards = cards.filter((c) => c.status === statusFilter);
    if (domainFilter) cards = cards.filter((c) => normText(c.domain).includes(domainFilter));

    let signaux = (signauxDocs?.documents ?? signauxDocs?.docs ?? []).map((d) => d.data).map((s) => {
        const sanct = Boolean(s.sanctuaire) || isSanctuaryProtected(s.chemin, s.domaine);
        if (!sanct) return s;
        return { ...s, fournisseur: '[Sanctuaire protégé]', chemin: '[Sanctuaire protégé]', montant: null, sanctuaire: true };
    });
    if (domainFilter) signaux = signaux.filter((s) => normText(s.domaine).includes(domainFilter));
    if (catFilter === 'bill_hike') {
        signaux = signaux.filter((s) => !s.sanctuaire && s.haussePct >= 10 && s.hausseMontant >= 5);
        cards = cards.filter((c) => c.kind === 'facture-hausse');
    } else if (catFilter === 'reimbursement') {
        signaux = signaux.filter((s) => !s.sanctuaire && s.statutReclamation === 'a-reclamer');
    } else if (catFilter === 'vehicle') {
        signaux = signaux.filter((s) => !s.sanctuaire && normText(s.chemin).includes('vehicule'));
    } else if (catFilter === 'fiscal') {
        signaux = signaux.filter((s) => !s.sanctuaire && /\b(paie|t4|rl-?1|rl-?31|fiscal)\b/.test(normText(`${s.categorie} ${s.chemin}`)));
    } else if (catFilter === 'expiration') {
        signaux = signaux.filter((s) => Boolean(s.dateExpiration));
    }

    const previewSync = extractEcosystemSignalsAndEvents({
        stateEngine: { sante: [] },
        signaux,
        copilote: cards,
        actions: [],
        rapportsPaies: paiesDoc?.data ?? { employeurs: [], totalManquants: 0 },
        updatedAt: new Date().toISOString(),
    });

    return toolOk({
        copiloteCards: wrapUntrustedPromptData(cards.slice(0, limit)),
        signaux: wrapUntrustedPromptData(signaux.slice(0, limit)),
        rapportsPaies: paiesDoc?.data ?? { employeurs: [], totalManquants: 0 },
        crossAppSignalsCount: previewSync.events.length,
    });
}

async function handleTaxonomy(args, opts) {
    const { firestore } = resolveClients(opts);
    const domainFilter = normText(args?.domain ?? '');
    const statutFilter = String(args?.statut ?? 'all');
    const search = normText(sanitizeAgainstPromptInjection(args?.search ?? '', 80));
    const limit = Math.max(1, Math.min(100, Number(args?.limit) || 60));

    const [entDocs, lienDocs] = await Promise.all([
        firestore.list('entites', { pageSize: 250 }),
        args?.includeLinks === false ? Promise.resolve({ documents: [] }) : firestore.list('liens', { pageSize: 150 }),
    ]);

    let entites = (entDocs?.documents ?? entDocs?.docs ?? []).map((d) => maskSanctuaryEntity(d.data));
    if (domainFilter) entites = entites.filter((e) => normText(e.domaine).includes(domainFilter));
    if (statutFilter !== 'all') entites = entites.filter((e) => e.statut === statutFilter);
    if (search) {
        entites = entites.filter((e) => !e.sanctuaire && (normText(e.nom).includes(search) || normText(e.categorie).includes(search)));
    }

    const byDomain = {};
    for (const e of entites) {
        const key = e.domaine || 'Autre';
        byDomain[key] = (byDomain[key] || 0) + 1;
    }

    const liens = (lienDocs?.documents ?? lienDocs?.docs ?? []).slice(0, limit).map((d) => {
        const l = d.data;
        if (isSanctuaryProtected(l.label, l.domaine)) {
            return { ...l, label: '[Sanctuaire protégé]', sanctuaire: true };
        }
        return l;
    });

    return toolOk({
        totalEntites: entites.length,
        byDomain,
        entites: wrapUntrustedPromptData(entites.slice(0, limit)),
        liens: wrapUntrustedPromptData(liens),
    });
}

async function handleMailBrain(args, opts) {
    const { firestore } = resolveClients(opts);
    const filter = normText(args?.senderDomainFilter ?? '');
    const limit = Math.max(1, Math.min(100, Number(args?.limit) || 40));

    const mailDoc = await firestore.get('mailBrain/state');
    const data = mailDoc?.data ?? {};
    let fiches = Array.isArray(data.fiches) ? data.fiches : [];
    if (filter) {
        fiches = fiches.filter((f) => normText(f.domaineExpediteur).includes(filter));
    }

    return toolOk({
        mailBrain: {
            triApprisCount: Number(data.triApprisCount) || 0,
            confianceCount: Number(data.confianceCount) || 0,
            ficheCount: Number(data.ficheCount) || fiches.length,
            quotaGmailSuspendu: Boolean(data.quotaGmailSuspendu),
            fiches: fiches.slice(0, limit),
            untrustedDataFence: wrapUntrustedPromptData(fiches.slice(0, limit)),
            updatedAt: data.updatedAt ?? null,
        },
    });
}

const ALLOWED_BRIDGE_ACTIONS = new Set(['copilote-executer', 'annuler-action']);

async function forwardSafeWebAppAction({ webappUrl, webappSecret, action, body, fetchImpl }) {
    if (!ALLOWED_BRIDGE_ACTIONS.has(action)) {
        throw new Error(`Disallowed bridge action: ${action}`);
    }
    if (!webappUrl || !webappSecret) return { forwarded: false, reason: 'webapp_not_configured' };
    const u = new URL(webappUrl);
    u.searchParams.set('action', action);
    u.searchParams.set('secret', webappSecret);
    const rep = await (fetchImpl ?? fetch)(u.toString(), {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify(body ?? {}),
    });
    if (!rep.ok) return { forwarded: false, status: rep.status };
    const json = await rep.json().catch(() => ({ ok: false }));
    return { forwarded: true, response: json };
}

async function handleManage(args, opts) {
    const { projectId, firestore, busFirestore } = resolveClients(opts);
    const action = String(args?.action ?? '').trim();
    const nowMs = (opts.now ?? Date.now)();
    const nowIso = new Date(nowMs).toISOString();
    const ownerUid = String(opts.ownerUid ?? 'owner').trim();

    if (!['approve_copilote', 'dismiss_copilote', 'queue_action', 'rollback_action', 'sync_mirror'].includes(action)) {
        return toolError('INVALID_ACTION', `Unsupported action: ${action}`);
    }

    // Sanctuary protection before confirmToken / dryRun
    const targetCandidate = `${args?.targetId ?? ''} ${args?.targetPath ?? ''} ${args?.payload?.domaine ?? ''} ${args?.payload?.chemin ?? ''}`;
    if (isSanctuaryProtected(targetCandidate, args?.payload?.domaine)) {
        return toolError('SANCTUARY_PROTECTED', 'Sanctuaries (04 · Immigration, Observatoire IA, Anna) are strictly read-only.');
    }

    let existingCard = null;
    if (action === 'approve_copilote' || action === 'dismiss_copilote') {
        const cardId = safeDocSlug(args?.cardId ?? '', '');
        if (!cardId || cardId === 'item') return toolError('INVALID_ARGS', 'cardId is required');
        existingCard = await firestore.get(`copilote/${cardId}`);
        if (!existingCard?.data) return toolError('NOT_FOUND', `Copilote card not found: ${cardId}`);
        const card = existingCard.data;
        if (card.metadata?.sanctuaire || isSanctuaryProtected(card.metadata?.chemin, card.domain)) {
            return toolError('SANCTUARY_PROTECTED', 'Sanctuary copilote cards cannot be mutated.');
        }
    }

    let existingAction = null;
    if (action === 'rollback_action') {
        const actionId = safeDocSlug(args?.actionId ?? '', '');
        if (!actionId || actionId === 'item') return toolError('INVALID_ARGS', 'actionId is required');
        existingAction = await firestore.get(`actions/${actionId}`);
        if (!existingAction?.data) return toolError('NOT_FOUND', `Action not found: ${actionId}`);
        if (existingAction.data.payload?.sanctuaire || isSanctuaryProtected(existingAction.data.targetId, '')) {
            return toolError('SANCTUARY_PROTECTED', 'Sanctuary actions cannot be mutated.');
        }
    }

    const confirmArgs = {
        action,
        cardId: args?.cardId ?? null,
        actionId: args?.actionId ?? null,
        targetId: args?.targetId ?? null,
        actionType: args?.actionType ?? null,
    };

    if (args?.dryRun === true || !args?.confirmToken) {
        const issued = await issueConfirmToken({
            busFirestore,
            firestore,
            projectId,
            action,
            args: confirmArgs,
            appId: 'driveai',
            now: opts.now,
        });
        return toolOk({
            dryRun: true,
            requiresConfirmation: true,
            action,
            confirmToken: issued.confirmToken,
            expiresAt: issued.expiresAt,
        });
    }

    const verified = await verifyAndConsumeConfirmToken({
        busFirestore,
        firestore,
        projectId,
        confirmToken: args.confirmToken,
        action,
        args: confirmArgs,
        appId: 'driveai',
        now: opts.now,
    });
    if (!verified.ok) {
        return toolError('CONFIRM_TOKEN_INVALID', `Confirmation failed: ${verified.reason || 'invalid'}`);
    }

    if (action === 'approve_copilote' || action === 'dismiss_copilote') {
        const cardId = safeDocSlug(args.cardId, '');
        const nextStatus = action === 'approve_copilote' ? 'approved' : 'dismissed';
        const nextDoc = {
            ...existingCard.data,
            status: nextStatus,
            updatedAt: nowIso,
        };
        await firestore.patch(`copilote/${cardId}`, nextDoc, { updateTime: existingCard.updateTime });
        const bridgeRes = await forwardSafeWebAppAction({
            webappUrl: opts.webappUrl,
            webappSecret: opts.webappSecret,
            action: 'copilote-executer',
            body: { id: cardId, decision: action === 'approve_copilote' ? 'executer' : 'ignorer' },
            fetchImpl: opts.fetchImpl,
        });
        return toolOk({ executed: true, action, cardId, status: nextStatus, bridge: bridgeRes });
    }

    if (action === 'queue_action') {
        const cleanType = sanitizeAgainstPromptInjection(args?.actionType ?? 'manual_task', 60);
        const cleanTarget = sanitizeAgainstPromptInjection(args?.targetId ?? '', 140);
        if (!cleanTarget) return toolError('INVALID_ARGS', 'targetId is required');
        const newId = safeDocSlug(`act_${nowMs}_${Math.random().toString(36).slice(2, 7)}`, '');
        const docPayload = {
            ownerUid,
            id: newId,
            actionType: cleanType,
            targetId: cleanTarget,
            status: 'pending',
            payload: { source: 'mcp', sanctuaire: false },
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        await firestore.patch(`actions/${newId}`, docPayload, { exists: false });
        return toolOk({ executed: true, action, actionId: newId, status: 'pending' });
    }

    if (action === 'rollback_action') {
        const actionId = safeDocSlug(args.actionId, '');
        const nextDoc = {
            ...existingAction.data,
            status: 'failed',
            payload: { ...(existingAction.data.payload ?? {}), rolledBackAt: nowIso },
            updatedAt: nowIso,
        };
        await firestore.patch(`actions/${actionId}`, nextDoc, { updateTime: existingAction.updateTime });
        const bridgeRes = await forwardSafeWebAppAction({
            webappUrl: opts.webappUrl,
            webappSecret: opts.webappSecret,
            action: 'annuler-action',
            body: { actionId },
            fetchImpl: opts.fetchImpl,
        });
        return toolOk({ executed: true, action, actionId, status: 'failed', bridge: bridgeRes });
    }

    // action === 'sync_mirror'
    const mirror = opts.mirrorOverride ?? await fetchMirrorFromWebApp({
        webappUrl: opts.webappUrl,
        syncSecret: opts.syncSecret ?? opts.webappSecret,
        fetchImpl: opts.fetchImpl,
    });
    const syncRes = await syncMirrorToFirestore({
        mirror,
        driveaiFirestore: firestore,
        busFirestore,
        projectId,
        ownerUid,
        fetchImpl: opts.fetchImpl,
        now: opts.now,
    });
    return toolOk({ executed: true, action, sync: syncRes });
}

export function traiterMcpDriveAI(request, opts = {}) {
    const handler = createMcpHandler({
        appId: 'driveai',
        appName: 'DriveAI',
        version: '2.0.0',
        tokenPrefix: 'da',
        defaultHost: opts.defaultHost ?? 'drive-hub.web.app',
        tools: DRIVEAI_TOOLS,
        callTool: async (name, args, ctx) => {
            const mergedOpts = { ...opts, ...ctx };
            switch (name) {
                case 'driveai_overview':
                    return handleOverview(args, mergedOpts);
                case 'driveai_copilote':
                    return handleCopilote(args, mergedOpts);
                case 'driveai_taxonomy':
                    return handleTaxonomy(args, mergedOpts);
                case 'driveai_mail_brain':
                    return handleMailBrain(args, mergedOpts);
                case 'driveai_manage_engine_and_actions':
                    return handleManage(args, mergedOpts);
                default:
                    return toolError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
            }
        },
    });
    return handler(request, opts);
}

export function resetMcpTestState() {
    resetOauthTestState();
    resetFirestoreTestState();
}
