import { defineConfig, devices } from '@playwright/test';

/**
 * E2E test simulátoru v Chromiu s falešným mikrofonem (bez skutečného zvuku, bez API klíčů).
 * Předpoklad: `npm run build` (backend i web). Spuštění: `npm run test:e2e -w @guineaipig/web`.
 */
const BACKEND_PORT = 8790;
const WEB_PORT = 3100;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: 'off',
    ...devices['Desktop Chrome'],
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
      // Volitelně předinstalovaný Chromium (cloudové prostředí); v CI se stahuje.
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
        : {}),
    },
  },
  webServer: [
    {
      command: 'node ../backend/dist/main.js',
      url: `http://127.0.0.1:${BACKEND_PORT}/healthz`,
      env: {
        PORT: String(BACKEND_PORT),
        HOST: '127.0.0.1',
        AI_MODE: 'mock',
        MOCK_LATENCY_MS: '50',
      },
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: `npx next start --port ${WEB_PORT} --hostname 127.0.0.1`,
      url: `http://127.0.0.1:${WEB_PORT}/`,
      env: {
        BACKEND_WS_URL: `ws://127.0.0.1:${BACKEND_PORT}/ws`,
        NEXT_TELEMETRY_DISABLED: '1',
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
