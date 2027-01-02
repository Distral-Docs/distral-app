import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SharedPageView } from './components/SharedPageView';
import { PublicDocsView } from './components/PublicDocsView';
import { isPublicDocsPath } from './ui/public-docs-route';
import { shareTokenFromPath } from './ui/share-route';
// Fonts are bundled and served by your own server: no request leaves for a font CDN.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';

// A share link (/s/<token>) opens one page read-only, without the app around it or a sign-in.
const shareToken = shareTokenFromPath(window.location.pathname);
const publicDocs = !shareToken && isPublicDocsPath(window.location.pathname);

createRoot(document.getElementById('root')!).render(
  <StrictMode>{shareToken ? <SharedPageView token={shareToken} /> : publicDocs ? <PublicDocsView /> : <App />}</StrictMode>,
);
