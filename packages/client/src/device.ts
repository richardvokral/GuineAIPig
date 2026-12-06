/**
 * Stavový automat zařízení (virtuálního i fyzického morčete). Specifikace:
 * packages/protocol/DEVICE.md, testovací scénáře: packages/protocol/fixtures/device/.
 *
 * Čistá funkce bez časovačů, zvuku a sítě: dostane stav a událost, vrátí nový stav a akce,
 * které má provést prostředí (simulátor v prohlížeči, později firmware v C++).
 */
import {
  DEFAULT_LOCAL_SOUND,
  isLocalSoundName,
  type AudioEndReason,
  type CancelReason,
  type Limits,
  type LocalSoundName,
  type ResponseEndReason,
} from '@guineaipig/protocol';

export type DeviceActivity =
  'idle' | 'activating' | 'listening' | 'processing' | 'responding' | 'reacting';

export type ActivationTrigger = 'button' | 'wake_word' | 'ptt';
export type WatchdogStage = 'listening' | 'processing' | 'responding';

export interface DeviceState {
  power: 'off' | 'on';
  network: 'offline' | 'online';
  activity: DeviceActivity;
  /** Čím začala běžící výměna. */
  trigger: ActivationTrigger | undefined;
  /** Aktivace byla simulovaná (wake-up slovo v simulátoru). */
  simulated: boolean;
  /** Konec promluvy po tichu (tlačítko, wake-up slovo); push-to-talk končí ručně. */
  autoEnd: boolean;
  /** Hraje nějaký zvuk (signál, odpověď nebo lokální zvuk). */
  playing: boolean;
  /** Backend už výměnu dokončil (`response_end` completed), dohrává se audio. */
  serverDone: boolean;
}

export type DeviceEvent =
  | { type: 'power_on' }
  | { type: 'power_off' }
  | { type: 'network_up' }
  | { type: 'network_down' }
  | { type: 'wake_word'; simulated?: boolean }
  | { type: 'button' }
  | { type: 'ptt_down' }
  | { type: 'ptt_up' }
  | { type: 'stop' }
  | { type: 'file_sent' }
  | { type: 'silence' }
  | { type: 'max_length' }
  | { type: 'capture_failed' }
  | { type: 'playback_done' }
  | { type: 'response_audio' }
  | { type: 'local_sound'; sound: string }
  | { type: 'response_end'; reason: ResponseEndReason }
  | { type: 'watchdog' };

export type DeviceAction =
  | { type: 'connect' }
  | { type: 'disconnect' }
  | { type: 'play_sound'; sound: LocalSoundName }
  | { type: 'play_random_sound'; from: 'offline_reaction' }
  | { type: 'stop_playback' }
  | { type: 'start_capture' }
  | { type: 'stop_capture' }
  | { type: 'send_audio_start'; trigger: ActivationTrigger; simulated: boolean }
  | { type: 'send_audio_end'; reason: AudioEndReason }
  | { type: 'send_cancel'; reason: CancelReason }
  | { type: 'arm_watchdog'; stage: WatchdogStage }
  | { type: 'clear_watchdog' };

export interface DeviceStep {
  state: DeviceState;
  actions: DeviceAction[];
}

export const INITIAL_DEVICE_STATE: Readonly<DeviceState> = Object.freeze({
  power: 'off',
  network: 'offline',
  activity: 'idle',
  trigger: undefined,
  simulated: false,
  autoEnd: false,
  playing: false,
  serverDone: false,
});

/** Doba hlídacího časovače pro fázi (DEVICE.md oddíl 4). Limity jsou z `welcome.limits`. */
export function watchdogMs(
  stage: WatchdogStage,
  limits: Pick<Limits, 'maxUtteranceMs' | 'processingTimeoutMs' | 'maxResponseMs'>,
): number {
  switch (stage) {
    case 'listening':
      return limits.maxUtteranceMs + 1_000;
    case 'processing':
      return limits.processingTimeoutMs + 5_000;
    case 'responding':
      return limits.maxResponseMs + limits.processingTimeoutMs;
  }
}

const EXCHANGE_RESET = {
  trigger: undefined,
  simulated: false,
  autoEnd: false,
  serverDone: false,
} as const;

/** Akce, které ukončí vše rozběhnuté v aktuální aktivitě (bez zprávy backendu). */
function teardown(s: DeviceState): DeviceAction[] {
  const actions: DeviceAction[] = [];
  if (s.activity === 'listening') actions.push({ type: 'stop_capture' });
  if (s.activity === 'listening' || s.activity === 'processing' || s.activity === 'responding') {
    actions.push({ type: 'clear_watchdog' });
  }
  if (s.playing) actions.push({ type: 'stop_playback' });
  return actions;
}

/** Přehraje lokální zvuk mimo výměnu (reakce, signalizace). */
function react(s: DeviceState, actions: DeviceAction[], sound: DeviceAction): DeviceStep {
  return {
    state: { ...s, ...EXCHANGE_RESET, activity: 'reacting', playing: true },
    actions: [...actions, sound],
  };
}

function idle(s: DeviceState, actions: DeviceAction[]): DeviceStep {
  return { state: { ...s, ...EXCHANGE_RESET, activity: 'idle', playing: false }, actions };
}

function activate(
  s: DeviceState,
  trigger: ActivationTrigger,
  autoEnd: boolean,
  simulated: boolean,
): DeviceStep {
  if (s.network === 'offline') {
    // Bez sítě: na wake-up slovo náhodný morčecí zvuk, na tlačítko signál „offline“.
    return trigger === 'wake_word'
      ? react(s, [], { type: 'play_random_sound', from: 'offline_reaction' })
      : react(s, [], { type: 'play_sound', sound: 'offline' });
  }
  return {
    state: {
      ...s,
      activity: 'activating',
      trigger,
      simulated,
      autoEnd,
      playing: true,
      serverDone: false,
    },
    actions: [{ type: 'play_sound', sound: 'listening' }],
  };
}

function endUtterance(s: DeviceState, reason: AudioEndReason): DeviceStep {
  return {
    state: { ...s, activity: 'processing' },
    actions: [
      { type: 'stop_capture' },
      { type: 'send_audio_end', reason },
      { type: 'arm_watchdog', stage: 'processing' },
    ],
  };
}

function cancelExchange(s: DeviceState, reason: CancelReason): DeviceStep {
  return idle(s, [{ type: 'send_cancel', reason }, ...teardown(s)]);
}

/** Chyba výměny: vše zastavit a ozvat se zvukem `error`. */
function failExchange(s: DeviceState, cancel?: CancelReason): DeviceStep {
  const actions: DeviceAction[] = cancel ? [{ type: 'send_cancel', reason: cancel }] : [];
  return react(s, [...actions, ...teardown(s)], { type: 'play_sound', sound: 'error' });
}

export function deviceStep(s: DeviceState, event: DeviceEvent): DeviceStep {
  const none: DeviceStep = { state: s, actions: [] };

  if (s.power === 'off') {
    return event.type === 'power_on'
      ? { state: { ...INITIAL_DEVICE_STATE, power: 'on' }, actions: [{ type: 'connect' }] }
      : none;
  }

  switch (event.type) {
    case 'power_on':
      return none;

    case 'power_off':
      return {
        state: { ...INITIAL_DEVICE_STATE },
        actions: [...teardown(s), { type: 'disconnect' }],
      };

    case 'network_up':
      return { state: { ...s, network: 'online' }, actions: [] };

    case 'network_down': {
      if (s.network === 'offline') return none;
      const offline = { ...s, network: 'offline' as const };
      return react(offline, teardown(s), { type: 'play_sound', sound: 'offline' });
    }

    case 'wake_word':
      // Během poslechu a přehrávání se wake-up slovo ignoruje (bez AEC by morče spouštělo
      // samo sebe; přerušení řečí až ve fázi 5).
      return s.activity === 'idle'
        ? activate(s, 'wake_word', true, event.simulated ?? false)
        : none;

    case 'button':
      switch (s.activity) {
        case 'idle':
          return activate(s, 'button', true, false);
        case 'activating':
        case 'reacting':
          return idle(s, teardown(s));
        case 'listening':
          return endUtterance(s, 'released');
        case 'processing':
        case 'responding':
          return cancelExchange(s, 'button');
      }
      return none;

    case 'ptt_down':
      return s.activity === 'idle' ? activate(s, 'ptt', false, false) : none;

    case 'ptt_up':
      if (s.trigger !== 'ptt') return none;
      if (s.activity === 'activating') return idle(s, teardown(s));
      if (s.activity === 'listening') return endUtterance(s, 'released');
      return none;

    case 'stop':
      switch (s.activity) {
        case 'idle':
          return none;
        case 'activating':
        case 'reacting':
          return idle(s, teardown(s));
        case 'listening':
        case 'processing':
        case 'responding':
          return cancelExchange(s, 'user');
      }
      return none;

    case 'file_sent':
      // Jen simulátor: promluvu ze souboru už prostředí odeslalo celou.
      if (s.activity !== 'idle' || s.network === 'offline') return none;
      return {
        state: { ...s, ...EXCHANGE_RESET, activity: 'processing' },
        actions: [{ type: 'arm_watchdog', stage: 'processing' }],
      };

    case 'silence':
      return s.activity === 'listening' && s.autoEnd ? endUtterance(s, 'silence') : none;

    case 'max_length':
      return s.activity === 'listening' ? endUtterance(s, 'max_length') : none;

    case 'capture_failed':
      if (s.activity !== 'listening') return none;
      return failExchange(s, 'client_error');

    case 'playback_done': {
      const quiet = { ...s, playing: false };
      switch (s.activity) {
        case 'activating':
          return {
            state: { ...quiet, activity: 'listening' },
            actions: [
              { type: 'start_capture' },
              { type: 'send_audio_start', trigger: s.trigger ?? 'button', simulated: s.simulated },
              { type: 'arm_watchdog', stage: 'listening' },
            ],
          };
        case 'reacting':
          return idle(s, []);
        case 'responding':
          return s.serverDone
            ? idle(s, [{ type: 'clear_watchdog' }])
            : { state: quiet, actions: [] };
        default:
          return { state: quiet, actions: [] };
      }
    }

    case 'response_audio':
      if (s.activity === 'processing') {
        return {
          state: { ...s, activity: 'responding', playing: true },
          actions: [{ type: 'arm_watchdog', stage: 'responding' }],
        };
      }
      return s.activity === 'responding' ? { state: { ...s, playing: true }, actions: [] } : none;

    case 'local_sound': {
      if (s.activity !== 'processing' && s.activity !== 'responding') return none;
      const sound = isLocalSoundName(event.sound) ? event.sound : DEFAULT_LOCAL_SOUND;
      return {
        state: { ...s, activity: 'responding', playing: true },
        actions: [
          { type: 'play_sound', sound },
          { type: 'arm_watchdog', stage: 'responding' },
        ],
      };
    }

    case 'response_end':
      switch (s.activity) {
        case 'listening':
        case 'processing':
        case 'responding':
          if (event.reason === 'error') return failExchange(s);
          if (event.reason === 'cancelled') return idle(s, teardown(s));
          // completed: dohrát, co už hraje; jinak hned zpět do čekání.
          if (s.activity === 'responding' && s.playing) {
            return { state: { ...s, serverDone: true }, actions: [] };
          }
          return idle(s, teardown(s));
        default:
          return none; // opožděná zpráva ke zrušené výměně
      }

    case 'watchdog':
      switch (s.activity) {
        case 'listening':
          return endUtterance(s, 'max_length');
        case 'processing':
        case 'responding':
          return failExchange(s, 'client_error');
        default:
          return none;
      }
  }
}
