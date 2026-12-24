import { checkBasicAuth } from './basic-auth';

export type AccessDecision =
  { allow: true } | { allow: false; status: 401 | 503; body: string; challenge: boolean };

/** Stránky bez hesla: jen návod pro toho, kdo hračku dostal. Přesná shoda, nic pod nimi. */
const PUBLIC_PATHS: ReadonlySet<string> = new Set(['/veverka', '/veverka/']);

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname);
}

/**
 * Kdo smí na web (simulátor, administrace, /api/token).
 * - S WEB_ACCESS_PASSWORD: HTTP Basic Auth, uživatelské jméno libovolné.
 * - Bez hesla lokálně: volný přístup (vývoj, e2e test).
 * - Bez hesla na Vercelu (VERCEL_ENV je nastavené): nic, aby nasazený web nikdy nebyl otevřený.
 */
export function decideAccess(
  env: Record<string, string | undefined>,
  authorization: string | null,
): AccessDecision {
  const password = env.WEB_ACCESS_PASSWORD;
  if (!password) {
    if (env.VERCEL_ENV) {
      return {
        allow: false,
        status: 503,
        body: 'Web není nastavený: chybí WEB_ACCESS_PASSWORD.',
        challenge: false,
      };
    }
    return { allow: true };
  }
  if (checkBasicAuth(authorization, password)) return { allow: true };
  return { allow: false, status: 401, body: 'Přístup jen s heslem.', challenge: true };
}
