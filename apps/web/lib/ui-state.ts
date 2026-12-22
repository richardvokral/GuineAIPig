import type { ConnectionState, DeviceState } from '@guineaipig/client';
import type { LocalSoundName } from '@guineaipig/protocol';

/** Stavy morčete podle PRD 3.1. */
export type PigState =
  'off' | 'idle' | 'listening' | 'processing' | 'speaking' | 'radio' | 'offline' | 'error';

export const PIG_STATE_LABELS: Record<PigState, string> = {
  off: 'Vypnuto',
  idle: 'Čeká',
  listening: 'Poslouchá',
  processing: 'Zpracovává',
  speaking: 'Mluví',
  radio: 'Hraje rádio',
  offline: 'Offline',
  error: 'Chyba',
};

export interface UiInputs {
  device: Pick<DeviceState, 'power' | 'network' | 'activity'>;
  connection: ConnectionState;
  /** Lokální zvuk, který právě hraje. */
  sound: LocalSoundName | undefined;
  /** Čas poslední chyby výměny (ms), pokud nějaká byla. */
  lastErrorAt: number | undefined;
  now: number;
}

/** Jak dlouho po chybě morče ukazuje stav „Chyba“. */
export const ERROR_DISPLAY_MS = 2500;

/** Stav morčete pro UI, odvozený ze stavu automatu zařízení (DEVICE.md oddíl 1). */
export function derivePigState(i: UiInputs): PigState {
  const { power, network, activity } = i.device;
  if (power === 'off') return 'off';
  const recentError = i.lastErrorAt !== undefined && i.now - i.lastErrorAt < ERROR_DISPLAY_MS;
  switch (activity) {
    case 'activating':
    case 'listening':
      return 'listening';
    case 'processing':
      return 'processing';
    case 'responding':
      return 'speaking';
    case 'reacting':
      // Signál chyby / offline ukazuje stav, reakce bez sítě (písknutí) je „mluví“.
      if (i.sound === 'error') return 'error';
      if (i.sound === 'offline') return 'offline';
      return 'speaking';
    case 'radio':
      return 'radio';
    case 'idle':
      break;
  }
  if (recentError) return 'error';
  if (network === 'offline') return i.connection === 'failed' ? 'error' : 'offline';
  return 'idle';
}
