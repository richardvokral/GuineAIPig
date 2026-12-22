'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LOCAL_SOUNDS } from '@guineaipig/protocol';
import { GuineaPig } from '@/components/GuineaPig';
import {
  INITIAL_SNAPSHOT,
  SimulatorController,
  type ExchangeRecord,
} from '@/lib/simulator-controller';
import { SETTINGS_BOUNDS } from '@/lib/settings';
import { derivePigState, PIG_STATE_LABELS } from '@/lib/ui-state';

const TRIGGER_LABELS: Record<ExchangeRecord['trigger'], string> = {
  ptt: 'push-to-talk',
  button: 'tlačítko zařízení',
  wake_word: 'wake-up slovo',
  file: 'soubor',
  follow_up: 'další otázka',
};

const RESULT_LABELS: Record<NonNullable<ExchangeRecord['result']>, string> = {
  completed: 'dokončeno',
  cancelled: 'zrušeno',
  error: 'chyba',
  connection_lost: 'spojení ztraceno',
};

function useController(): SimulatorController {
  const [controller] = useState(() => new SimulatorController());
  // Při odchodu ze stránky odpojit a uvolnit mikrofon; řadič jde znovu zapnout.
  useEffect(() => {
    controller.restoreSettings();
    return () => controller.shutdown();
  }, [controller]);
  return controller;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function ms(value: number | undefined): string {
  return value === undefined ? '–' : `${value} ms`;
}

export function Simulator() {
  const controller = useController();
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    () => INITIAL_SNAPSHOT,
  );
  const now = useNow(250);
  const fileInput = useRef<HTMLInputElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);

  const { device } = snapshot;
  const pigState = derivePigState({
    device,
    connection: snapshot.connection,
    sound: snapshot.sound,
    lastErrorAt: snapshot.lastErrorAt,
    now,
  });
  const on = device.power === 'on';
  const online = on && device.network === 'online';
  const idle = device.activity === 'idle';
  const talking =
    device.trigger === 'ptt' &&
    (device.activity === 'activating' || device.activity === 'listening');

  // Mezerník = push-to-talk (drž a mluv).
  useEffect(() => {
    const isTyping = (e: KeyboardEvent) =>
      e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || isTyping(e)) return;
      e.preventDefault();
      controller.pttDown();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isTyping(e)) return;
      e.preventDefault();
      controller.pttUp();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [controller]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [snapshot.log.length]);

  const retryIn =
    snapshot.retryAt !== undefined
      ? Math.max(0, Math.ceil((snapshot.retryAt - now) / 1000))
      : undefined;

  return (
    <div className="simulator">
      {snapshot.mode === 'mock' && (
        <div className="banner banner-mock" role="status">
          MOCK režim: přepis i odpovědi jsou simulované, žádné AI se nevolá. Zvuk odpovědi je
          syntetické pískání.
        </div>
      )}

      <section className="card stage">
        <GuineaPig state={pigState} level={snapshot.micActive ? snapshot.micLevel : 0} />
        <div className={`state-label state-${pigState}`} data-testid="pig-state">
          {PIG_STATE_LABELS[pigState]}
          {snapshot.radio !== undefined && ` ${snapshot.radio}`}
        </div>
        {snapshot.micActive && (
          <div className="mic-indicator" role="status">
            ● Mikrofon je aktivní a odesílá zvuk
          </div>
        )}

        <div className="controls">
          <button
            className={`btn btn-talk ${talking ? 'active' : ''}`}
            disabled={!on || (!idle && !talking)}
            onClick={() => controller.togglePushToTalk()}
            data-testid="ptt"
          >
            {talking ? '■ Domluvil jsem' : '🎤 Mluvit'}
          </button>
          <button
            className="btn btn-stop"
            disabled={!on || idle}
            onClick={() => controller.stop()}
            data-testid="stop"
          >
            Stop
          </button>
        </div>
        <p className="hint">
          Klikni pro začátek a konec promluvy, nebo drž mezerník. Bez sítě morče jen pískne.
        </p>
      </section>

      <section className="card">
        <h2>Zařízení a spojení</h2>
        <div className="row">
          {on ? (
            <button className="btn" onClick={() => controller.powerOff()} data-testid="disconnect">
              Vypnout
            </button>
          ) : (
            <button className="btn" onClick={() => void controller.powerOn()} data-testid="connect">
              Zapnout
            </button>
          )}
          <span className={`pill pill-${snapshot.connection}`} data-testid="connection">
            {snapshot.connection}
          </span>
          {snapshot.mode && (
            <span className={`pill pill-mode-${snapshot.mode}`}>{snapshot.mode.toUpperCase()}</span>
          )}
          {retryIn !== undefined && snapshot.connection === 'reconnecting' && (
            <span className="muted">další pokus za {retryIn} s</span>
          )}
          {snapshot.connection === 'standby' && (
            <span className="muted">úsporný režim, připojí se při aktivaci</span>
          )}
        </div>
        <dl className="facts">
          <dt>Automat</dt>
          <dd data-testid="device-state">
            {device.power === 'off' ? 'vypnuto' : `${device.activity}, ${device.network}`}
          </dd>
          <dt>Síť</dt>
          <dd>
            {snapshot.networkEnabled ? 'zapnutá' : 'vypnutá'} <span className="tag">SIMULACE</span>
          </dd>
          <dt>Lokální zvuky</dt>
          <dd>
            {snapshot.soundsLoaded}/{LOCAL_SOUNDS.length} načteno
          </dd>
          <dt>Backend</dt>
          <dd>{snapshot.wsUrl ?? '–'}</dd>
          <dt>Autentizace</dt>
          <dd>
            {snapshot.authRequired === undefined
              ? '–'
              : snapshot.authRequired
                ? 'token'
                : 'vypnutá (mock)'}
          </dd>
          <dt>Relace</dt>
          <dd>{snapshot.sessionId ?? '–'}</dd>
          <dt>Verze backendu</dt>
          <dd>{snapshot.serverVersion ?? '–'}</dd>
          <dt>RTT (ping)</dt>
          <dd>{ms(snapshot.rttMs)}</dd>
          {snapshot.connectionDetail && (
            <>
              <dt>Detail</dt>
              <dd>{snapshot.connectionDetail}</dd>
            </>
          )}
          {snapshot.setupError && (
            <>
              <dt>Chyba</dt>
              <dd className="error-text">{snapshot.setupError}</dd>
            </>
          )}
        </dl>
      </section>

      <section className="card">
        <h2>Simulace</h2>
        <p className="muted">
          Tyto akce napodobují zařízení. Nejsou důkazem funkčnosti na Atomu. Vypnutá síť znamená
          morče bez Wi-Fi: lokální zvuky hrají dál, backend je nedostupný.
        </p>
        <div className="grid-buttons">
          <button
            className="btn"
            disabled={!on}
            onClick={() => controller.simulateWakeWord()}
            data-testid="wake-word"
          >
            Wake-up slovo <span className="tag">SIMULACE</span>
          </button>
          <button
            className="btn"
            disabled={!on}
            onClick={() => controller.deviceButton()}
            data-testid="device-button"
          >
            Tlačítko zařízení <span className="tag">SIMULACE</span>
          </button>
          <button
            className={`btn ${snapshot.networkEnabled ? '' : 'btn-off'}`}
            onClick={() => controller.setNetworkEnabled(!snapshot.networkEnabled)}
            aria-pressed={!snapshot.networkEnabled}
            data-testid="network-toggle"
          >
            {snapshot.networkEnabled ? 'Vypnout síť' : 'Zapnout síť'}{' '}
            <span className="tag">SIMULACE</span>
          </button>
          <button
            className="btn"
            disabled={!online}
            onClick={() => controller.simulateConnectionLoss()}
            data-testid="simulate-loss"
          >
            Výpadek spojení <span className="tag">SIMULACE</span>
          </button>
          <button
            className="btn"
            disabled={!online || !idle}
            onClick={() => controller.sendTestTone()}
            data-testid="test-tone"
          >
            Poslat testovací tón
          </button>
          <button
            className="btn"
            disabled={!online || !idle}
            onClick={() => fileInput.current?.click()}
          >
            Poslat zvukový soubor (WAV)
          </button>
          {snapshot.mode === 'mock' && (
            <button
              className="btn"
              disabled={!online || !idle}
              onClick={() => controller.sendMockSqueakCommand()}
              data-testid="squeak-command"
            >
              Příkaz „Pískej!“ <span className="tag tag-mock">MOCK</span>
            </button>
          )}
          {snapshot.mode === 'mock' && (
            <button
              className="btn"
              disabled={!online || !idle}
              onClick={() => controller.sendMockRadioCommand()}
              data-testid="radio-command"
            >
              Příkaz „Pusť rádio Beat!“ <span className="tag tag-mock">MOCK</span>
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="audio/*,.wav"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void controller.sendFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </section>

      <section className="card">
        <div className="row">
          <h2>Nastavení simulátoru</h2>
          <button className="btn btn-small" onClick={() => controller.resetSettings()}>
            Výchozí
          </button>
        </div>
        <p className="muted">Uloženo v tomto prohlížeči.</p>
        <dl className="facts">
          <dt>
            <label htmlFor="volume">Hlasitost</label>
          </dt>
          <dd className="range">
            <input
              id="volume"
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(snapshot.settings.volume * 100)}
              onChange={(e) => controller.updateSettings({ volume: Number(e.target.value) / 100 })}
              data-testid="volume"
            />
            {Math.round(snapshot.settings.volume * 100)} %
          </dd>
          <dt>
            <label htmlFor="silence">Konec promluvy po tichu</label>
          </dt>
          <dd className="range">
            <input
              id="silence"
              type="range"
              min={SETTINGS_BOUNDS.silenceMs[0]}
              max={SETTINGS_BOUNDS.silenceMs[1]}
              step={100}
              value={snapshot.settings.silenceMs}
              onChange={(e) => controller.updateSettings({ silenceMs: Number(e.target.value) })}
            />
            {(snapshot.settings.silenceMs / 1000).toLocaleString('cs-CZ')} s
          </dd>
          <dt>
            <label htmlFor="threshold">Práh řeči (hlasitost mikrofonu)</label>
          </dt>
          <dd className="range">
            <input
              id="threshold"
              type="range"
              min={SETTINGS_BOUNDS.speechThreshold[0]}
              max={SETTINGS_BOUNDS.speechThreshold[1]}
              step={0.005}
              value={snapshot.settings.speechThreshold}
              onChange={(e) =>
                controller.updateSettings({ speechThreshold: Number(e.target.value) })
              }
            />
            {snapshot.settings.speechThreshold.toFixed(3)}
          </dd>
          <dt>
            <label htmlFor="follow-up">Čekání na další otázku</label>
          </dt>
          <dd className="range">
            <input
              id="follow-up"
              type="range"
              min={SETTINGS_BOUNDS.followUpMs[0]}
              max={SETTINGS_BOUNDS.followUpMs[1]}
              step={500}
              value={snapshot.settings.followUpMs}
              onChange={(e) => controller.updateSettings({ followUpMs: Number(e.target.value) })}
              data-testid="follow-up"
            />
            {snapshot.settings.followUpMs === 0
              ? 'vypnuto'
              : `${(snapshot.settings.followUpMs / 1000).toLocaleString('cs-CZ')} s`}
          </dd>
        </dl>
        <p className="hint">
          Ticho a práh platí pro wake-up slovo a tlačítko zařízení; push-to-talk končí ručně. Po
          odpovědi morče poslouchá další otázku; když nikdo nepromluví, krátce kvíkne a přestane.
          Limity backendu ukazuje <a href="/admin">administrace</a>.
        </p>
      </section>

      <section className="card wide">
        <h2>Konverzace</h2>
        {snapshot.exchanges.length === 0 ? (
          <p className="muted">Zatím nic. Zapni morče a řekni mu něco.</p>
        ) : (
          <ol className="exchanges" data-testid="exchanges">
            {[...snapshot.exchanges].reverse().map((e) => (
              <li key={e.id} className={`exchange result-${e.result ?? 'running'}`}>
                <div className="exchange-meta">
                  <span>{TRIGGER_LABELS[e.trigger]}</span>
                  {e.simulated && <span className="tag">SIMULACE</span>}
                  {snapshot.mode === 'mock' && <span className="tag tag-mock">MOCK</span>}
                  <span className="muted">{e.result ? RESULT_LABELS[e.result] : 'probíhá…'}</span>
                  {e.errorCode && <code className="error-text">{e.errorCode}</code>}
                </div>
                <p>
                  <strong>Ty:</strong> {e.transcript ?? <span className="muted">…</span>}
                </p>
                {e.response !== undefined && (
                  <p>
                    <strong>Morče:</strong> {e.response}
                  </p>
                )}
                {e.localSound && (
                  <p>
                    <strong>Morče:</strong> <em>lokální zvuk „{e.localSound}“</em>
                  </p>
                )}
                {e.radio && (
                  <p>
                    <strong>Morče:</strong> <em>pustí rádio {e.radio}</em>
                  </p>
                )}
                <div className="metrics">
                  <span>promluva {ms(e.durationMs)}</span>
                  <span>STT {ms(e.metrics?.sttMs)}</span>
                  <span>LLM {ms(e.metrics?.llmMs)}</span>
                  <span>TTS {ms(e.metrics?.ttsMs)}</span>
                  <span title="Od konce promluvy do prvního audia odpovědi, měřeno v prohlížeči">
                    první audio {ms(e.clientFirstAudioMs)}
                  </span>
                  <span>celkem {ms(e.metrics?.totalMs)}</span>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="card wide">
        <div className="row">
          <h2>Technický log</h2>
          <button className="btn btn-small" onClick={() => controller.clearLog()}>
            Vymazat
          </button>
        </div>
        <div className="log" data-testid="log">
          {snapshot.log.map((entry) => (
            <div key={entry.id} className={`log-line log-${entry.direction}`}>
              <span className="log-time">{new Date(entry.time).toLocaleTimeString('cs-CZ')}</span>
              <span className="log-dir">
                {entry.direction === 'in' ? '←' : entry.direction === 'out' ? '→' : '•'}
              </span>
              <span className="log-text">{entry.text}</span>
            </div>
          ))}
          <div ref={logEnd} />
        </div>
      </section>
    </div>
  );
}
