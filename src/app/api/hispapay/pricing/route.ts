import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { requireAdmin, requireAuthenticatedUser } from '@/lib/server-auth';
import { proxyRequestToFirebaseBackend } from '@/lib/firebase-backend-proxy';
import { FieldValue } from 'firebase-admin/firestore';

export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  const proxy = await proxyRequestToFirebaseBackend(req); if (proxy) return proxy;
  try {
    const identity = await requireAuthenticatedUser(req);
    const config = (await adminDb.collection('server_config').doc('hispapay_pricing').get()).data() || {};
    const rate = Number(config.rate ?? 1.9);
    if (req.nextUrl.searchParams.get('admin') === '1') {
      await requireAdmin(req, { requireSettings: true });
      const users = await adminDb.collection('users').get();
      const permissions = await adminDb.collection('hispapay_access').get();
      const funds = await adminDb.collection('hispapay_agent_balances').get();
      const balances = new Map(funds.docs.map(d=>[d.id,Number(d.data().DOP || 0)]));
      const byUid = new Map(permissions.docs.map(d => [d.id,d.data()]));
      return NextResponse.json({rate,users:users.docs.map(d=>({uid:d.id,name:d.data().name || d.data().email,email:d.data().email || '',role:d.data().role,enabled:byUid.get(d.id)?.enabled === true,fee:Number(byUid.get(d.id)?.fee ?? 10),balanceDOP:balances.get(d.id) || 0}))});
    }
    const access = (await adminDb.collection('hispapay_access').doc(identity.uid).get()).data();
    const unlimited = identity.role === 'admin' && identity.profile.canAccessSettings !== false;
    const balance = (await adminDb.collection('hispapay_agent_balances').doc(identity.uid).get()).data();
    return NextResponse.json({rate,legacyRate:Number(config.rate ?? 2),enabled:unlimited || access?.enabled === true,fee:Number(access?.fee ?? 10),unlimited,balanceDOP:Number(balance?.DOP || 0)});
  } catch { return NextResponse.json({error:'Acceso restringido'}, {status:403}); }
}
export async function POST(req: NextRequest) {
  const proxy = await proxyRequestToFirebaseBackend(req); if (proxy) return proxy;
  try {
    const admin = await requireAdmin(req,{requireSettings:true});
    const body = await req.json();
    const audit = {updatedBy:admin.email,updatedAt:FieldValue.serverTimestamp()};
    if(body.action==='rate') {
      const rate=Number(body.rate); if(!Number.isFinite(rate)||rate<=0||rate>100) throw new Error('Tasa inválida');
      await adminDb.collection('server_config').doc('hispapay_pricing').set({rate,...audit},{merge:true});
    } else if(body.action==='access') {
      const uid=String(body.uid||''); const fee=Number(body.fee);
      if(!uid||uid.includes('/')||!Number.isFinite(fee)||fee<0||fee>100||typeof body.enabled!=='boolean') throw new Error('Datos inválidos');
      if(!(await adminDb.collection('users').doc(uid).get()).exists) throw new Error('Usuario no encontrado');
      await adminDb.collection('hispapay_access').doc(uid).set({enabled:body.enabled,fee,...audit});
    } else throw new Error('Acción inválida');
    return NextResponse.json({success:true});
  } catch (e) { return NextResponse.json({error:e instanceof Error?e.message:'Operación rechazada'},{status:403}); }
}
