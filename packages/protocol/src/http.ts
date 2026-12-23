/**
 * HTTP rozhraní backendu vedle WebSocketu (PROTOCOL.md oddíl 9): `/healthz` pro kontrolu
 * dostupnosti, `/status`, `/firmware` a `/devices` pro administraci webu. Typy sdílí backend i web.
 */
import type { Limits } from './constants.js';
import type { ClientKind, ErrorCode, FailedUpdate, Metrics, ServerMode } from './messages.js';

/** `GET /healthz`: veřejné, bez citlivých údajů. */
export interface HealthResponse {
  status: 'ok';
  mode: ServerMode;
  version: string;
  uptimeS: number;
  sessions: number;
  authRequired: boolean;
}

export interface LatencySummary {
  count: number;
  p50: number;
  p90: number;
  max: number;
}

export type LatencyMetric = Exclude<keyof Metrics, 'responseAudioMs'>;

export interface ClientSeen {
  id: string;
  kind: ClientKind;
  version: string;
  /** ISO 8601. */
  lastSeenAt: string;
  connected: boolean;
}

/** `GET /status`: jen s tokenem `admin` (pokud má backend `SESSION_TOKEN_SECRET`). Bez přepisů. */
export interface BackendStatus {
  mode: ServerMode;
  version: string;
  uptimeS: number;
  authRequired: boolean;
  limits: Limits;
  dailyExchangeLimit: number;
  /** Poskytovatelé a modely, např. `elevenlabs:scribe_v3` (v mocku `mock-*`). */
  providers: { stt: string; llm: string; tts: string };
  /** Úsporný režim (4005) a obnova spojení (4006) v ms; 0 = vypnuto (PROTOCOL.md 6). */
  connection: { idleDisconnectMs: number; maxConnectionMs: number };
  /** Spotřeba za aktuální den (UTC). Jen v paměti, restart ji vynuluje. */
  today: {
    date: string;
    /** Výměny započtené do `dailyExchangeLimit`. */
    budgetUsed: number;
    completed: number;
    cancelled: number;
    errors: number;
    /** Z dokončených: příkazy vyřízené lokálním zvukem (bez LLM a TTS). */
    commands: number;
    errorsByCode: Partial<Record<ErrorCode, number>>;
    /** Délka přijatého a odeslaného audia v sekundách (podklad pro odhad nákladů). */
    audioInS: number;
    audioOutS: number;
  };
  /** Latence posledních `latencySample` dokončených výměn (ms). */
  latency: Partial<Record<LatencyMetric, LatencySummary>>;
  latencySample: number;
  /** Naposledy viděné klienty, nejnovější první. */
  clients: ClientSeen[];
}

/** Vydaná verze firmwaru (GitHub Release se souborem `guineapig.bin`). */
export interface FirmwareRelease {
  version: string;
  /** ISO 8601. */
  publishedAt: string;
  /** Velikost souboru v bajtech. */
  size: number;
  /** Stránka vydání na GitHubu. */
  pageUrl: string;
}

export interface ApprovedFirmware {
  updateId: string;
  version: string;
  /** ISO 8601. */
  approvedAt: string;
}

/** Co zařízení hlásilo při posledním připojení. */
export interface FirmwareDevice {
  id: string;
  version: string;
  /** ISO 8601. */
  lastSeenAt: string;
  /** Umí aktualizaci na dálku (`hello.capabilities`). */
  canUpdate: boolean;
  failedUpdate?: FailedUpdate;
}

/** `GET /firmware` a odpověď na `POST /firmware`: jen s tokenem `admin`. */
export interface FirmwareStatus {
  /** `database` = přežije restart; `memory` = chybí `DATABASE_URL`, restart potvrzení smaže. */
  storage: 'database' | 'memory';
  approved: ApprovedFirmware | null;
  /** Nejnovější první. */
  releases: FirmwareRelease[];
  /** Seznam vydání se nepodařilo načíst z GitHubu. */
  releasesError?: string;
  devices: FirmwareDevice[];
}

/** Tělo `POST /firmware`: potvrdit vydanou verzi, nebo potvrzení zrušit (`null`). */
export interface FirmwareApproval {
  version: string | null;
}

/** Nastavení jedné hračky. Chybějící pole = výchozí hodnota backendu. */
export interface DeviceSettings {
  /** Název v administraci; hračka ho neříká. */
  label?: string;
  /** Jak se hračka jmenuje, když mluví. */
  name?: string;
  /** Osobnost z `options.personas`. Bez ní platí ta z `hello.persona`. */
  persona?: string;
  /** Vlastní popis osobnosti; platí jen s osobností `custom`. */
  personality?: string;
  /** S kým hračka mluví; platí jen s osobností `custom`. */
  audience?: 'child' | 'adult';
  /** ID hlasu u poskytovatele TTS. */
  voice?: string;
  /** Tempo řeči 0,7 až 1,2. */
  speed?: number;
  /** Stanice pro „pusť rádio“ bez názvu, z `options.stations`. */
  station?: string;
}

export interface DeviceOption {
  id: string;
  label: string;
}

export interface DeviceInfo {
  id: string;
  version: string;
  /** ISO 8601. */
  lastSeenAt: string;
  settings: DeviceSettings;
}

/** `GET /devices` a odpověď na `POST /devices`: jen s tokenem `admin`. */
export interface DevicesStatus {
  /** Jako u `FirmwareStatus`. */
  storage: 'database' | 'memory';
  /** Hračky, které se už někdy připojily; naposledy viděná první. */
  devices: DeviceInfo[];
  options: {
    personas: DeviceOption[];
    /** Hlasy účtu; prázdné, když je poskytovatel nevypíše (hlas pak jde zadat jen jako ID). */
    voices: DeviceOption[];
    stations: DeviceOption[];
  };
  /** Seznam hlasů se nepodařilo načíst. */
  voicesError?: string;
}

/** Tělo `POST /devices`: nahradí celé nastavení hračky. */
export interface DeviceSettingsUpdate {
  id: string;
  settings: DeviceSettings;
}
