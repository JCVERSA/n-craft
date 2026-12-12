import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';

// This entry point deliberately has no API client, authentication, or backend
// imports. The prototype lives in memory and never acts on the real server.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="demo-isolation-banner" role="status">
      <strong>DÉMO ISOLÉE</strong>
      <span>Données et actions simulées · aucun serveur réel modifié</span>
      <a href="/">Retour au panneau réel</a>
    </div>
    <App />
  </StrictMode>,
);
