import { NextResponse, type NextRequest } from 'next/server';
import { checkBasicAuth } from '@/lib/basic-auth';

/**
 * Celý web (simulátor, administrace, /api/token) je za heslem, pokud je nastaveno
 * WEB_ACCESS_PASSWORD. Uživatelské jméno je libovolné.
 */
export function proxy(request: NextRequest) {
  const password = process.env.WEB_ACCESS_PASSWORD;
  if (!password) return NextResponse.next();
  if (checkBasicAuth(request.headers.get('authorization'), password)) return NextResponse.next();
  return new NextResponse('Přístup jen s heslem.', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="AI morce", charset="UTF-8"',
      'Cache-Control': 'no-store',
    },
  });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|worklets/).*)'],
};
