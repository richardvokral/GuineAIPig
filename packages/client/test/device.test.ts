/**
 * Stavový automat zařízení proti sdíleným scénářům z packages/protocol/fixtures/device
 * (stejné scénáře má projít firmware v hostových testech).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_LIMITS } from '@guineaipig/protocol';
import { describe, expect, it } from 'vitest';
import { RENEW_DETAIL } from '../src/client.js';
import {
  deviceStep,
  networkEvent,
  watchdogMs,
  INITIAL_DEVICE_STATE,
  DEFAULT_DEVICE_OPTIONS,
  type DeviceAction,
  type DeviceEvent,
  type DeviceOptions,
  type DeviceState,
} from '../src/device.js';

interface Scenario {
  description: string;
  initial: Partial<DeviceState>;
  options?: Partial<DeviceOptions>;
  steps: Array<{ event: DeviceEvent; actions: DeviceAction[]; state: Record<string, unknown> }>;
}

const dir = new URL('../../protocol/fixtures/device/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const scenarios = files.map(
  (file) => [file, JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as Scenario] as const,
);

/** V JSON je „žádná hodnota“ null; ve stavu undefined. */
function expected(state: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(state).map(([k, v]) => [k, v ?? undefined]));
}

describe('device state machine scenarios', () => {
  it.each(scenarios)('%s', (_file, scenario) => {
    let state: DeviceState = { ...INITIAL_DEVICE_STATE, ...expected(scenario.initial) };
    const options: DeviceOptions = { ...DEFAULT_DEVICE_OPTIONS, ...scenario.options };
    scenario.steps.forEach((step, i) => {
      const result = deviceStep(state, step.event, options);
      const where = `step ${i + 1}: ${JSON.stringify(step.event)}`;
      expect(result.actions, where).toEqual(step.actions);
      expect(result.state, where).toMatchObject(expected(step.state));
      state = result.state;
    });
  });

  it('covers every event and action type', () => {
    const events = new Set<string>();
    const actions = new Set<string>();
    for (const [, scenario] of scenarios) {
      for (const step of scenario.steps) {
        events.add(step.event.type);
        for (const action of step.actions) actions.add(action.type);
      }
    }
    const allEvents: Array<DeviceEvent['type']> = [
      'power_on',
      'power_off',
      'network_up',
      'network_standby',
      'network_down',
      'wake_word',
      'button',
      'ptt_down',
      'ptt_up',
      'stop',
      'file_sent',
      'silence',
      'no_speech',
      'max_length',
      'capture_failed',
      'playback_done',
      'response_audio',
      'local_sound',
      'response_end',
      'watchdog',
    ];
    const allActions: Array<DeviceAction['type']> = [
      'connect',
      'disconnect',
      'play_sound',
      'play_random_sound',
      'stop_playback',
      'start_capture',
      'stop_capture',
      'send_audio_start',
      'send_audio_end',
      'send_cancel',
      'arm_watchdog',
      'clear_watchdog',
    ];
    expect([...allEvents].filter((e) => !events.has(e))).toEqual([]);
    expect([...allActions].filter((a) => !actions.has(a))).toEqual([]);
  });

  it('stop always returns the device to idle', () => {
    const activities: Array<DeviceState['activity']> = [
      'idle',
      'activating',
      'listening',
      'processing',
      'responding',
      'reacting',
    ];
    for (const activity of activities) {
      for (const network of ['online', 'standby', 'offline'] as const) {
        const state: DeviceState = {
          ...INITIAL_DEVICE_STATE,
          power: 'on',
          network,
          activity,
          trigger: 'ptt',
          playing: activity !== 'idle' && activity !== 'listening' && activity !== 'processing',
        };
        const stopped = deviceStep(state, { type: 'stop' }).state;
        expect(stopped.activity, `${activity}/${network}`).toBe('idle');
      }
    }
  });
});

describe('networkEvent', () => {
  it('maps client connection states as in DEVICE.md section 2', () => {
    expect(networkEvent('connecting', 'connected')).toBe('network_up');
    expect(networkEvent('connected', 'standby', 'idle')).toBe('network_standby');
    expect(networkEvent('disconnected', 'connecting')).toBe('network_standby');
    expect(networkEvent('standby', 'connecting')).toBe('network_standby');
    expect(networkEvent('connected', 'connecting', RENEW_DETAIL)).toBe('network_standby');
    expect(networkEvent('reconnecting', 'connecting')).toBe('network_down');
    expect(networkEvent('connected', 'reconnecting')).toBe('network_down');
    expect(networkEvent('connecting', 'failed')).toBe('network_down');
    expect(networkEvent('connected', 'disconnected')).toBe('network_down');
  });
});

describe('watchdogMs', () => {
  it('follows DEVICE.md section 4', () => {
    expect(watchdogMs('connecting', DEFAULT_LIMITS)).toBe(DEFAULT_LIMITS.helloTimeoutMs + 5_000);
    expect(watchdogMs('listening', DEFAULT_LIMITS)).toBe(DEFAULT_LIMITS.maxUtteranceMs + 1_000);
    expect(watchdogMs('processing', DEFAULT_LIMITS)).toBe(
      DEFAULT_LIMITS.processingTimeoutMs + 5_000,
    );
    expect(watchdogMs('responding', DEFAULT_LIMITS)).toBe(
      DEFAULT_LIMITS.maxResponseMs + DEFAULT_LIMITS.processingTimeoutMs,
    );
  });
});
