// Vercel Function: celý backend (WebSocket /ws, /healthz, /status, /firmware) v jedné funkci.
// Přepisy cest jsou v vercel.json; kód je zkompilovaný do dist/ při buildu (docs/DEPLOYMENT.md).
export { default } from '../dist/vercel.js';
