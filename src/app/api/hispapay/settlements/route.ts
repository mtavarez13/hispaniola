import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { requireAdmin } from '@/lib/server-auth';
import { proxyRequestToFirebaseBackend } from '@/lib/firebase-backend-proxy';

export async function POST(req: NextRequest) {
  const proxied = await proxyRequestToFirebaseBackend(req);
  if (proxied) return proxied;
  try {
    const admin = await requireAdmin(req, { requireSettings: true });
    const body = await req.json();
    const uid = String(body.uid || '').trim();
    const reference = String(body.reference || '').trim().slice(0, 120);
    if (!uid || uid.includes('/') || !reference) return NextResponse.json({ error: 'Agente y referencia obligatorios' }, { status: 400 });
    const agent = await adminDb.collection('users').doc(uid).get();
    if (agent.data()?.role !== 'hispapay_agent') return NextResponse.json({ error: 'Agente HispaPay no encontrado' }, { status: 404 });
    const cutoff = new Date();
    const orders = adminDb.collection('mobile_remittances').where('assignedAgentUid', '==', uid);
    const payment = adminDb.collection('hispapay_agent_payments').doc();
    const result = await adminDb.runTransaction(async transaction => {
      const snap = await transaction.get(orders);
      const unpaid = snap.docs.filter(doc => { const o = doc.data(); return o.module === 'hispapay' && o.status === 'completed' && !o.agentSettlementId && o.completedAt?.toMillis?.() <= cutoff.getTime(); });
      if (unpaid.length > 450) throw new Error('Demasiadas operaciones en la liquidación; contacta a soporte.');
      const amountDOP = Math.round(unpaid.reduce((sum, doc) => sum + Number(doc.data().agentBenefitDOP || 0), 0) * 100) / 100;
      if (amountDOP <= 0) throw new Error('No hay beneficios pendientes de pago.');
      for (const doc of unpaid) transaction.update(doc.ref, { agentSettlementId: payment.id });
      transaction.create(payment, { agentUid: uid, amountDOP, reference, week: cutoff.toISOString().slice(0, 10), status: 'paid', paidBy: admin.email, createdAt: FieldValue.serverTimestamp() });
      return { amountDOP, id: payment.id };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Operación rechazada' }, { status: 409 }); }
}
