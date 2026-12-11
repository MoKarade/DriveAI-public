/**
 * firebase-config.test.ts — Vérifie l'unification Firebase Hosting -> Cloud Run `driveai-proxy`
 * (us-central1) : routes OAuth + `/api/**`, repli SPA en dernier, aucune ancienne `functions` / Vercel,
 * et présence des en-têtes de sécurité.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const racine = resolve(__dirname, '../..');
const lire = (p: string) => readFileSync(resolve(racine, p), 'utf8');
const firebase = JSON.parse(lire('firebase.json')) as {
  hosting: {
    public: string;
    rewrites: Array<{ source: string; destination?: string; run?: { serviceId: string; region: string } }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  functions?: unknown;
};

describe('firebase.json unifié (Cloud Run driveai-proxy)', () => {
  it('sert app/dist et ne déclare plus de legacy functions', () => {
    expect(firebase.hosting.public).toBe('app/dist');
    expect(firebase.functions).toBeUndefined();
  });

  it('route /.well-known/oauth-* et /api/** vers driveai-proxy en us-central1', () => {
    const attendues = [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/mcp',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-*',
      '/api/**',
    ];
    for (const source of attendues) {
      const r = firebase.hosting.rewrites.find((x) => x.source === source);
      expect(r?.run, source).toEqual({ serviceId: 'driveai-proxy', region: 'us-central1' });
    }
  });

  it('le repli SPA est la DERNIÈRE règle (sinon il avalerait /api/**)', () => {
    const regles = firebase.hosting.rewrites;
    expect(regles[regles.length - 1]).toEqual({ source: '**', destination: '/index.html' });
  });

  it('conserve les en-têtes de sécurité obligatoires + domaines Firestore/Firebase Auth', () => {
    const entetes = firebase.hosting.headers.find((h) => h.source === '**')!.headers;
    const parCle = Object.fromEntries(entetes.map((h) => [h.key, h.value]));
    expect(parCle['X-Content-Type-Options']).toBe('nosniff');
    expect(parCle['X-Frame-Options']).toBe('DENY');
    expect(parCle['Strict-Transport-Security']).toContain('max-age=31536000');
    expect(parCle['Content-Security-Policy-Report-Only']).toContain('https://firestore.googleapis.com');
    expect(parCle['Content-Security-Policy-Report-Only']).toContain('https://identitytoolkit.googleapis.com');
  });
});
