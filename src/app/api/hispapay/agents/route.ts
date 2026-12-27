import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { requireAuthenticatedUser } from '@/lib/server-auth';
import { proxyRequestToFirebaseBackend } from '@/lib/firebase-backend-proxy';
import { createAndPushMobileNotification } from '@/lib/mobile-notifications';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const proxied = await proxyRequestToFirebaseBackend(req);
  if (proxied) return proxied;
  try {
    const identity = await requireAuthenticatedUser(req);
    if (identity.profile.role !== 'hispapay_agent') return NextResponse.json({ error: 'Acceso restringido' }, { status: 403 });
    const snapshots = await adminDb.collection('mobile_remittances').where('module', '==', 'hispapay').get();
    const orders = snapshots.docs.map(doc => ({ ...doc.data(), id: doc.id, completedAtIso: doc.data().completedAt?.toDate?.().toISOString() || null })).filter((order: any) => order.status === 'pending' || order.assignedAgentUid === identity.uid);
    const payments = await adminDb.collection('hispapay_agent_payments').where('agentUid', '==', identity.uid).get();
    const settlements = payments.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const unpaidBenefitDOP = orders.filter((order: any) => order.status === 'completed' && !order.agentSettlementId).reduce((sum, order: any) => sum + Number(order.agentBenefitDOP || 0), 0);
    return NextResponse.json({ success: true, orders, agent: { name: identity.name, benefitPercent: Number(identity.profile.benefitRatePercent || 0), unpaidBenefitDOP: Math.round(unpaidBenefitDOP * 100) / 100 }, settlements });
  } catch { return NextResponse.json({ error: 'No se pudo cargar la bandeja' }, { status: 403 }); }
}

export async function POST(req: NextRequest) {
  const proxied = await proxyRequestToFirebaseBackend(req);
  if (proxied) return proxied;
  try {
    const identity = await requireAuthenticatedUser(req);
    if (identity.profile.role !== 'hispapay_agent') return NextResponse.json({ error: 'Acceso restringido' }, { status: 403 });
    const body = await req.json();
    const id = String(body.id || '');
    const reference = String(body.reference || '').trim().slice(0, 120);
    if (!id || id.includes('/') || !['accept', 'complete'].includes(body.action) || (body.action === 'complete' && !reference)) return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
    const ref = adminDb.collection('mobile_remittances').doc(id);
    const result = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const order = snapshot.data();
      if (!order || order.module !== 'hispapay') throw new Error('Operación no encontrada');
      if (body.action === 'accept') {
        if (order.status !== 'pending') throw new Error('Esta operación ya fue aceptada');
        const fundsRef = adminDb.collection('hispapay_agent_balances').doc(identity.uid);
        const funds = (await transaction.get(fundsRef)).data() || {};
        const amount = Math.round(Number(order.amountHTG) * 100) / 100;
        if (!Number.isFinite(amount) || amount <= 0 || Number(funds.HTG || 0) < amount) throw new Error('Saldo operativo HTG insuficiente');
        transaction.set(fundsRef, { HTG: Math.round((Number(funds.HTG || 0)-amount)*100)/100 }, {merge:true});
        transaction.create(fundsRef.collection('movements').doc(`remittance_${id}`), {type:'remittance_reservation',amount,currency:'HTG',orderId:id,createdAt:FieldValue.serverTimestamp(),createdAtIso:new Date().toISOString()});
        transaction.update(ref, { status: 'processing', assignedAgentUid: identity.uid, assignedAgentName: identity.name, agentBenefitPercent: Math.max(0, Math.min(100, Number(identity.profile.benefitRatePercent || 0))), acceptedAt: FieldValue.serverTimestamp() });
        return { userId: String(order.userId), completed: false };
      }
      if (order.status !== 'processing' || order.assignedAgentUid !== identity.uid) throw new Error('Esta operación no está asignada a tu cuenta');
      const movementRef = adminDb.collection('users').doc(String(order.userId)).collection('wallet_movements').doc(id);
      const duplicateReference = adminDb.collection('hispapay_payout_references').doc(Buffer.from(`${order.operator}:${reference.toLowerCase()}`).toString('base64url'));
      if ((await transaction.get(duplicateReference)).exists) throw new Error('La referencia ya se utilizó');
      transaction.create(duplicateReference, { orderId: id, createdAt: FieldValue.serverTimestamp() });
      const agentBenefitDOP = Math.round(Number(order.amountDOP || 0) * Number(order.agentBenefitPercent || 0)) / 100;
      transaction.update(ref, { status: 'completed', txId: reference, isConfirmed: true, agentBenefitDOP, completedAt: FieldValue.serverTimestamp() });
      transaction.set(adminDb.collection('accounting_ledger').doc(id), { status: 'completed', txId: reference, assignedAgentUid: identity.uid, completedAt: FieldValue.serverTimestamp() }, { merge: true });
      transaction.set(movementRef, { type: order.operator === 'NatCash' ? 'remittance_natcash' : 'remittance_moncash', direction: 'out', amount: order.amount, currency: order.sourceCurrency, amountDOP: order.amountDOP, amountHTG: order.amountHTG, operator: order.operator, recipientName: order.recipientName, recipientPhone: order.recipientPhone, txId: reference, status: 'completed', createdAt: FieldValue.serverTimestamp() }, { merge: true });
      return { userId: String(order.userId), completed: true };
    });
    if (result.completed) await createAndPushMobileNotification(result.userId, { title: 'Remesa HispaPay completada', body: `Tu remesa fue marcada como enviada. Referencia: ${reference}`, type: 'remittance', referenceId: id }).catch(() => undefined);
    return NextResponse.json({ success: true });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Operación rechazada' }, { status: 409 }); }
}
