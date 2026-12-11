import { describe, it, expect, vi, afterEach } from 'vitest';
import { lireFirebaseEnv, firebaseEstConfigure, utilisateurEstProprietaire } from '../src/services/firebaseClient';
import { estCheminSanctuaire, trancherCarteCopiloteFirestore, enregistrerActionFirestore } from '../src/services/firestoreMirror';
import { genererViaProxyAi } from '../src/services/aiProxyClient';

describe('services Firebase unifiés (Auth OWNER_UID, Firestore driveai, /api/ai/generate)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('lireFirebaseEnv utilise driveai par défaut et utilisateurEstProprietaire exige emailVerified + OWNER_UID', () => {
    const env = lireFirebaseEnv();
    expect(env.firestoreDbId).toBe('driveai');
    expect(firebaseEstConfigure({ ...env, apiKey: '', projectId: '', appId: '' })).toBe(false);

    expect(utilisateurEstProprietaire({ uid: 'uid_marc', emailVerified: false }, 'uid_marc')).toBe(false);
    expect(utilisateurEstProprietaire({ uid: 'autre', emailVerified: true }, 'uid_marc')).toBe(false);
    expect(utilisateurEstProprietaire({ uid: 'uid_marc', emailVerified: true }, 'uid_marc')).toBe(true);
  });

  it('firestoreMirror bloque toute mutation sur les sanctuaires (04 · Immigration, Observatoire IA, Anna)', async () => {
    expect(estCheminSanctuaire('04 · Immigration/Permis', '04 · Immigration')).toBe(true);
    expect(estCheminSanctuaire('Observatoire IA/Sources', 'Observatoire IA')).toBe(true);
    expect(estCheminSanctuaire('Anna/Sante', 'Anna')).toBe(true);
    expect(estCheminSanctuaire('02 · Finances/Bell', '02 · Finances')).toBe(false);

    await expect(
      trancherCarteCopiloteFirestore({ cardId: 'c1', domain: '04 · Immigration', metadata: { sanctuaire: true } }, 'approved'),
    ).rejects.toThrow(/Sanctuaire protégé/);

    await expect(
      enregistrerActionFirestore({ id: 'a1', ownerUid: 'u1', actionType: 'deplacer', targetId: 'Anna/Doc', domaine: 'Anna' }),
    ).rejects.toThrow(/Sanctuaire protégé/);
  });

  it('aiProxyClient appelle POST /api/ai/generate avec Bearer Firebase ID Token sans clé client', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      model: 'gemini-2.5-flash',
      response: { candidates: [{ content: { parts: [{ text: 'Synthèse prête' }] } }] },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const rep = await genererViaProxyAi({
      question: 'Combien de factures à réclamer ?',
      contexteMetadata: '2 factures a-reclamer',
      tokenProvider: async () => 'firebase_jwt_mock',
    });

    expect(rep.ok).toBe(true);
    expect(rep.reponse).toBe('Synthèse prête');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, reqInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ai/generate');
    expect((reqInit.headers as Record<string, string>).authorization).toBe('Bearer firebase_jwt_mock');
  });
});
