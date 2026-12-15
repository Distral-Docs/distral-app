import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// Fonts are bundled and served by your own server: no request leaves for a font CDN.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
