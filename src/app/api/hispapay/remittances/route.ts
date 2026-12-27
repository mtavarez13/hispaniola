import { NextRequest } from 'next/server';
import { POST as sendRemittance } from '@/app/api/mobile/remittances/route';
import { proxyRequestToFirebaseBackend } from '@/lib/firebase-backend-proxy';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const proxied = await proxyRequestToFirebaseBackend(req);
  return proxied || sendRemittance(req);
}
