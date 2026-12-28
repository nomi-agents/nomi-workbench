import React from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { connectVaultBridge } from './bridge';
import './styles.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  const root = createRoot(rootEl);
  void connectVaultBridge().then((bridge) => {
    root.render(<App bridge={bridge} />);
  });
}
