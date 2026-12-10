/**
 * Client entry point
 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/patrick-hand/400.css';
import '@fontsource/vt323/400.css';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
