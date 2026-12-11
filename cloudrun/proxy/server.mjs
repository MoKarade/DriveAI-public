// cloudrun/proxy/server.mjs — Point d'entrée HTTP Node 24 ESM pour `driveai-proxy` sur Cloud Run.
import { BODY_MAX_BYTES, startMcpHttpServer } from './mcp-core/server-core.mjs';
import { traiter } from './relais.mjs';

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const PROXY_OPTS = {
    projectId:
        process.env.ECOSYSTEM_PROJECT_ID ??
        process.env.DRIVEAI_PROJECT_ID ??
        process.env.GOOGLE_CLOUD_PROJECT ??
        'ecosystem-hubperso',
    hubProjectId:
        process.env.ECOSYSTEM_PROJECT_ID ??
        process.env.GOOGLE_CLOUD_PROJECT ??
        'ecosystem-hubperso',
    firestoreDatabaseId:
        process.env.FIRESTORE_DB_ID ??
        process.env.DRIVEAI_FIRESTORE_DB_ID ??
        'driveai',
    ownerUid: process.env.OWNER_UID ?? process.env.DRIVEAI_OWNER_UID,
    ownerEmail: process.env.OWNER_EMAIL,
    mcpToken: process.env.MCP_TOKEN,
    geminiApiKey: process.env.GEMINI_API_KEY,
    webappUrl: process.env.DRIVEAI_WEBAPP_URL,
    webappSecret: process.env.DRIVEAI_WEBAPP_SECRET,
    syncSecret: process.env.DRIVEAI_SYNC_SECRET ?? process.env.DRIVEAI_WEBAPP_SECRET,
    appId: 'driveai',
    appName: 'DriveAI',
    tokenPrefix: 'da',
    defaultHost: process.env.DRIVEAI_DEFAULT_HOST ?? 'drive-hub-qc.web.app',
};

startMcpHttpServer(traiter, {
    ...PROXY_OPTS,
    maxBodyBytes: Math.min(BODY_MAX_BYTES, MAX_BODY_BYTES),
    onListen: () => {
        const port = Number(process.env.PORT) || 8080;
        console.error(`[driveai-proxy] listening on ${port}`);
    },
});
