/**
 * sentry.test.ts — verrou de la remontée d'erreurs côté navigateur (`src/sentry.ts`, tâche #495).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as navigateur from '../src/sentry';

const DSN = 'https://cle-publique@o123.ingest.exemple.test/4567';
const lire = (chemin: string): string => readFileSync(resolve(__dirname, chemin), 'utf8');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  navigateur.reinitialiserSentryPourTest();
});

describe('src/sentry.ts — DSN, message, pile', () => {
  it('lireDsn : https + clé + projet numérique, sinon éteint', () => {
    expect(navigateur.lireDsn(DSN)?.urlEnveloppe).toBe(
      'https://o123.ingest.exemple.test/api/4567/envelope/?sentry_version=7&sentry_key=cle-publique&sentry_client=driveai-sans-sdk%2F1',
    );
    expect(navigateur.lireDsn('https://cle@exemple.test/prefixe/9')?.urlEnveloppe).toContain('https://exemple.test/prefixe/api/9/envelope/');
    for (const mauvais of [undefined, '', '   ', 'pas une url', 'http://cle@exemple.test/1', 'https://exemple.test/1',
      'https://cle@exemple.test/', 'https://cle@exemple.test/abc']) {
      expect(navigateur.lireDsn(mauvais), String(mauvais)).toBeNull();
    }
  });

  it('messagePublic : coupe au premier « : » (le corps d\'une réponse Google ne part pas)', () => {
    expect(navigateur.messagePublic(new Error('Google API 403 : droits-fichier : {"error":{"message":"File Document-Fictif-A.pdf"}}')))
      .toBe('Google API 403');
    expect(navigateur.messagePublic('Déplacement refusé (garde-fous) : Dossier Immigration 2026')).toBe('Déplacement refusé (garde-fous)');
  });

  it('messagePublic : masque adresses, URL, identifiants Drive et textes entre guillemets', () => {
    expect(navigateur.messagePublic('Échec pour prenom.nom@exemple.test')).toBe('Échec pour [courriel]');
    expect(navigateur.messagePublic('Appel vers https://exemple.test/page?jeton=abc impossible')).toBe('Appel vers [url] impossible');
    expect(navigateur.messagePublic(`Dossier ${'A1'.repeat(17)} introuvable`)).toBe('Dossier [id] introuvable');
    expect(navigateur.messagePublic('Fichier "Relevé de banque mars.pdf" illisible')).toBe('Fichier "…" illisible');
  });

  it('messagePublic : garde un nom de variable du code et les apostrophes françaises', () => {
    expect(navigateur.messagePublic("Cannot read properties of undefined (reading 'items')")).toBe("Cannot read properties of undefined (reading 'items')");
    expect(navigateur.messagePublic("Web app injoignable, c'est le déploiement qu'il faut revoir")).toBe("Web app injoignable, c'est le déploiement qu'il faut revoir");
  });

  it('messagePublic : borné à 120 caractères ; une valeur qui n\'est pas une erreur donne vide', () => {
    expect(navigateur.messagePublic('mot '.repeat(200))).toHaveLength(120);
    expect(navigateur.messagePublic(undefined)).toBe('');
    expect(navigateur.messagePublic({ message: 'objet quelconque' })).toBe('');
  });

  it('trames : pile V8 → trames, la plus ancienne d\'abord, requête retirée du fichier', () => {
    const pile = [
      'Error: boum',
      '    at fonctionB (/var/task/api/b.js:10:5)',
      '    at https://exemple.test/assets/app.js?v=1:20:7',
      'ligne inconnue',
    ].join('\n');
    expect(navigateur.trames(pile)).toEqual([
      { filename: 'https://exemple.test/assets/app.js', lineno: 20, colno: 7 },
      { filename: '/var/task/api/b.js', function: 'fonctionB', lineno: 10, colno: 5 },
    ]);
    expect(navigateur.trames(undefined)).toEqual([]);
  });

  it('construireEvenement : UNIQUEMENT les champs prévus, jamais de requête, utilisateur ni contexte', () => {
    const erreur = new TypeError('Google API 500 : corps avec Relevé-banque-perso.pdf');
    const evenement = navigateur.construireEvenement(erreur, { source: 'essai', environnement: 'test', identifiant: 'a'.repeat(32), maintenantMs: 1_700_000_000_000 });
    expect(Object.keys(evenement).sort()).toEqual(
      ['environment', 'event_id', 'exception', 'level', 'platform', 'tags', 'timestamp']);
    const brut = JSON.stringify(evenement);
    for (const interdit of ['request', 'user', 'breadcrumbs', 'contexts', 'extra', 'server_name', 'ip_address', 'cookies', 'headers']) {
      expect(brut, interdit).not.toContain(`"${interdit}"`);
    }
    expect(brut).not.toContain('Relevé');
    expect((evenement.exception as { values: { type: string; value: string }[] }).values[0]).toMatchObject({
      type: 'TypeError', value: 'Google API 500',
    });
    expect(evenement.timestamp).toBe(1_700_000_000);
  });

  it('construireEvenement : un nom d\'erreur douteux devient « Error »', () => {
    const erreur = new Error('x');
    erreur.name = 'Passeport de Marc <script>';
    const v = (navigateur.construireEvenement(erreur, { source: 's', environnement: 'e' }).exception as { values: { type: string }[] }).values[0];
    expect(v?.type).toBe('Error');
  });

  it('construireEnveloppe : trois lignes JSON (en-tête, type, événement), sans DSN ni clé', () => {
    const evenement = navigateur.construireEvenement(new Error('x'), { source: 's', environnement: 'e', identifiant: 'b'.repeat(32) });
    const lignes = navigateur.construireEnveloppe(evenement, 1_700_000_000_000).split('\n');
    expect(lignes).toHaveLength(3);
    expect(JSON.parse(lignes[0] ?? '')).toEqual({ event_id: 'b'.repeat(32), sent_at: '2023-11-14T22:13:20.000Z' });
    expect(JSON.parse(lignes[1] ?? '')).toEqual({ type: 'event' });
    expect(JSON.parse(lignes[2] ?? '')).toEqual(evenement);
    expect(lignes.join('\n')).not.toContain('cle-publique');
  });
});

describe('navigateur — rapporteur', () => {
  it('sans DSN : rien ne part', async () => {
    const faux = vi.fn();
    const signaler = navigateur.creerRapporteur(undefined, { fetchImpl: faux as unknown as typeof fetch });
    expect(await signaler(new Error('x'))).toBe(false);
    expect(faux).not.toHaveBeenCalled();
  });

  it('une même erreur n\'est envoyée qu\'une fois, et au plus 5 événements par page', async () => {
    const faux = vi.fn(async () => new Response('{}', { status: 200 }));
    const signaler = navigateur.creerRapporteur(DSN, { fetchImpl: faux as unknown as typeof fetch });
    expect(await signaler(new Error('pareil'))).toBe(true);
    expect(await signaler(new Error('pareil'))).toBe(false);
    for (let i = 0; i < 10; i += 1) await signaler(new Error(`différent ${i}`));
    expect(faux).toHaveBeenCalledTimes(navigateur.MAX_EVENEMENTS_PAR_PAGE);
  });

  it('envoie un événement « navigateur » sans donnée personnelle ; un échec réseau ne lève pas', async () => {
    const faux = vi.fn(async () => new Response('{}', { status: 200 }));
    const signaler = navigateur.creerRapporteur(DSN, { fetchImpl: faux as unknown as typeof fetch, environnement: 'production' });
    await signaler(new Error('Google API 403 : Relevé-perso.pdf'));
    const corps = String((faux.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(corps).toContain('"source":"navigateur"');
    expect(corps).not.toContain('Relevé');

    const coupe = navigateur.creerRapporteur(DSN, { fetchImpl: (async () => { throw new Error('hors ligne'); }) as unknown as typeof fetch });
    await expect(coupe(new Error('autre'))).resolves.toBe(false);
  });

  it('brancherSentry : inactif sans DSN, sinon deux écouteurs, une seule fois', () => {
    const cible = { addEventListener: vi.fn() };
    expect(navigateur.brancherSentry(undefined, cible as never)).toBe(false);
    expect(cible.addEventListener).not.toHaveBeenCalled();

    expect(navigateur.brancherSentry(DSN, cible as never)).toBe(true);
    expect(cible.addEventListener.mock.calls.map((c) => c[0])).toEqual(['error', 'unhandledrejection']);
    expect(navigateur.brancherSentry(DSN, cible as never)).toBe(false);
    expect(cible.addEventListener).toHaveBeenCalledTimes(2);
  });

  it('les écouteurs signalent l\'erreur de la page et le rejet non traité', async () => {
    const faux = vi.fn(async () => new Response('{}', { status: 200 }));
    const ecouteurs: Record<string, (e: unknown) => void> = {};
    const cible = { addEventListener: (type: string, f: (e: unknown) => void) => { ecouteurs[type] = f; } };
    navigateur.brancherSentry(DSN, cible as never, { fetchImpl: faux as unknown as typeof fetch });
    ecouteurs.error?.({ error: new Error('de la page') });
    ecouteurs.unhandledrejection?.({ reason: new Error('rejet') });
    await vi.waitFor(() => expect(faux).toHaveBeenCalledTimes(2));
  });
});

describe('branchement', () => {
  it('l\'app branche Sentry avec le DSN de /api/config, jamais avec une variable de build', () => {
    expect(lire('../src/App.tsx')).toContain('brancherSentry(lireConfig().sentryDsn)');
    expect(lire('../src/sentry.ts')).not.toMatch(/import\.meta\.env/);
  });

  it('aucun fichier n\'envoie de donnée personnelle par défaut ni n\'importe un SDK Sentry', () => {
    const texte = lire('../src/sentry.ts');
    expect(texte).not.toMatch(/from\s+['"]@sentry\//);
    expect(texte).not.toMatch(/sendDefaultPii|user\s*:|ip_address|breadcrumbs\s*:/);
  });
});
