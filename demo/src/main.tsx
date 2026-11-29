// The demo page's entry: the page's styles, the run view's, and the app.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../inspector/src/run-view.css';
import './styles.css';
import { App } from './App.tsx';
import { initAnalytics } from './site/browser-analytics.ts';

const root = document.getElementById('root');
if (root === null) throw new Error('The page has no #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
initAnalytics();
