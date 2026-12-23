/**
 * Aktualizace firmwaru na dálku (PRD 3.6, PROTOCOL.md 4.7): seznam vydání na GitHubu,
 * potvrzená verze a co hlásí zařízení. Firmware samotný si zařízení stahuje přímo z GitHubu.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  FailedUpdateSchema,
  FirmwareVersionSchema,
  IdSchema,
  type ApprovedFirmware,
  type FirmwareDevice,
  type FirmwareRelease,
  type FirmwareStatus,
  type FirmwareUpdateMessage,
  type HelloMessage,
} from '@guineaipig/protocol';
import type { SettingsStore } from './settings.js';

export const FIRMWARE_REPOSITORY = 'richardvokral/GuineAIPig';
export const FIRMWARE_FILE = 'guineapig.bin';
const TAG_PREFIX = 'firmware-v';
const APPROVED_KEY = 'firmware.approved';
const DEVICE_PREFIX = 'device.';
const RELEASES_CACHE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 8_000;

const ApprovedSchema = z.object({
  updateId: IdSchema,
  version: FirmwareVersionSchema,
  approvedAt: z.string(),
});

const DeviceSchema = z.object({
  id: IdSchema,
  version: z.string(),
  lastSeenAt: z.string(),
  canUpdate: z.boolean(),
  failedUpdate: FailedUpdateSchema.optional(),
});

const GithubReleasesSchema = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    html_url: z.string(),
    published_at: z.string().nullish(),
    assets: z.array(z.object({ name: z.string(), size: z.number() })),
  }),
);

/** Verzi nejde potvrdit, protože na GitHubu nemá soubor s firmwarem. */
export class UnknownFirmwareError extends Error {}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface FirmwareServiceOptions {
  settings: SettingsStore;
  fetch?: FetchFn;
  now?: () => number;
}

export class FirmwareService {
  private readonly settings: SettingsStore;
  private readonly fetch: FetchFn;
  private readonly now: () => number;
  private cached: { at: number; releases: FirmwareRelease[] } | undefined;

  constructor(options: FirmwareServiceOptions) {
    this.settings = options.settings;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  /** Zapíše, co zařízení hlásí, a vrátí zprávu s potvrzenou verzí, když má jinou. */
  async deviceConnected(hello: HelloMessage): Promise<FirmwareUpdateMessage | undefined> {
    const canUpdate = hello.capabilities?.includes('firmware_update') ?? false;
    const device: FirmwareDevice = {
      id: hello.client.id,
      version: hello.client.version,
      lastSeenAt: new Date(this.now()).toISOString(),
      canUpdate,
      ...(hello.failedUpdate ? { failedUpdate: hello.failedUpdate } : {}),
    };
    const [approved] = await Promise.all([
      this.approved(),
      this.settings.set(DEVICE_PREFIX + device.id, device),
    ]);
    if (!canUpdate || !approved || approved.version === device.version) return undefined;
    return { type: 'firmware_update', updateId: approved.updateId, version: approved.version };
  }

  async status(): Promise<FirmwareStatus> {
    const [approved, devices, releases] = await Promise.all([
      this.approved(),
      this.devices(),
      this.releases().then(
        (list) => ({ list, error: undefined }),
        (error: unknown) => ({
          list: [],
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    ]);
    return {
      storage: this.settings.storage,
      approved: approved ?? null,
      releases: releases.list,
      ...(releases.error !== undefined ? { releasesError: releases.error } : {}),
      devices,
    };
  }

  /** Zařízení, která se už někdy připojila; naposledy viděné první. */
  async devices(): Promise<FirmwareDevice[]> {
    return (await this.settings.list(DEVICE_PREFIX))
      .flatMap((value): FirmwareDevice[] => {
        const parsed = DeviceSchema.safeParse(value);
        if (!parsed.success) return [];
        const { failedUpdate, ...device } = parsed.data;
        return [{ ...device, ...(failedUpdate ? { failedUpdate } : {}) }];
      })
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  }

  /** Potvrdí vydanou verzi (i znovu: nové `updateId` = další pokus), nebo potvrzení zruší. */
  async approve(version: string | null): Promise<void> {
    if (version === null) {
      await this.settings.delete(APPROVED_KEY);
      return;
    }
    await this.checkDownload(version);
    const approved: ApprovedFirmware = {
      updateId: `u${randomBytes(6).toString('hex')}`,
      version,
      approvedAt: new Date(this.now()).toISOString(),
    };
    await this.settings.set(APPROVED_KEY, approved);
  }

  private async approved(): Promise<ApprovedFirmware | undefined> {
    const parsed = ApprovedSchema.safeParse(await this.settings.get(APPROVED_KEY));
    return parsed.success ? parsed.data : undefined;
  }

  private async releases(): Promise<FirmwareRelease[]> {
    if (this.cached && this.now() - this.cached.at < RELEASES_CACHE_MS) return this.cached.releases;
    const res = await this.fetch(
      `https://api.github.com/repos/${FIRMWARE_REPOSITORY}/releases?per_page=30`,
      {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'guineaipig-backend' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!res.ok) throw new Error(`GitHub: HTTP ${res.status}`);
    const releases = GithubReleasesSchema.parse(await res.json()).flatMap(
      (release): FirmwareRelease[] => {
        const version = release.tag_name.startsWith(TAG_PREFIX)
          ? release.tag_name.slice(TAG_PREFIX.length)
          : '';
        const file = release.assets.find((asset) => asset.name === FIRMWARE_FILE);
        if (release.draft || !file || !FirmwareVersionSchema.safeParse(version).success) return [];
        return [
          {
            version,
            publishedAt: release.published_at ?? '',
            size: file.size,
            pageUrl: release.html_url,
          },
        ];
      },
    );
    releases.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    this.cached = { at: this.now(), releases };
    return releases;
  }

  /** Ověří přesně tu adresu, kterou si složí zařízení (bez limitů GitHub API). */
  private async checkDownload(version: string): Promise<void> {
    const url = `https://github.com/${FIRMWARE_REPOSITORY}/releases/download/${TAG_PREFIX}${version}/${FIRMWARE_FILE}`;
    const res = await this.fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 404) throw new UnknownFirmwareError(`firmware ${version} is not released`);
    if (res.status !== 200 && res.status !== 302) throw new Error(`GitHub: HTTP ${res.status}`);
  }
}
