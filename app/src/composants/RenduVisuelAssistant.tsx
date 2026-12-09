/**
 * RenduVisuelAssistant.tsx — rendu graphique natif (SVG, dashboard, tableau, mini-app sandboxée)
 * 100 % piloté par les variables CSS du thème (zéro couleur `#hex` ou `rgb()`).
 */

import { useState } from 'react';
import {
  construireSrcDocMiniApp,
  type SerieGraphique,
  type TonVisuel,
  type VarianteGraphique,
  type VisuelAssistant,
  type VisuelDashboard,
  type VisuelGraphique,
  type VisuelTableau,
} from '../assistant';
import { t, type Langue } from '../i18n';

const COULEURS_TON: Record<TonVisuel, string> = {
  accent: 'var(--accent)',
  ok: 'var(--ok)',
  attn: 'var(--attention)',
  crit: 'var(--erreur)',
  neutre: 'var(--texte-doux)',
};

const PALETTE_SERIES: readonly string[] = [
  'var(--accent)',
  'var(--ok)',
  'var(--attention)',
  'var(--erreur)',
  'var(--texte-doux)',
];

function couleurSerie(s: SerieGraphique, idx: number): string {
  return s.ton ? COULEURS_TON[s.ton] : PALETTE_SERIES[idx % PALETTE_SERIES.length]!;
}

function tronquer(texte: string, max = 14): string {
  return texte.length > max ? `${texte.slice(0, max - 1)}…` : texte;
}

function formaterVal(v: number, unite?: string): string {
  const n = Number.isInteger(v) ? String(v) : v.toFixed(2);
  return unite ? `${n} ${unite}` : n;
}

function GraphiqueSvg({
  titre,
  variante,
  unite,
  series,
}: {
  titre: string;
  variante: VarianteGraphique;
  unite?: string;
  series: SerieGraphique[];
}) {
  const propres = series.map((s) => ({ ...s, valeur: Math.max(0, Number(s.valeur) || 0) }));
  const maxVal = Math.max(1, ...propres.map((s) => s.valeur));
  const total = propres.reduce((acc, s) => acc + s.valeur, 0);

  if (variante === 'anneau') {
    const r = 42;
    const c = 2 * Math.PI * r;
    let cumul = 0;
    return (
      <div className="assistant-anneau-wrap">
        <svg className="assistant-svg-anneau" viewBox="0 0 120 120" role="img" aria-label={titre}>
          <circle cx="60" cy="60" r={r} fill="none" stroke="var(--bordure)" strokeWidth="16" />
          {total > 0 && propres.map((s, idx) => {
            const frac = s.valeur / total;
            const seg = frac * c;
            const offset = -cumul * c;
            cumul += frac;
            return (
              <circle
                key={`${s.label}-${idx}`}
                cx="60"
                cy="60"
                r={r}
                fill="none"
                stroke={couleurSerie(s, idx)}
                strokeWidth="16"
                strokeDasharray={`${seg} ${c}`}
                strokeDashoffset={offset}
                transform="rotate(-90 60 60)"
              />
            );
          })}
          <text x="60" y="64" textAnchor="middle" className="assistant-svg-centre">
            {formaterVal(total)}
          </text>
        </svg>
        <ul className="assistant-legende">
          {propres.map((s, idx) => {
            const pct = total > 0 ? Math.round((s.valeur / total) * 100) : 0;
            return (
              <li key={`${s.label}-${idx}`} className="assistant-legende-item">
                <span className="assistant-puce-couleur" style={{ backgroundColor: couleurSerie(s, idx) }} />
                <span className="assistant-legende-lib">{s.label}</span>
                <span className="assistant-legende-val">{formaterVal(s.valeur, unite)} ({pct} %)</span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  if (variante === 'barre-h') {
    const hauteurLigne = 32;
    const hauteur = Math.max(60, propres.length * hauteurLigne + 12);
    return (
      <svg className="assistant-svg" viewBox={`0 0 420 ${hauteur}`} role="img" aria-label={titre}>
        {propres.map((s, idx) => {
          const y = 8 + idx * hauteurLigne;
          const largeur = Math.max(2, Math.round((s.valeur / maxVal) * 200));
          return (
            <g key={`${s.label}-${idx}`}>
              <text x="4" y={y + 16} className="assistant-svg-texte">{tronquer(s.label, 18)}</text>
              <rect x="145" y={y + 4} width={largeur} height="16" rx="4" fill={couleurSerie(s, idx)} />
              <text x={152 + largeur} y={y + 16} className="assistant-svg-val">{formaterVal(s.valeur, unite)}</text>
            </g>
          );
        })}
      </svg>
    );
  }

  if (variante === 'ligne') {
    const largeur = 420;
    const hauteur = 180;
    const pasX = propres.length > 1 ? 340 / (propres.length - 1) : 0;
    const pts = propres.map((s, idx) => {
      const x = propres.length > 1 ? Math.round(40 + idx * pasX) : 210;
      const y = Math.round(135 - (s.valeur / maxVal) * 105);
      return { x, y, s };
    });
    const polyPts = pts.map((p) => `${p.x},${p.y}`).join(' ');
    const airePts = pts.length > 0 ? `${pts[0]!.x},135 ${polyPts} ${pts[pts.length - 1]!.x},135` : '';
    return (
      <svg className="assistant-svg" viewBox={`0 0 ${largeur} ${hauteur}`} role="img" aria-label={titre}>
        <line x1="32" y1="135" x2="395" y2="135" stroke="var(--bordure)" strokeWidth="1" />
        {airePts && <polygon points={airePts} fill="var(--accent)" fillOpacity="0.16" />}
        {pts.length > 1 && <polyline fill="none" stroke="var(--accent)" strokeWidth="2.5" points={polyPts} />}
        {pts.map((p, idx) => (
          <g key={`${p.s.label}-${idx}`}>
            <circle cx={p.x} cy={p.y} r="4" fill={couleurSerie(p.s, idx)} />
            <text x={p.x} y={Math.max(14, p.y - 8)} textAnchor="middle" className="assistant-svg-val">{formaterVal(p.s.valeur, unite)}</text>
            <text x={p.x} y="156" textAnchor="middle" className="assistant-svg-texte">{tronquer(p.s.label, 10)}</text>
          </g>
        ))}
      </svg>
    );
  }

  // Variante par défaut : barres verticales
  const largeur = 420;
  const hauteur = 190;
  const colW = Math.floor(360 / Math.max(1, propres.length));
  const barreW = Math.min(38, Math.max(14, colW - 12));
  return (
    <svg className="assistant-svg" viewBox={`0 0 ${largeur} ${hauteur}`} role="img" aria-label={titre}>
      <line x1="24" y1="140" x2="396" y2="140" stroke="var(--bordure)" strokeWidth="1" />
      {propres.map((s, idx) => {
        const h = Math.max(2, Math.round((s.valeur / maxVal) * 105));
        const x = 30 + idx * colW + Math.floor((colW - barreW) / 2);
        const y = 140 - h;
        const cx = x + barreW / 2;
        return (
          <g key={`${s.label}-${idx}`}>
            <rect x={x} y={y} width={barreW} height={h} rx="4" fill={couleurSerie(s, idx)} />
            <text x={cx} y={Math.max(14, y - 6)} textAnchor="middle" className="assistant-svg-val">
              {formaterVal(s.valeur)}
            </text>
            <text x={cx} y="160" textAnchor="middle" className="assistant-svg-texte">
              {tronquer(s.label, 9)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function TableauResponsive({ colonnes, lignes }: { colonnes: string[]; lignes: string[][] }) {
  return (
    <div className="assistant-table-wrap">
      <table className="assistant-table">
        <thead>
          <tr>{colonnes.map((c, idx) => <th key={`${c}-${idx}`}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {lignes.map((ligne, rIdx) => (
            <tr key={`row-${rIdx}`}>
              {colonnes.map((_, cIdx) => <td key={`cell-${rIdx}-${cIdx}`}>{ligne[cIdx] ?? '—'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RenduTableau({ visuel }: { visuel: VisuelTableau }) {
  return (
    <section className="assistant-visuel carte" aria-label={visuel.titre}>
      <div className="assistant-visuel-tete">
        <h3>{visuel.titre}</h3>
        {visuel.sousTitre && <p className="explication">{visuel.sousTitre}</p>}
      </div>
      <TableauResponsive colonnes={visuel.colonnes} lignes={visuel.lignes} />
    </section>
  );
}

function RenduDashboard({ visuel }: { visuel: VisuelDashboard }) {
  return (
    <section className="assistant-visuel carte" aria-label={visuel.titre}>
      <div className="assistant-visuel-tete">
        <h3>{visuel.titre}</h3>
        {visuel.sousTitre && <p className="explication">{visuel.sousTitre}</p>}
      </div>
      <div className="assistant-kpis">
        {visuel.kpis.map((k, idx) => (
          <div key={`${k.label}-${idx}`} className={`assistant-kpi ${k.ton ? `ton-${k.ton}` : ''}`}>
            <small>{k.label}</small>
            <b>{k.valeur}</b>
            {k.detail && <span>{k.detail}</span>}
          </div>
        ))}
      </div>
      {visuel.graphique && (
        <div className="assistant-bloc">
          <h4 className="assistant-sous-titre">{visuel.graphique.titre}</h4>
          <GraphiqueSvg
            titre={visuel.graphique.titre}
            variante={visuel.graphique.variante}
            unite={visuel.graphique.unite}
            series={visuel.graphique.series}
          />
        </div>
      )}
      {visuel.tableau && (
        <div className="assistant-bloc">
          <TableauResponsive colonnes={visuel.tableau.colonnes} lignes={visuel.tableau.lignes} />
        </div>
      )}
    </section>
  );
}

function RenduGraphique({ visuel }: { visuel: VisuelGraphique }) {
  return (
    <section className="assistant-visuel carte" aria-label={visuel.titre}>
      <div className="assistant-visuel-tete">
        <h3>{visuel.titre}</h3>
        {visuel.sousTitre && <p className="explication">{visuel.sousTitre}</p>}
      </div>
      <GraphiqueSvg titre={visuel.titre} variante={visuel.variante} unite={visuel.unite} series={visuel.series} />
    </section>
  );
}

export function RenduVisuelAssistant({ visuel, langue }: { visuel: VisuelAssistant; langue: Langue }) {
  const [agrandi, setAgrandir] = useState(false);

  if (visuel.type === 'graphique') return <RenduGraphique visuel={visuel} />;
  if (visuel.type === 'tableau') return <RenduTableau visuel={visuel} />;
  if (visuel.type === 'dashboard') return <RenduDashboard visuel={visuel} />;

  return (
    <section className="assistant-visuel carte" aria-label={visuel.titre}>
      <div className="assistant-miniapp-tete">
        <div>
          <h3>{visuel.titre}</h3>
          {visuel.description && <p className="explication">{visuel.description}</p>}
        </div>
        <button
          type="button"
          className="bouton-ligne assistant-miniapp-btn"
          aria-expanded={agrandi}
          onClick={() => setAgrandir((v) => !v)}
        >
          {t(agrandi ? 'assistantMiniAppReduire' : 'assistantMiniAppAgrandir', langue)}
        </button>
      </div>
      <iframe
        className={'assistant-miniapp-frame' + (agrandi ? ' agrandi' : '')}
        title={visuel.titre}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={construireSrcDocMiniApp(visuel.html, visuel.titre, langue)}
      />
    </section>
  );
}
