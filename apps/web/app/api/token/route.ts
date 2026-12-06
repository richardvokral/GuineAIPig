import { NextResponse } from 'next/server';
import { issueSimulatorToken } from '@/lib/web-config';

export const dynamic = 'force-dynamic';

/** Krátkodobý token a adresa backendu pro simulátor. Chráněno heslem v proxy.ts. */
export async function POST() {
  const result = await issueSimulatorToken(process.env);
  const headers = { 'Cache-Control': 'no-store' };
  if (!result.ok)
    return NextResponse.json({ error: result.error }, { status: result.status, headers });
  return NextResponse.json(result.body, { headers });
}
