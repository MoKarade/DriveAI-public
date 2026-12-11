// cloudrun/proxy/mirror-sync.mjs — Sanitization ADR-0007, OCC mirror sync to `databases/driveai`,
// and typed `ecosystem-bus` snapshot + event emission via `mcp-core`.
import {
    ECOSYSTEM_BUS_DB_ID,
    assertNoSecretsOrPii,
    createEcosystemBridge,
    firestoreClient,
    redactSecretsAndPii,
} from './mcp-core/index.mjs';

export const SANCTUARY_NAMES = Object.freeze([
    '04 · Immigration',
    'Observatoire IA',
    'Anna',
]);

const FORBIDDEN_RAW_KEYS = new Set([
    'rawText', 'rawContent', 'body', 'emailBody', 'ocrText',
    'content', 'text', 'extrait', 'corps', 'texteOCR',
    'apiKeys', 'secret', 'secrets', 'token',
]);

const MAX_OCC_RETRIES = 4;

export function normText(s) {
    return String(s ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function isSanctuaryProtected(chemin, domaine) {
    const parts = [domaine, ...String(chemin ?? '').split('/')];
    return parts.some((seg) => {
        const n = normText(seg);
        if (!n) return false;
        return (
            n === '04 · immigration' ||
            n.startsWith('04 · immigration') ||
            n === 'observatoire ia' ||
            n.startsWith('observatoire ia') ||
            n === 'anna' ||
            n.startsWith('anna ')
        );
    });
}

export function safeDocSlug(raw, prefix = '') {
    const clean = normText(raw)
        .replace(/[^a-z0-9_.:|-]+/g, '_')
        .replace(/^_+|_+$/g, '');
    const pfxNorm = prefix ? `${normText(prefix).replace(/[^a-z0-9_.-]+/g, '_')}_` : '';
    const effectivePrefix = pfxNorm && clean && !clean.startsWith(pfxNorm) ? pfxNorm : '';
    const full = `${effectivePrefix}${clean || 'item'}`.slice(0, 110);
    return /^[a-zA-Z0-9_\-.:|]+$/.test(full) ? full : 'item_sanitise';
}

export function stripForbiddenRawKeys(value) {
    if (typeof value === 'string') return redactSecretsAndPii(value);
    if (Array.isArray(value)) return value.map(stripForbiddenRawKeys);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_RAW_KEYS.has(k)) continue;
        out[k] = stripForbiddenRawKeys(v);
    }
    return out;
}

function finiteOrNull(val) {
    if (val === '' || val === null || val === undefined || typeof val === 'boolean') return null;
    const n = typeof val === 'number' ? val : Number(String(val).replace(',', '.').trim());
    return Number.isFinite(n) ? n : null;
}

function normalizeCopiloteStatus(raw) {
    const s = normText(raw);
    if (s === 'executed' || s === 'applique' || s === 'execute') return 'executed';
    if (s === 'approved' || s === 'valide' || s === 'auto') return 'approved';
    if (s === 'dismissed' || s === 'ignore' || s === 'rejete') return 'dismissed';
    return 'pending';
}

function normalizeEntityStatus(raw) {
    const s = normText(raw);
    if (s === 'validee' || s === 'valide') return 'validee';
    if (s === 'rejetee' || s === 'rejete') return 'rejetee';
    if (s === 'ignoree' || s === 'ignore') return 'ignoree';
    return 'en_attente';
}

function normalizeActionStatus(raw) {
    const s = normText(raw);
    if (s === 'failed' || s === 'annule' || s === 'echec' || s === 'erreur') return 'failed';
    if (s === 'running' || s === 'en_cours') return 'running';
    if (s === 'pending' || s === 'en_attente' || s === 'propose') return 'pending';
    return 'done';
}

/**
 * Sanitizes a DriveAI mirror snapshot to enforce ADR-0007 (0 raw text, 0 PII/secrets)
 * and sanctuary masking, producing documents matching `rules/firestore.driveai.rules`.
 */
export function sanitizeMirrorSnapshot(rawMirror, ownerUid, nowMs = Date.now()) {
    const raw = stripForbiddenRawKeys(rawMirror && typeof rawMirror === 'object' ? rawMirror : {});
    const nowIso = new Date(nowMs).toISOString();
    const uid = String(ownerUid || raw.ownerUid || 'owner').trim();

    const rawState = raw.stateEngine && typeof raw.stateEngine === 'object' ? raw.stateEngine : {};
    const stateEngine = {
        ownerUid: uid,
        adr: 'ADR-0007',
        versionMoteur: String(rawState.versionMoteur ?? raw.versionMoteur ?? '').slice(0, 64),
        heartbeatMs: Number(rawState.heartbeatMs ?? raw.heartbeatMs) || 0,
        sante: Array.isArray(rawState.sante) ? rawState.sante.slice(0, 20).map((s) => String(s).slice(0, 220)) : [],
        telemetrie: Array.isArray(rawState.telemetrie) ? rawState.telemetrie.slice(0, 40) : [],
        couts: Array.isArray(rawState.couts) ? rawState.couts.slice(0, 40) : [],
        reglages: Array.isArray(rawState.reglages) ? rawState.reglages.slice(0, 30) : [],
        progression: Array.isArray(rawState.progression) ? rawState.progression.slice(0, 50) : [],
        updatedAt: String(rawState.updatedAt || raw.updatedAt || nowIso),
    };

    const signaux = (Array.isArray(raw.signaux) ? raw.signaux : []).slice(0, 200).map((s) => {
        const domaine = String(s.domaine ?? '').slice(0, 100);
        const chemin = String(s.chemin ?? '').slice(0, 180);
        const sanctuaire = Boolean(s.sanctuaire) || isSanctuaryProtected(chemin, domaine);
        const fileId = safeDocSlug(s.fileId || s.id || '', 'sig');
        return {
            ownerUid: uid,
            fileId,
            categorie: sanctuaire ? 'sanctuaire' : String(s.categorie ?? '').slice(0, 80),
            fournisseur: sanctuaire ? '[Sanctuaire protégé]' : String(s.fournisseur ?? '').slice(0, 120),
            domaine,
            chemin: sanctuaire ? '[Sanctuaire protégé]' : chemin,
            dateDoc: String(s.dateDoc ?? '').slice(0, 20),
            dateExpiration: String(s.dateExpiration ?? '').slice(0, 20),
            montant: sanctuaire ? null : finiteOrNull(s.montant),
            devise: sanctuaire ? '' : String(s.devise ?? '').slice(0, 10),
            finGarantie: String(s.finGarantie ?? '').slice(0, 20),
            delaiRetour: String(s.delaiRetour ?? '').slice(0, 20),
            statutReclamation: sanctuaire ? 'non-applicable' : String(s.statutReclamation ?? '').slice(0, 32),
            haussePct: sanctuaire ? null : finiteOrNull(s.haussePct),
            hausseMontant: sanctuaire ? null : finiteOrNull(s.hausseMontant),
            sanctuaire,
            updatedAt: nowIso,
        };
    }).filter((s) => s.fileId !== 'sig_item');

    const copilote = (Array.isArray(raw.copilote) ? raw.copilote : []).slice(0, 150).map((c) => {
        const domain = String(c.domain ?? c.domaine ?? 'general').slice(0, 100);
        const chemin = String(c.chemin ?? '').slice(0, 180);
        const sanctuaire = Boolean(c.sanctuaire) || isSanctuaryProtected(chemin, domain);
        const cardId = safeDocSlug(c.cardId || c.id || '', 'cop');
        const prioRaw = Number(c.priority ?? 5);
        const priority = Number.isFinite(prioRaw) ? Math.max(0, Math.min(10, Math.round(prioRaw))) : 5;
        const metadata = {
            sanctuaire,
            ...(sanctuaire ? {} : {
                chemin: chemin.slice(0, 160),
                haussePct: finiteOrNull(c.haussePct ?? c.metadata?.haussePct),
                hausseMontant: finiteOrNull(c.hausseMontant ?? c.metadata?.hausseMontant),
            }),
        };
        return {
            ownerUid: uid,
            cardId,
            title: sanctuaire ? '[Sanctuaire protégé]' : String(c.title ?? c.titre ?? 'Carte Copilote').slice(0, 160),
            domain,
            kind: String(c.kind ?? c.type ?? 'signal').slice(0, 48),
            status: normalizeCopiloteStatus(c.status ?? c.statut),
            priority,
            ...(c.targetFileId && !sanctuaire ? { targetFileId: String(c.targetFileId).slice(0, 80) } : {}),
            metadata,
            createdAt: String(c.createdAt || c.horodatage || nowIso),
            updatedAt: nowIso,
        };
    }).filter((c) => c.cardId !== 'cop_item');

    const entites = (Array.isArray(raw.entites) ? raw.entites : []).slice(0, 250).map((e) => {
        const domaine = String(e.domaine ?? '').slice(0, 100);
        const sanctuaire = isSanctuaryProtected('', domaine) || isSanctuaryProtected(e.nom, domaine);
        const nom = sanctuaire ? '[Sanctuaire protégé]' : String(e.nom ?? '').slice(0, 120);
        const slug = safeDocSlug(e.slug || nom, domaine);
        return {
            ownerUid: uid,
            slug,
            nom,
            domaine,
            categorie: String(e.categorie ?? '').slice(0, 80),
            type: String(e.type ?? '').slice(0, 60),
            statut: normalizeEntityStatus(e.statut),
            ...(e.dossierId && !sanctuaire ? { dossierId: String(e.dossierId).slice(0, 80) } : {}),
            vuCount: Math.max(0, Math.round(Number(e.vuCount) || 0)),
            createdAt: String(e.createdAt || nowIso),
            updatedAt: nowIso,
        };
    }).filter((e) => Boolean(e.nom));

    const liens = (Array.isArray(raw.liens) ? raw.liens : []).slice(0, 200).map((l, idx) => {
        const domaine = String(l.domaine ?? '').slice(0, 100);
        const label = String(l.label ?? '').slice(0, 120);
        const sanctuaire = isSanctuaryProtected(label, domaine);
        const id = safeDocSlug(l.id || `${l.sourceId || 'src'}_${l.targetId || idx}`, 'lnk');
        return {
            ownerUid: uid,
            id,
            sourceType: String(l.sourceType ?? 'gmail_thread').slice(0, 40),
            sourceId: String(l.sourceId ?? `msg_${idx}`).slice(0, 80),
            targetType: String(l.targetType ?? 'drive_file').slice(0, 40),
            targetId: String(l.targetId ?? 'unknown').slice(0, 80),
            relation: String(l.relation ?? 'mail_piece_jointe').slice(0, 60),
            label: sanctuaire ? '[Sanctuaire protégé]' : label,
            domaine,
            createdAt: String(l.createdAt || nowIso),
            updatedAt: nowIso,
        };
    });

    const actions = (Array.isArray(raw.actions) ? raw.actions : []).slice(0, 150).map((a) => {
        const targetId = String(a.targetId ?? '').slice(0, 140);
        const sanctuaire = Boolean(a.payload?.sanctuaire) || isSanctuaryProtected(targetId, '');
        const id = safeDocSlug(a.id || '', 'act');
        return {
            ownerUid: uid,
            id,
            actionType: String(a.actionType ?? 'action').slice(0, 60),
            targetId: sanctuaire ? '[Sanctuaire protégé]' : targetId,
            status: normalizeActionStatus(a.status),
            payload: {
                sanctuaire,
                horodatage: String(a.payload?.horodatage ?? a.createdAt ?? nowIso).slice(0, 40),
            },
            createdAt: String(a.createdAt || nowIso),
            updatedAt: nowIso,
        };
    }).filter((a) => a.id !== 'act_item');

    const rawMail = raw.mailBrain && typeof raw.mailBrain === 'object' ? raw.mailBrain : {};
    const mailBrain = {
        ownerUid: uid,
        triApprisCount: Math.max(0, Math.round(Number(rawMail.triApprisCount) || 0)),
        confianceCount: Math.max(0, Math.round(Number(rawMail.confianceCount) || 0)),
        ficheCount: Math.max(0, Math.round(Number(rawMail.ficheCount) || 0)),
        quotaGmailSuspendu: Boolean(rawMail.quotaGmailSuspendu),
        fiches: (Array.isArray(rawMail.fiches) ? rawMail.fiches : []).slice(0, 100).map((f) => ({
            domaineExpediteur: String(f.domaineExpediteur ?? '').slice(0, 80),
            filsVus: Math.max(0, Math.round(Number(f.filsVus) || 0)),
            lus: Math.max(0, Math.round(Number(f.lus) || 0)),
            repondus: Math.max(0, Math.round(Number(f.repondus) || 0)),
            etoiles: Math.max(0, Math.round(Number(f.etoiles) || 0)),
            sansLire: Math.max(0, Math.round(Number(f.sansLire) || 0)),
        })).filter((f) => Boolean(f.domaineExpediteur)),
        updatedAt: String(rawMail.updatedAt || nowIso),
    };

    const rawPaies = raw.rapportsPaies && typeof raw.rapportsPaies === 'object' ? raw.rapportsPaies : {};
    const employeurs = (Array.isArray(rawPaies.employeurs) ? rawPaies.employeurs : []).slice(0, 30).map((e) => ({
        employeur: String(e.employeur ?? '').slice(0, 100),
        presentsCount: Math.max(0, Math.round(Number(e.presentsCount) || 0)),
        manquantsCount: Math.max(0, Math.round(Number(e.manquantsCount) || 0)),
        manquants: (Array.isArray(e.manquants) ? e.manquants : []).slice(0, 36).map((m) => String(m).slice(0, 32)),
    })).filter((e) => Boolean(e.employeur));
    const rapportsPaies = {
        ownerUid: uid,
        employeurs,
        totalManquants: employeurs.reduce((sum, e) => sum + e.manquantsCount, 0),
        updatedAt: String(rawPaies.updatedAt || nowIso),
    };

    const sanitized = {
        schemaVersion: 1,
        adr: 'ADR-0007',
        updatedAt: nowIso,
        stateEngine,
        signaux,
        copilote,
        entites,
        liens,
        mailBrain,
        actions,
        rapportsPaies,
    };

    assertNoSecretsOrPii(sanitized);
    return sanitized;
}

function matchesFiscalCareer(signal) {
    const hay = normText(`${signal.categorie} ${signal.chemin} ${signal.fournisseur} ${signal.domaine}`);
    return /\b(paie|bulletin|talon|salaire|t4|rl-?1|rl-?31|releve 1|releve 31|fiscal|impot)\b/.test(hay);
}

function matchesVehicleInvoice(signal) {
    const pathNorm = normText(signal.chemin);
    const domainNorm = normText(signal.domaine);
    const inVehicleFolder = pathNorm.includes('03 · logement & vehicule/vehicule') || pathNorm.includes('logement & vehicule/vehicule') || (domainNorm.includes('vehicule') && pathNorm.includes('vehicule'));
    if (!inVehicleFolder) return false;
    const catNorm = normText(`${signal.categorie} ${signal.chemin}`);
    return /\b(facture|recu|invoice|entretien|assurance|garage|immatriculation|pneu|reparation|carburant)\b/.test(catNorm) || finiteOrNull(signal.montant) !== null;
}

function parseHikeMetrics(item) {
    const pctDirect = finiteOrNull(item.haussePct ?? item.metadata?.haussePct);
    const amtDirect = finiteOrNull(item.hausseMontant ?? item.metadata?.hausseMontant);
    if (pctDirect !== null && amtDirect !== null) {
        return { pct: pctDirect, montant: amtDirect };
    }
    const text = String(item.title ?? '');
    const pctMatch = text.match(/\+?\s*(\d+(?:[.,]\d+)?)\s*%/);
    const amtMatch = text.match(/\+?\s*(\d+(?:[.,]\d+)?)\s*\$/);
    const pct = pctDirect ?? (pctMatch ? Number(pctMatch[1].replace(',', '.')) : null);
    const montant = amtDirect ?? (amtMatch ? Number(amtMatch[1].replace(',', '.')) : null);
    return { pct, montant };
}

/**
 * Extracts compact cross-app snapshot fields & typed ecosystem-bus events.
 * Strictly ignores sanctuaries (`04 · Immigration`, `Observatoire IA`, `Anna`).
 */
export function extractEcosystemSignalsAndEvents(sanitizedMirror) {
    const m = sanitizedMirror;
    const fiscalSignals = [];
    const vehicleDocSignals = [];
    const careerDocSignals = [];
    const events = [];

    for (const emp of m.rapportsPaies.employeurs) {
        careerDocSignals.push({
            employeur: emp.employeur,
            presentsCount: emp.presentsCount,
            manquantsCount: emp.manquantsCount,
            manquants: emp.manquants.slice(0, 12),
        });
    }

    for (const sig of m.signaux) {
        if (sig.sanctuaire || isSanctuaryProtected(sig.chemin, sig.domaine)) continue;

        if (matchesFiscalCareer(sig)) {
            const entry = {
                fileId: sig.fileId,
                categorie: sig.categorie,
                fournisseur: sig.fournisseur,
                dateDoc: sig.dateDoc,
                montant: sig.montant,
                devise: sig.devise || 'CAD',
            };
            fiscalSignals.push(entry);
            careerDocSignals.push(entry);
            events.push({
                type: 'driveai.fiscal_career_doc',
                targetApp: 'financeai',
                severity: 'info',
                dedupeKey: `driveai_fiscal_${sig.fileId}_${sig.dateDoc || 'nd'}`,
                title: `Document paie/fiscal détecté (${sig.categorie || 'Revenu'})`,
                summary: `${sig.fournisseur || 'Employeur'} · ${sig.dateDoc || 'date inconnue'}`,
                payload: entry,
            });
        }

        if (sig.statutReclamation === 'a-reclamer') {
            events.push({
                type: 'driveai.reimbursement_claimable',
                targetApp: 'financeai',
                severity: 'warn',
                dedupeKey: `driveai_reclamer_${sig.fileId}`,
                title: `Remboursement à réclamer (${sig.fournisseur || 'Fournisseur'})`,
                summary: `${sig.categorie || 'Dépense'} · ${sig.montant ?? '?'} ${sig.devise || 'CAD'}`,
                payload: {
                    fileId: sig.fileId,
                    fournisseur: sig.fournisseur,
                    categorie: sig.categorie,
                    montant: sig.montant,
                    devise: sig.devise || 'CAD',
                    dateDoc: sig.dateDoc,
                },
            });
        }

        if (matchesVehicleInvoice(sig)) {
            const vEntry = {
                fileId: sig.fileId,
                fournisseur: sig.fournisseur,
                categorie: sig.categorie,
                dateDoc: sig.dateDoc,
                montant: sig.montant,
                devise: sig.devise || 'CAD',
                chemin: sig.chemin,
            };
            vehicleDocSignals.push(vEntry);
            events.push({
                type: 'driveai.vehicle_invoice',
                targetApp: 'carai',
                severity: 'info',
                dedupeKey: `driveai_vehicle_${sig.fileId}`,
                title: `Facture véhicule classée (${sig.fournisseur || 'Garage'})`,
                summary: `${sig.categorie || 'Entretien'} · ${sig.montant ?? '?'} ${sig.devise || 'CAD'} · ${sig.dateDoc || ''}`,
                payload: vEntry,
            });
        }

        if (sig.haussePct !== null && sig.hausseMontant !== null && sig.haussePct >= 10 && sig.hausseMontant >= 5) {
            events.push({
                type: 'driveai.bill_hike',
                targetApp: 'financeai',
                severity: 'warn',
                dedupeKey: `driveai_hike_sig_${sig.fileId}_${Math.round(sig.haussePct)}_${Math.round(sig.hausseMontant)}`,
                title: `Hausse facture >=10% & >=5$ (${sig.fournisseur || 'Fournisseur'})`,
                summary: `+${sig.haussePct}% (+${sig.hausseMontant} ${sig.devise || 'CAD'})`,
                payload: {
                    fileId: sig.fileId,
                    fournisseur: sig.fournisseur,
                    haussePct: sig.haussePct,
                    hausseMontant: sig.hausseMontant,
                    devise: sig.devise || 'CAD',
                },
            });
        }
    }

    for (const card of m.copilote) {
        if (card.metadata?.sanctuaire || isSanctuaryProtected(card.metadata?.chemin, card.domain)) continue;
        if (card.kind === 'facture-hausse') {
            const { pct, montant } = parseHikeMetrics(card);
            if (pct !== null && montant !== null && pct >= 10 && montant >= 5) {
                events.push({
                    type: 'driveai.bill_hike',
                    targetApp: 'financeai',
                    severity: 'warn',
                    dedupeKey: `driveai_hike_cop_${card.cardId}`,
                    title: `Hausse facture >=10% & >=5$ (${card.title})`,
                    summary: `+${pct}% (+${montant} $)`,
                    payload: {
                        cardId: card.cardId,
                        domain: card.domain,
                        haussePct: pct,
                        hausseMontant: montant,
                    },
                });
            }
        }
    }

    const pendingActionsCount = m.copilote.filter((c) => c.status === 'pending').length +
        m.actions.filter((a) => a.status === 'pending' || a.status === 'running').length;

    const busSnapshot = {
        adr: 'ADR-0007',
        fiscalSignals: fiscalSignals.slice(0, 40),
        vehicleDocSignals: vehicleDocSignals.slice(0, 40),
        careerDocSignals: careerDocSignals.slice(0, 40),
        pendingActionsCount,
        totalManquantsPaies: m.rapportsPaies.totalManquants,
        santeSummary: m.stateEngine.sante.slice(0, 6),
        updatedAt: m.updatedAt,
    };

    return { busSnapshot, events };
}

async function occPatch(client, docPath, payload) {
    for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
        const existing = await client.get(docPath);
        try {
            return await client.patch(
                docPath,
                payload,
                existing?.updateTime ? { updateTime: existing.updateTime } : { exists: false },
            );
        } catch (err) {
            if (err?.code === 'OCC_CONFLICT' && attempt + 1 < MAX_OCC_RETRIES) continue;
            throw err;
        }
    }
    const err = new Error(`OCC conflict on ${docPath}`);
    err.code = 'OCC_CONFLICT';
    throw err;
}

/** Bounded concurrent map helper (zero external dependency). */
async function mapPool(items, concurrency, fn) {
    if (!items.length) return [];
    const results = new Array(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (idx < items.length) {
            const current = idx++;
            results[current] = await fn(items[current], current);
        }
    });
    await Promise.all(workers);
    return results;
}

/**
 * Syncs sanitized DriveAI snapshot to `databases/driveai` + publishes `ecosystem-bus` snapshot & events.
 */
export async function syncMirrorToFirestore({
    mirror,
    driveaiFirestore,
    busFirestore,
    projectId,
    firestoreDatabaseId = 'driveai',
    ownerUid,
    fetchImpl,
    now = Date.now,
}) {
    const db = driveaiFirestore ?? firestoreClient(projectId, firestoreDatabaseId, { fetchImpl, now });
    const bus = busFirestore ?? (db.sibling ? db.sibling(ECOSYSTEM_BUS_DB_ID) : firestoreClient(projectId, ECOSYSTEM_BUS_DB_ID, { fetchImpl, now }));
    const sanitized = sanitizeMirrorSnapshot(mirror, ownerUid, now());

    await Promise.all([
        occPatch(db, 'state/engine', sanitized.stateEngine),
        occPatch(db, 'mailBrain/state', sanitized.mailBrain),
        occPatch(db, 'rapports/paies', sanitized.rapportsPaies),
    ]);

    const SYNC_CONCURRENCY = 12;
    await mapPool(sanitized.signaux, SYNC_CONCURRENCY, (sig) => occPatch(db, `signaux/${sig.fileId}`, sig));
    await mapPool(sanitized.copilote, SYNC_CONCURRENCY, (card) => occPatch(db, `copilote/${card.cardId}`, card));
    await mapPool(sanitized.entites, SYNC_CONCURRENCY, (ent) => occPatch(db, `entites/${ent.slug}`, ent));
    await mapPool(sanitized.liens, SYNC_CONCURRENCY, (lnk) => occPatch(db, `liens/${lnk.id}`, lnk));
    await mapPool(sanitized.actions, SYNC_CONCURRENCY, (act) => occPatch(db, `actions/${act.id}`, act));

    const bridge = createEcosystemBridge({
        projectId: projectId ?? db.projectId ?? bus.projectId,
        selfAppId: 'driveai',
        firestore: db,
        busFirestore: bus,
        fetchImpl,
        now,
    });
    const { busSnapshot, events } = extractEcosystemSignalsAndEvents(sanitized);
    await bridge.publishSnapshot(busSnapshot);

    const emitted = [];
    for (const ev of events) {
        const res = await bridge.emitEvent(ev);
        emitted.push({ type: ev.type, targetApp: ev.targetApp, ...res });
    }

    return {
        ok: true,
        adr: 'ADR-0007',
        syncedCounts: {
            signaux: sanitized.signaux.length,
            copilote: sanitized.copilote.length,
            entites: sanitized.entites.length,
            liens: sanitized.liens.length,
            actions: sanitized.actions.length,
            employeursPaies: sanitized.rapportsPaies.employeurs.length,
        },
        emittedEvents: emitted,
        updatedAt: sanitized.updatedAt,
    };
}

/** Pulls snapshot from DriveAI Apps Script WebApp bridge (`action=mirror-snapshot`). */
export async function fetchMirrorFromWebApp({ webappUrl, syncSecret, fetchImpl = fetch, signal }) {
    const cleanUrl = String(webappUrl ?? '').trim();
    const secret = String(syncSecret ?? '').trim();
    if (!cleanUrl || !secret) {
        throw new Error('DRIVEAI_WEBAPP_URL and DRIVEAI_SYNC_SECRET are required for pull sync');
    }
    const u = new URL(cleanUrl);
    u.searchParams.set('action', 'mirror-snapshot');
    u.searchParams.set('secret', secret);
    const rep = await fetchImpl(u.toString(), {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
        signal,
    });
    if (!rep.ok) {
        throw new Error(`WebApp mirror-snapshot HTTP ${rep.status}`);
    }
    const json = await rep.json();
    if (!json?.ok || !json.mirror) {
        throw new Error(json?.erreur || 'Invalid WebApp mirror-snapshot payload');
    }
    return json.mirror;
}
