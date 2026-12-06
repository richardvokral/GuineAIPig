import { NextResponse, type NextRequest } from 'next/server';
import { decideAccess } from '@/lib/access';

/** Celý web je za heslem (viz lib/access.ts). */
export function proxy(request: NextRequest) {
  const decision = decideAccess(process.env, request.headers.get('authorization'));
  if (decision.allow) return NextResponse.next();
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (decision.challenge) headers['WWW-Authenticate'] = 'Basic realm="AI morce", charset="UTF-8"';
  return new NextResponse(decision.body, { status: decision.status, headers });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|worklets/).*)'],
};
