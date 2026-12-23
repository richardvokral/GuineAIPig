import type { NextRequest } from 'next/server';
import { forwardToBackend } from '@/lib/backend-admin';

export const dynamic = 'force-dynamic';

/** Potvrzení verze firmwaru (`FirmwareApproval`). */
export function POST(request: NextRequest) {
  return forwardToBackend(request, '/firmware');
}
