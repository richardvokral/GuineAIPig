import type { NextRequest } from 'next/server';
import { forwardToBackend } from '@/lib/backend-admin';

export const dynamic = 'force-dynamic';

/** Osobnosti a nastavení společné všem hračkám (`SharedUpdate`). */
export function POST(request: NextRequest) {
  return forwardToBackend(request, '/shared');
}
