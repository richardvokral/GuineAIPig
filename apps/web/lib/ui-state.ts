import type { ConnectionState, ExchangeState } from '@guineaipig/client';

/** Stavy morčete podle PRD 3.1. */
export type PigState =
  'off' | 'idle' | 'listening' | 'processing' | 'speaking' | 'offline' | 'error';

export const PIG_STATE_LABELS: Record<PigState, string> = {
  off: 'Vypnuto',
  idle: 'Čeká',
  listening: 'Poslouchá',
  processing: 'Zpracovává',
  speaking: 'Mluví',
  offline: 'Offline',
  error: 'Chyba',
};

export interface UiInputs {
  connection: ConnectionState;
  exchange: ExchangeState;
  playing: boolean;
  /** Čas poslední chyby výměny (ms), pokud nějaká byla. */
  lastErrorAt: number | undefined;
  now: number;
}

/** Jak dlouho po chybě morče ukazuje stav „Chyba“. */
export const ERROR_DISPLAY_MS = 2500;

export function derivePigState(i: UiInputs): PigState {
  switch (i.connection) {
    case 'disconnected':
      return 'off';
    case 'connecting':
    case 'reconnecting':
      return 'offline';
    case 'failed':
      return 'error';
    case 'connected':
      break;
  }
  if (i.exchange === 'listening') return 'listening';
  if (i.exchange === 'processing') return 'processing';
  if (i.exchange === 'responding' || i.playing) return 'speaking';
  if (i.lastErrorAt !== undefined && i.now - i.lastErrorAt < ERROR_DISPLAY_MS) return 'error';
  return 'idle';
}
