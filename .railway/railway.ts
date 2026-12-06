import { defineRailway, github, preserve, project, service } from 'railway/iac';

/**
 * Railway Infrastructure as Code: jen backend (web běží na Vercelu).
 * Postup a ruční kroky: docs/DEPLOYMENT.md. Nic se nenasadí samo; `railway config apply`
 * spouští Richard po kontrole `railway config plan`.
 *
 * Tajemství a adresy nasazení do souboru nepatří (veřejný repozitář): preserve() = ponechat
 * hodnotu nastavenou v Railway.
 */
export default defineRailway(() => {
  const backend = service('backend', {
    source: github('richardvokral/GuineAIPig', { branch: 'main' }),
    build: {
      builder: 'RAILPACK',
      // Sdílené monorepo: instalace z kořene (npm ci), sestavit jen protokol a backend.
      buildCommand: 'npm run build:packages && npm run build -w @guineaipig/backend',
      watchPatterns: [
        '/apps/backend/**',
        '/packages/protocol/**',
        '/package.json',
        '/package-lock.json',
        '/.nvmrc',
        '/.railway/**',
      ],
    },
    deploy: {
      startCommand: 'npm run start -w @guineaipig/backend',
      healthcheckPath: '/healthz',
      healthcheckTimeout: 60,
      restartPolicyType: 'ON_FAILURE',
      restartPolicyMaxRetries: 5,
    },
    // Amsterdam: nejbližší region pro uživatele v Česku (latence hlasu).
    replicas: { 'europe-west4-drams3a': 1 },
    env: {
      // Skutečnou AI zapíná AI_MODE=live v Railway; výběr poskytovatelů a klíče jen tam.
      AI_MODE: preserve(),
      DAILY_EXCHANGE_LIMIT: '200',
      MAX_EXCHANGES_PER_MINUTE: '10',
      MAX_UTTERANCE_MS: '15000',
      MAX_RESPONSE_MS: '30000',
      LOG_LEVEL: 'info',
      LOG_TRANSCRIPTS: 'false',
      MOCK_LATENCY_MS: '300',
      SESSION_TOKEN_SECRET: preserve(),
      ALLOWED_ORIGINS: preserve(),
      STT_PROVIDER: preserve(),
      STT_MODEL: preserve(),
      LLM_MODEL: preserve(),
      TTS_PROVIDER: preserve(),
      TTS_MODEL: preserve(),
      TTS_VOICE: preserve(),
      PIG_NAME: preserve(),
      PERSONA: preserve(),
      OPENAI_API_KEY: preserve(),
      ELEVENLABS_API_KEY: preserve(),
    },
  });

  return project('guineaipig', { resources: [backend] });
});
