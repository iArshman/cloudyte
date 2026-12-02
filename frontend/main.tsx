import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Ensure same-origin API and share requests always include HttpOnly session/unlock cookies
const nativeFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : (input instanceof URL ? input.pathname : input.url);
  if ((url.startsWith('/api/') || url.startsWith('/s/')) && init?.credentials === undefined) {
    return nativeFetch(input, { ...init, credentials: 'include' });
  }
  return nativeFetch(input, init);
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
