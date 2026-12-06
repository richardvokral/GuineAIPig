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
      AI_MODE: 'mock',
      DAILY_EXCHANGE_LIMIT: '200',
      MAX_EXCHANGES_PER_MINUTE: '10',
      MAX_UTTERANCE_MS: '15000',
      MAX_RESPONSE_MS: '30000',
      LOG_LEVEL: 'info',
      LOG_TRANSCRIPTS: 'false',
      MOCK_LATENCY_MS: '300',
      SESSION_TOKEN_SECRET: preserve(),
      ALLOWED_ORIGINS: preserve(),
    },
  });

  return project('guineaipig', { resources: [backend] });
});
