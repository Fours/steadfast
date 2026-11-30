// The evals page's entry: the demo's styles, the run view's, the page's own, and the app. The
// package and Rehearsal load only in its worker.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../inspector/src/run-view.css';
import '../styles.css';
import './evals.css';
import { initAnalytics } from '../site/browser-analytics.ts';
import { App } from './App.tsx';

const root = document.getElementById('root');
if (root === null) throw new Error('evals/index.html has no #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
initAnalytics();
