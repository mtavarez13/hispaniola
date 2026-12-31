import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { requireAdmin, requireAuthenticatedUser } from '@/lib/server-auth';
import { proxyRequestToFirebaseBackend } from '@/lib/firebase-backend-proxy';
import { getEffectiveRates } from '@/lib/currency';

const money = (n: number) => Math.round(n * 100) / 100;
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const proxied = await proxyRequestToFirebaseBackend(req);
  if (proxied) return proxied;
  try {
    const identity = await requireAuthenticatedUser(req);
    if (identity.profile.role !== 'hispapay_agent') return NextResponse.json({error:'Acceso restringido'}, {status:403});
    const ref = adminDb.collection('hispapay_agent_balances').doc(identity.uid);
    const [balance, settings, history] = await Promise.all([ref.get(), adminDb.collection('settings').doc('rates').get(), ref.collection('movements').orderBy('createdAt','desc').limit(50).get()]);
    const rates = await getEffectiveRates(settings.data() || {});
    return NextResponse.json({balances: {HTG:0,DOP:0,USD:0,...balance.data()}, rates:{DOP:1/rates.dopToHtg,USD:1/rates.usdToHtg}, movements:history.docs.map(d=>({id:d.id,...d.data()}))});
  } catch { return NextResponse.json({error:'No se pudieron cargar los fondos'}, {status:403}); }
}

export async function POST(req: NextRequest) {
  const proxied = await proxyRequestToFirebaseBackend(req);
  if (proxied) return proxied;
  try {
    const body = await req.json();
    const amount = money(Number(body.amount));
    const key = String(body.idempotencyKey || '');
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9 || !/^[\w-]{8,80}$/.test(key)) throw new Error('Monto o referencia inválidos');
    const funding = body.action === 'fund';
    const identity = funding ? await requireAdmin(req,{requireSettings:true}) : await requireAuthenticatedUser(req);
    const uid = funding ? String(body.uid || '') : identity.uid;
    if (!uid || uid.includes('/')) throw new Error('Agente inválido');
    const profile = await adminDb.collection('users').doc(uid).get();
    const assigned = funding ? (await adminDb.collection('hispapay_access').doc(uid).get()).data()?.enabled === true : false;
    if (profile.data()?.role !== 'hispapay_agent' && !(funding && assigned && profile.data()?.role !== 'admin')) throw new Error('Agente no autorizado');
    const target = String(body.currency);
    if (funding ? !['HTG','DOP','USD'].includes(target) : !['DOP','USD'].includes(target) || body.action !== 'exchange') throw new Error('Operación inválida');
    const rates = await getEffectiveRates((await adminDb.collection('settings').doc('rates').get()).data() || {});
    const rate = funding ? 1 : target === 'DOP' ? 1/rates.dopToHtg : 1/rates.usdToHtg;
    const received = money(amount * rate);
    if (received <= 0) throw new Error('Monto demasiado pequeño');
    if (!funding && money(Number(body.expectedReceived)) !== received) throw new Error('La tasa cambió. Actualiza la cotización.');
    const ref = adminDb.collection('hispapay_agent_balances').doc(uid);
    const movement = ref.collection('movements').doc(key);
    const result = await adminDb.runTransaction(async tx => {
      const [snap, existing] = await Promise.all([tx.get(ref),tx.get(movement)]);
      if (existing.exists) return existing.data();
      const balances = snap.data() || {};
      const htg = money(Number(balances.HTG || 0));
      if (!funding && htg < amount) throw new Error('Saldo HTG insuficiente');
      const updates: Record<string,unknown> = {[target]:money(Number(balances[target] || 0)+received)};
      if (!funding) updates.HTG = money(htg-amount);
      const record = {type:funding?'fund':'exchange',amount, currency:funding?target:'HTG',received,target,rate,performedBy:identity.email,createdAt:FieldValue.serverTimestamp(),createdAtIso:new Date().toISOString()};
      tx.set(ref,updates,{merge:true}); tx.create(movement,record);
      return {received,target};
    });
    return NextResponse.json({success:true,result});
  } catch(error) { return NextResponse.json({error:error instanceof Error?error.message:'Operación rechazada'}, {status:409}); }
}
