import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initialiserTheme } from './theme';
import './fonts.css';
import './styles.css';

// Applique le thème mémorisé (sombre par défaut) avant le premier rendu pour éviter tout flash.
initialiserTheme();

// PWA : enregistrement du service worker minimal (installabilité — passe-plat réseau, zéro cache).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* best-effort */ });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
