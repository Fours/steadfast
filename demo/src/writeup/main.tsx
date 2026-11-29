// The write-up's own entry: none of the demo, no actor system and no Backstage, so the page loads
// fast for a reader who came for the text.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initAnalytics } from '../site/browser-analytics.ts';
import { WriteUp } from './WriteUp.tsx';
import './writeup.css';

const root = document.getElementById('root');
if (root === null) throw new Error('how-it-works/index.html has no #root');
createRoot(root).render(
  <StrictMode>
    <WriteUp />
  </StrictMode>,
);
initAnalytics();
