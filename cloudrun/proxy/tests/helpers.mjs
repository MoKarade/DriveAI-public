import { generateKeyPairSync, sign } from 'node:crypto';

export function makeFakeFirestore(projectId = 'ecosystem-hubperso', dbId = 'driveai', sharedMap = new Map()) {
    function makeClient(currentDbId) {
        const prefix = `${currentDbId}::`;
        let seq = 1;
        return {
            projectId,
            dbId: currentDbId,
            sibling(peerDbId) {
                return makeClient(peerDbId);
            },
            async get(docPath) {
                const rec = sharedMap.get(prefix + docPath);
                if (!rec) return null;
                return { data: structuredClone(rec.data), updateTime: rec.updateTime, exists: true };
            },
            async list(colPath, opts = {}) {
                const wantPrefix = `${prefix}${colPath}/`;
                const docs = [];
                for (const [k, rec] of sharedMap.entries()) {
                    if (!k.startsWith(wantPrefix)) continue;
                    const rest = k.slice(wantPrefix.length);
                    if (rest.includes('/')) continue;
                    docs.push({ id: rest, data: structuredClone(rec.data), updateTime: rec.updateTime });
                }
                const limit = Number(opts.pageSize) || docs.length;
                return { documents: docs.slice(0, limit), nextPageToken: null };
            },
            async query(colPath, opts = {}) {
                return this.list(colPath, opts);
            },
            async patch(docPath, data, opts = {}) {
                const key = prefix + docPath;
                const existing = sharedMap.get(key);
                if (opts.exists === false && existing) {
                    const err = new Error(`Already exists: ${docPath}`);
                    err.code = 'OCC_CONFLICT';
                    throw err;
                }
                if (opts.updateTime && (!existing || existing.updateTime !== opts.updateTime)) {
                    const err = new Error(`OCC mismatch on ${docPath}`);
                    err.code = 'OCC_CONFLICT';
                    throw err;
                }
                const updateTime = `2026-12-11T12:00:0${seq++}.${String(seq).padStart(3, '0')}Z`;
                sharedMap.set(key, { data: structuredClone(data), updateTime });
                return { data: structuredClone(data), updateTime };
            },
            async delete(docPath) {
                sharedMap.delete(prefix + docPath);
            },
        };
    }
    return makeClient(dbId);
}

export function makeFirebaseAuthFixture({
    projectId = 'ecosystem-hubperso',
    ownerUid = 'uid_marc_owner',
    ownerEmail = 'marc@example.com',
} = {}) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const kid = 'test_key_1';
    const certsStore = { [kid]: pubPem };

    function signJwt(overrides = {}) {
        const nowSec = Math.floor(Date.now() / 1000);
        const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
        const payloadObj = {
            aud: projectId,
            iss: `https://securetoken.google.com/${projectId}`,
            sub: ownerUid,
            user_id: ownerUid,
            email: ownerEmail,
            email_verified: true,
            iat: nowSec - 10,
            exp: nowSec + 3600,
            ...overrides,
        };
        const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
        const sig = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
        return `${header}.${payload}.${sig}`;
    }

    return { certsStore, signJwt, projectId, ownerUid, ownerEmail };
}
