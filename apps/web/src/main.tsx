import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SharedPageView } from './components/SharedPageView';
import { PublicDocsView, isPublicDocsPath } from './components/PublicDocsView';
import { shareTokenFromPath } from './ui/share-route';
import { BASE_PATH } from './ui/base-path';
// Fonts are bundled and served by your own server: no request leaves for a font CDN.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';

// A share link (/s/<token>) opens one page read-only, without the app around it or a sign-in.
const shareToken = shareTokenFromPath(window.location.pathname);
const publicDocs = !shareToken && isPublicDocsPath(window.location.pathname, BASE_PATH);

createRoot(document.getElementById('root')!).render(
  <StrictMode>{shareToken ? <SharedPageView token={shareToken} /> : publicDocs ? <PublicDocsView /> : <App />}</StrictMode>,
);
