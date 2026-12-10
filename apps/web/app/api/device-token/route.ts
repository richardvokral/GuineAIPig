import { NextResponse } from 'next/server';
import { issueDeviceToken } from '@/lib/web-config';

export const dynamic = 'force-dynamic';

/** Token zařízení na 366 dní a adresa backendu pro NVS desky. Chráněno heslem v proxy.ts. */
export async function POST() {
  const result = await issueDeviceToken(process.env);
  const headers = { 'Cache-Control': 'no-store' };
  if (!result.ok)
    return NextResponse.json({ error: result.error }, { status: result.status, headers });
  return NextResponse.json(result.body, { headers });
}
