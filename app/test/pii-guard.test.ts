import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const APP_SRC = resolve(__dirname, '../src');
const REGEX_CLE_GOOGLE = /AIzaSy[A-Za-z0-9_-]{33}/;

function listerTs(dir: string): string[] {
  const res: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) res.push(...listerTs(p));
    else if (/\.(ts|tsx)$/.test(e.name)) res.push(p);
  }
  return res;
}

describe('PII & sécurité app/', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('bloque toute clé Google API (AIzaSy...) et aucune clé ou route interdite dans app/src', () => {
    const exempleCle = `AIzaSy${'B'.repeat(33)}`;
    expect(REGEX_CLE_GOOGLE.test(exempleCle)).toBe(true);

    for (const fichier of listerTs(APP_SRC)) {
      const contenu = readFileSync(fichier, 'utf8');
      expect(REGEX_CLE_GOOGLE.test(contenu), fichier).toBe(false);
      expect(contenu.includes('generativelanguage.googleapis.com'), fichier).toBe(false);
      expect(contenu.includes('copilote-question'), fichier).toBe(false);
      expect(contenu.includes('api.anthropic.com'), fichier).toBe(false);
      expect(contenu.includes('@vercel/analytics'), fichier).toBe(false);
      expect(contenu.includes('@mokarade/hub-contract'), fichier).toBe(false);
    }
  });
});
