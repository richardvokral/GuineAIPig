import { NextResponse, type NextRequest } from 'next/server';
import { adminStatusHeaders, backendHttpBase, DEFAULT_BACKEND_WS_URL } from '@/lib/web-config';

/**
 * Předá požadavek administrace backendu s tokenem správce. Chráněno heslem v proxy.ts;
 * `application/json` cizí stránka bez svolení (CORS) poslat nemůže.
 */
export async function forwardToBackend(request: NextRequest, path: string): Promise<NextResponse> {
  const headers = { 'Cache-Control': 'no-store' };
  if (request.headers.get('content-type') !== 'application/json') {
    return NextResponse.json({ error: 'expected application/json' }, { status: 415, headers });
  }
  const body: unknown = await request.json().catch(() => null);
  const base = backendHttpBase(process.env.BACKEND_WS_URL || DEFAULT_BACKEND_WS_URL);
  try {
    const res = await fetch(base + path, {
      method: 'POST',
      cache: 'no-store',
      headers: { ...(await adminStatusHeaders(process.env)), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    return NextResponse.json(await res.json(), { status: res.status, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: `backend: ${message}` }, { status: 502, headers });
  }
}
