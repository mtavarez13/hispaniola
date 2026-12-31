import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, type DocumentReference } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { authenticatedUserError, requireAuthenticatedUser } from '@/lib/server-auth';
import { getPersistentBencashServerConfig } from '@/lib/server-config';
import {
  executeConfirmCashIn,
  executeRequestCashIn,
  detectHaitiOperator,
  extractBencashReceiverName,
  formatHaitiPhoneNumber,
  moncashRequestCashIn,
} from '@/lib/bencash/service';
import { convertCurrency, currencySymbol, fromUsd, getEffectiveRates, normalizeWalletCurrency, toUsd, type WalletCurrency } from '@/lib/currency';
import { enqueueRemotePrintJob } from '@/lib/remote-print';
import { rememberVerifiedNatCashHolder } from '@/lib/bencash/account-holder-cache';
import { createAndPushMobileNotification } from '@/lib/mobile-notifications';

export const dynamic = 'force-dynamic';

class MobileApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const roundMoney = (value: number) => Math.round(value * 100) / 100;

type Reservation =
  | { duplicate: true; data: Record<string, any> }
  | {
      duplicate: false;
      balance: number;
      newBalance: number;
      sourceAmount: number;
      sourceCurrency: WalletCurrency;
      amountDOP: number;
      rateHTG: number;
      rateDOP: number;
      rateDOPToHTG: number;
      feeUSD: number;
      feePercent: number;
      deliveredUSD: number;
      amountHTG: number;
      benefitRatePercent: number;
      benefitEarnedDOP: number;
      accountMode: 'prepaid' | 'postpaid';
    };

export async function POST(req: NextRequest) {
  const isPrivateHispaPay = req.nextUrl.pathname === '/api/hispapay/private-remittances';
  const isHispaPay = isPrivateHispaPay || req.nextUrl.pathname === '/api/hispapay/remittances';
  let identity: Awaited<ReturnType<typeof requireAuthenticatedUser>>;
  try {
    identity = await requireAuthenticatedUser(req);
  } catch (error) {
    const authError = authenticatedUserError(error);
    return NextResponse.json({ success: false, error: authError.message }, { status: authError.status });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Solicitud JSON inválida' }, { status: 400 });
  }

  const requestedOperator = String(body.operator || '').toLowerCase() === 'moncash' ? 'MonCash' :
    String(body.operator || '').toLowerCase() === 'natcash' ? 'NatCash' : '';
  const recipientPhone = formatHaitiPhoneNumber(String(body.recipientPhone || ''));
  const detectedOperator = detectHaitiOperator(recipientPhone).operator;
  const operator = requestedOperator || (detectedOperator !== 'Unknown' ? detectedOperator : '');
  let recipientName = String(body.recipientName || '').trim().slice(0, 100);
  const requestedAmount = roundMoney(Number(body.amount ?? body.amountUSD));
  const legacyAmountInUSD = body.amount == null;
  const idempotencyKey = String(body.idempotencyKey || '').trim();
  const previewId = String(body.previewId || '').trim();
  const senderName = isHispaPay ? String(body.senderName || '').trim().slice(0, 100) : identity.name;
  if (isHispaPay && (!requestedOperator || senderName.length < 3 || previewId)) {
    return NextResponse.json({ success: false, error: 'Selecciona el canal y escribe el nombre del cliente.' }, { status: 422 });
  }

  if (!operator) return NextResponse.json({ success: false, error: 'Seleccione NatCash o MonCash' }, { status: 400 });
  if (!/^509\d{8}$/.test(recipientPhone)) {
    return NextResponse.json({ success: false, error: 'El número del destinatario debe tener 8 dígitos de Haití' }, { status: 422 });
  }
  if (recipientName.length < 3) {
    return NextResponse.json({ success: false, error: 'Escriba el nombre completo del destinatario' }, { status: 422 });
  }
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || requestedAmount > 500000) {
    return NextResponse.json({ success: false, error: 'El monto indicado no es válido' }, { status: 422 });
  }
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey)) {
    return NextResponse.json({ success: false, error: 'Identificador de operación inválido' }, { status: 400 });
  }

  const profileRef = adminDb.collection('users').doc(identity.uid);
  const settingsRef = adminDb.collection('settings').doc('rates');
  const remittanceId = `${identity.uid}_${idempotencyKey}`;
  const remittanceRef = adminDb.collection('mobile_remittances').doc(remittanceId);
  let fundsReserved = false;

  try {
    const config = isHispaPay ? { privateKey: '', baseUrl: '' } : await getPersistentBencashServerConfig();
    const hispaPayAgents = isHispaPay ? await adminDb.collection('users').where('role', '==', 'hispapay_agent').get() : null;
    if (hispaPayAgents?.empty) throw new MobileApiError(503, 'No hay agentes HispaPay disponibles.');
    if (!isHispaPay && !config.privateKey) throw new MobileApiError(503, 'El canal de remesas no está configurado temporalmente');
    let preparedPreview: Record<string, any> | null = null;
    let preparedPreviewRef: DocumentReference | null = null;
    if (previewId) {
      if (operator !== 'NatCash') throw new MobileApiError(400, 'La verificación previa solo corresponde a NatCash');
      preparedPreviewRef = adminDb.collection('mobile_remittance_previews').doc(previewId);
      const previewSnapshot = await preparedPreviewRef.get();
      if (!previewSnapshot.exists) throw new MobileApiError(404, 'La verificación NatCash no existe o ya expiró');
      preparedPreview = previewSnapshot.data() || {};
      if (preparedPreview.userId !== identity.uid || preparedPreview.status !== 'ready') {
        throw new MobileApiError(409, 'Esta verificación NatCash ya no está disponible');
      }
      if (Number(preparedPreview.expiresAtMs || 0) < Date.now()) {
        throw new MobileApiError(410, 'La verificación NatCash expiró. Consulte nuevamente el titular.');
      }
      if (
        preparedPreview.recipientPhone !== recipientPhone ||
        preparedPreview.idempotencyKey !== idempotencyKey ||
        Math.abs(Number(preparedPreview.requestedAmount) - requestedAmount) > 0.009
      ) {
        throw new MobileApiError(409, 'Los datos del envío cambiaron después de verificar el titular');
      }
      recipientName = String(preparedPreview.accountName || '').trim().slice(0, 100);
      if (!recipientName) throw new MobileApiError(409, 'La verificación no contiene un titular válido');
    }
    const [settingsDocument, linkedSubAgents] = await Promise.all([
      settingsRef.get(),
      identity.email ? adminDb.collection('sub_agents').where('email', '==', identity.email).limit(1).get() : Promise.resolve(null),
    ]);
    const effectiveRates = await getEffectiveRates(settingsDocument.data() || {});
    const linkedSubAgentRef = linkedSubAgents && !linkedSubAgents.empty ? linkedSubAgents.docs[0].ref : null;
    const accountMode: 'prepaid' | 'postpaid' = linkedSubAgents && !linkedSubAgents.empty && linkedSubAgents.docs[0].data().accountMode === 'postpaid' ? 'postpaid' : 'prepaid';
    const operationsRef = adminDb.collection('settings').doc('operations');
    const accountingLedgerRef = adminDb.collection('accounting_ledger').doc(remittanceId);

    const reservation: Reservation = await adminDb.runTransaction(async (transaction): Promise<Reservation> => {
      const [profileSnapshot, existingSnapshot, operationsSnapshot] = await Promise.all([
        transaction.get(profileRef),
        transaction.get(remittanceRef),
        transaction.get(operationsRef),
      ]);

      if (existingSnapshot.exists) {
        return { duplicate: true, data: existingSnapshot.data() || {} };
      }
      if (!profileSnapshot.exists) throw new MobileApiError(404, 'Perfil de cliente no encontrado');

      const profile = profileSnapshot.data() || {};
      const settings = settingsDocument.data() || {};
      const sourceCurrency = normalizeWalletCurrency(profile.primaryCurrency);
      const principalBalanceDOP = roundMoney(Number(operationsSnapshot.data()?.principalBalanceDOP ?? operationsSnapshot.data()?.currentOperatingBalanceDOP ?? 0));
      const walletBalance = roundMoney(Number(profile.walletBalance || 0));
      const balance = accountMode === 'postpaid' ? roundMoney(fromUsd(toUsd(principalBalanceDOP, 'DOP', effectiveRates), sourceCurrency, effectiveRates)) : walletBalance;
      const rateHTG = effectiveRates.usdToHtg;
      const rateDOP = effectiveRates.usdToDop;
      const pricing = isHispaPay ? (await transaction.get(adminDb.collection('server_config').doc('hispapay_pricing'))).data() : undefined;
      const access = isPrivateHispaPay ? (await transaction.get(adminDb.collection('hispapay_access').doc(identity.uid))).data() : undefined;
      const unlimitedHispaPay = isHispaPay && identity.role === 'admin' && profile.canAccessSettings !== false;
      if (isHispaPay && identity.role === 'admin' && !unlimitedHispaPay) throw new MobileApiError(403, 'Acceso restringido');
      if (isPrivateHispaPay && !unlimitedHispaPay && access?.enabled !== true) throw new MobileApiError(403, 'El administrador debe autorizar este módulo');
      const rateDOPToHTG = isHispaPay ? Number(pricing?.rate ?? (isPrivateHispaPay ? 1.9 : 2)) : effectiveRates.dopToHtg;
      const privateFee = Number(access?.fee ?? 10);
      if (isPrivateHispaPay && (!Number.isFinite(privateFee) || privateFee < 0 || privateFee > 100 || !Number.isFinite(rateDOPToHTG) || rateDOPToHTG <= 0)) throw new MobileApiError(422,'Configuración inválida');
      const commissionDOP = isPrivateHispaPay ? roundMoney(requestedAmount * privateFee / 100) : 0;
      const totalDOP = roundMoney(requestedAmount + commissionDOP);
      const sourceAmount = isHispaPay ? roundMoney(convertCurrency(totalDOP, 'DOP', sourceCurrency, effectiveRates)) : legacyAmountInUSD && sourceCurrency !== 'USD' ? roundMoney(fromUsd(requestedAmount, sourceCurrency, effectiveRates)) : requestedAmount;
      const amountUSD = roundMoney(isHispaPay ? toUsd(requestedAmount, 'DOP', effectiveRates) : toUsd(sourceAmount, sourceCurrency, effectiveRates));
      if (amountUSD < 1 || amountUSD > 5000) throw new MobileApiError(422, 'El equivalente del envío debe estar entre US$1 y US$5,000');
      const amountDOP = isHispaPay ? requestedAmount : roundMoney(fromUsd(amountUSD, 'DOP', effectiveRates));
      const configuredFee = profile.remittanceFeePercent ?? settings.haitiPublicFeePercent ?? 8;
      const parsedFee = Number(configuredFee);
      const feePercent = isPrivateHispaPay ? privateFee : isHispaPay ? 10 : Number.isFinite(parsedFee) ? Math.max(0, Math.min(100, parsedFee)) : 8;
      const feeUSD = roundMoney(amountUSD * (feePercent / 100));
      const deliveredUSD = isPrivateHispaPay ? amountUSD : roundMoney(Math.max(0, amountUSD - feeUSD));
      const deliveredSource = roundMoney(Math.max(0, sourceAmount - sourceAmount * (feePercent / 100)));
      const amountHTG = isPrivateHispaPay ? roundMoney(amountDOP * rateDOPToHTG) : isHispaPay ? roundMoney(amountDOP * rateDOPToHTG * 0.9) : roundMoney(convertCurrency(deliveredSource, sourceCurrency, 'HTG', effectiveRates));
      if (isPrivateHispaPay && (Number(body.expectedTotalDOP) !== totalDOP || Number(body.expectedAmountHTG) !== amountHTG)) throw new MobileApiError(409, 'La cotización cambió. Actualiza la tasa y revisa el envío.');
      const benefitRatePercent = Math.max(0, Math.min(100, Number(profile.benefitRatePercent || 0)));
      const benefitEarnedDOP = roundMoney(amountDOP * benefitRatePercent / 100);

      // El saldo de envío HispaPay es independiente de la billetera general y del fondo HTG de los pagadores.
      if (isHispaPay) {
        const fundsRef = adminDb.collection('hispapay_agent_balances').doc(identity.uid);
        const funds = (await transaction.get(fundsRef)).data() || {};
        const available = roundMoney(Number(funds.DOP || 0));
        if (!unlimitedHispaPay && (!Number.isFinite(available) || available < totalDOP)) throw new MobileApiError(409, `Saldo HispaPay insuficiente. Disponible: RD$${available.toFixed(2)}`);
        const remaining = unlimitedHispaPay ? available : roundMoney(available - totalDOP);
        if (!unlimitedHispaPay) transaction.set(fundsRef, {DOP:remaining}, {merge:true});
        transaction.create(fundsRef.collection('movements').doc(`send_${remittanceId}`), {type:'remittance_send',amount:totalDOP,currency:'DOP',orderId:remittanceId,unlimited:unlimitedHispaPay,createdAt:FieldValue.serverTimestamp(),createdAtIso:new Date().toISOString()});
        transaction.set(accountingLedgerRef,{type:'hispapay_send',direction:'out',amountDOP:totalDOP,principalAmountDOP:amountDOP,commissionDOP:isPrivateHispaPay?commissionDOP:roundMoney(amountDOP*feePercent/100),affectsProviderBalance:false,targetUid:identity.uid,targetName:identity.name,operator,status:'reserved',performedBy:identity.email,createdAt:FieldValue.serverTimestamp()});
        transaction.create(remittanceRef,{userId:identity.uid,userEmail:identity.email,senderName,operator,recipientPhone,recipientName,module:'hispapay',pricingMode:isPrivateHispaPay?'additional_fee':'deducted_fee',amount:totalDOP,sourceCurrency:'DOP',amountUSD,amountDOP,commissionDOP:isPrivateHispaPay?commissionDOP:roundMoney(amountDOP*feePercent/100),totalDOP,feePercent,feeUSD,amountHTG,rateDOPToHTG,benefitEarnedDOP:0,accountMode:'prepaid',status:'pending',idempotencyKey,createdAt:FieldValue.serverTimestamp(),createdAtIso:new Date().toISOString()});
        return {duplicate:false,balance:available,newBalance:remaining,sourceAmount:totalDOP,sourceCurrency:'DOP',amountDOP,rateHTG,rateDOP,rateDOPToHTG,feeUSD,feePercent,deliveredUSD,amountHTG,benefitRatePercent:0,benefitEarnedDOP:0,accountMode:'prepaid'};
      }

      if (balance < sourceAmount) {
        throw new MobileApiError(409, `Saldo insuficiente. Disponible: ${currencySymbol(sourceCurrency)}${balance.toFixed(2)}`);
      }
      if (principalBalanceDOP < amountDOP && (accountMode === 'prepaid' || isPrivateHispaPay)) {
        throw new MobileApiError(409, 'El fondo administrativo de remesas no tiene balance suficiente. Contacta a soporte.');
      }

      const newBalance = roundMoney(balance - sourceAmount);
      const newWalletBalance = accountMode === 'prepaid' ? roundMoney(walletBalance - sourceAmount) : newBalance;
      if (accountMode === 'prepaid') transaction.update(profileRef, { walletBalance: newWalletBalance, walletUpdatedAt: FieldValue.serverTimestamp() });
      transaction.set(operationsRef, { principalBalanceDOP: roundMoney(principalBalanceDOP - amountDOP), currentOperatingBalanceDOP: roundMoney(principalBalanceDOP - amountDOP), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      transaction.set(accountingLedgerRef, { type: accountMode === 'postpaid' ? 'postpaid_remittance' : 'remittance_operating_debit', direction: 'out', amountDOP, targetUid: identity.uid, targetName: identity.name, subAgentId: linkedSubAgentRef?.id || '', operator, recipientName, status: 'reserved', previousBalanceDOP: principalBalanceDOP, newBalanceDOP: roundMoney(principalBalanceDOP - amountDOP), description: `Remesa ${accountMode} ${operator}`, performedBy: identity.email, createdAt: FieldValue.serverTimestamp() });
      if (linkedSubAgentRef) {
        transaction.set(linkedSubAgentRef, accountMode === 'postpaid' ? { postpaidUsedDOP: FieldValue.increment(isPrivateHispaPay ? totalDOP : amountDOP), updatedAtServer: FieldValue.serverTimestamp(), updatedAt: new Date().toISOString() } : { walletBalance: newWalletBalance, updatedAtServer: FieldValue.serverTimestamp(), updatedAt: new Date().toISOString() }, { merge: true });
      }
      transaction.create(remittanceRef, {
        userId: identity.uid,
        userEmail: identity.email,
        senderName,
        ...(isHispaPay ? { module: 'hispapay' } : {}),
        ...(isPrivateHispaPay ? { pricingMode: 'additional_fee', commissionDOP, totalDOP } : {}),
        operator,
        recipientPhone,
        recipientName,
        amount: sourceAmount,
        sourceCurrency,
        amountUSD,
        amountDOP,
        feeUSD,
        feePercent,
        deliveredUSD,
        amountHTG,
        rateHTG,
        rateDOP,
        rateDOPToHTG,
        benefitRatePercent,
        benefitEarnedDOP,
        accountMode,
        status: isHispaPay ? 'pending' : 'processing',
        idempotencyKey,
        createdAt: FieldValue.serverTimestamp(),
        createdAtIso: new Date().toISOString(),
      });

      return { duplicate: false, balance, newBalance: newWalletBalance, sourceAmount, sourceCurrency, amountDOP, rateHTG, rateDOP, rateDOPToHTG, feeUSD, feePercent, deliveredUSD, amountHTG, benefitRatePercent, benefitEarnedDOP, accountMode };
    });

    if (reservation.duplicate) {
      const existing = reservation.data;
      const status = String(existing.status || 'processing');
      return NextResponse.json({
        success: status === 'completed' || status === 'pending',
        duplicate: true,
        remittance: { id: remittanceId, ...existing },
        error: status === 'processing' ? 'Esta operación ya se está procesando' : undefined,
      }, { status: status === 'processing' ? 409 : 200 });
    }
    fundsReserved = true;

    if (isHispaPay) {
      await Promise.allSettled((hispaPayAgents?.docs || []).map(agent => createAndPushMobileNotification(agent.id, {
        type: 'remittance', title: `Nueva remesa HispaPay ${operator}`, body: `Aceptar envío de ${reservation.amountHTG.toFixed(2)} HTG al +${recipientPhone}.`, referenceId: remittanceId,
      })));
      return NextResponse.json({ success: true, remittance: { id: remittanceId, status: 'pending', operator, recipientPhone, recipientName, senderName, amountHTG: reservation.amountHTG, amountDOP:reservation.amountDOP,totalDOP:reservation.sourceAmount,feePercent:reservation.feePercent,rateDOPToHTG:reservation.rateDOPToHTG,createdAtIso:new Date().toISOString() } });
    }

    let provider: any;
    if (operator === 'MonCash') {
      provider = await moncashRequestCashIn({
        toAccountNumber: recipientPhone,
        amount: reservation.amountHTG,
        content: `${isHispaPay ? 'HispaPay' : 'HispaniolaPay móvil'} - ${recipientName}`,
        baseUrl: config.baseUrl,
        privateKey: config.privateKey,
      });
    } else if (preparedPreview) {
      const confirmation = await executeConfirmCashIn({
        requestId: preparedPreview.requestId,
        txId: String(preparedPreview.txId || ''),
        verifyCode: '1111',
        isConfirm: '1',
        baseUrl: config.baseUrl,
        privateKey: config.privateKey,
      });
      provider = {
        ...confirmation,
        isConfirmed: String(confirmation.resultCode) === '200',
        requestId: preparedPreview.requestId,
        result: {
          ...(confirmation.result || {}),
          txId: String(preparedPreview.txId || confirmation.result?.txId || ''),
          requestId: preparedPreview.requestId,
          receiver: {
            accountNumber: recipientPhone,
            accountName: recipientName,
            accountCurrency: 'HTG',
          },
        },
      };
    } else {
      provider = await executeRequestCashIn({
        toAccountNumber: recipientPhone,
        amount: reservation.amountHTG,
        content: `${isHispaPay ? 'HispaPay' : 'HispaniolaPay móvil'} - ${recipientName}`,
        baseUrl: config.baseUrl,
        privateKey: config.privateKey,
        autoConfirm: true,
        verifyCode: '1111',
      });
    }

    const providerCode = String(provider?.resultCode || '502');
    const accepted = providerCode === '200' || providerCode === '0';
    const txId = String(provider?.result?.txId || provider?.txId || '');
    const requestId = provider?.requestId || provider?.result?.requestId || null;
    const providerMessage = String(provider?.resultMessage || provider?.message || 'Respuesta sin detalle')
      .replace(/bencash/gi, 'proveedor de pagos');

    if (!accepted) {
      const unknownOutcome = providerCode === '502' || providerCode === '504';
      if (unknownOutcome) {
        await remittanceRef.set({
          status: 'review',
          providerCode,
          message: providerMessage,
          requestId,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return NextResponse.json({
          success: false,
          pendingReview: true,
          error: 'No se pudo verificar el resultado con el proveedor de pagos. No repita el envío; soporte revisará la operación.',
          remittanceId,
          requestId,
        }, { status: 202 });
      }

      await adminDb.runTransaction(async (transaction) => {
        const [profileSnapshot, remittanceSnapshot, operationsSnapshot] = await Promise.all([
          transaction.get(profileRef),
          transaction.get(remittanceRef),
          transaction.get(operationsRef),
        ]);
        const current = Number(profileSnapshot.data()?.walletBalance || 0);
        if (remittanceSnapshot.data()?.status === 'processing') {
          if (reservation.accountMode === 'prepaid') transaction.update(profileRef, { walletBalance: roundMoney(current + reservation.sourceAmount), walletUpdatedAt: FieldValue.serverTimestamp() });
          const principal = Number(operationsSnapshot.data()?.principalBalanceDOP ?? operationsSnapshot.data()?.currentOperatingBalanceDOP ?? 0);
          transaction.set(operationsRef, { principalBalanceDOP: roundMoney(principal + reservation.amountDOP), currentOperatingBalanceDOP: roundMoney(principal + reservation.amountDOP), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          if (linkedSubAgentRef) transaction.set(linkedSubAgentRef, reservation.accountMode === 'postpaid' ? { postpaidUsedDOP: FieldValue.increment(-reservation.amountDOP), updatedAtServer: FieldValue.serverTimestamp(), updatedAt: new Date().toISOString() } : { walletBalance: roundMoney(current + reservation.sourceAmount), updatedAtServer: FieldValue.serverTimestamp(), updatedAt: new Date().toISOString() }, { merge: true });
          transaction.set(accountingLedgerRef, { status: 'refunded', refundedAt: FieldValue.serverTimestamp() }, { merge: true });
          transaction.update(remittanceRef, {
            status: 'failed',
            providerCode,
            message: providerMessage,
            refunded: true,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      });

      return NextResponse.json({ success: false, error: providerMessage, providerCode }, { status: 422 });
    }

    const completed = operator === 'MonCash' || provider?.isConfirmed === true;
    const status = completed ? 'completed' : 'pending';
    const apiRecipientName = extractBencashReceiverName(provider);
    const resolvedRecipientName = apiRecipientName || recipientName;
    if (operator === 'NatCash' && apiRecipientName) {
      await rememberVerifiedNatCashHolder(recipientPhone, apiRecipientName).catch((cacheError) => {
        console.warn('[Mobile remittance] No se pudo guardar el titular NatCash:', cacheError);
      });
    }
    await adminDb.runTransaction(async (transaction) => {
      transaction.update(remittanceRef, {
        status,
        txId,
        requestId,
        providerCode,
        message: providerMessage,
        isConfirmed: completed,
        recipientName: resolvedRecipientName,
        recipientNameVerified: Boolean(apiRecipientName),
        providerRecipientName: apiRecipientName || null,
        completedAt: completed ? FieldValue.serverTimestamp() : null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.set(accountingLedgerRef, { status, txId, completedAt: completed ? FieldValue.serverTimestamp() : null }, { merge: true });
      if (reservation.benefitEarnedDOP > 0) {
        transaction.update(profileRef, { benefitAccruedDOP: FieldValue.increment(reservation.benefitEarnedDOP), updatedAt: FieldValue.serverTimestamp() });
        if (linkedSubAgentRef) transaction.set(linkedSubAgentRef, { benefitAccruedDOP: FieldValue.increment(reservation.benefitEarnedDOP), updatedAtServer: FieldValue.serverTimestamp() }, { merge: true });
      }
      const movementRef = profileRef.collection('wallet_movements').doc(remittanceId);
      transaction.set(movementRef, {
        type: operator === 'MonCash' ? 'remittance_moncash' : 'remittance_natcash',
        direction: 'out',
        amount: reservation.sourceAmount,
        currency: reservation.sourceCurrency,
        amountUSD: roundMoney(toUsd(reservation.sourceAmount, reservation.sourceCurrency, effectiveRates)),
        amountDOP: reservation.amountDOP,
        amountHTG: reservation.amountHTG,
        feeUSD: reservation.feeUSD,
        feePercent: reservation.feePercent,
        balanceAfterUSD: reservation.newBalance,
        balanceAfter: reservation.newBalance,
        operator,
        recipientName: resolvedRecipientName,
        recipientPhone,
        txId,
        requestId,
        status,
        createdAt: FieldValue.serverTimestamp(),
      });
    });

    await enqueueRemotePrintJob(identity.uid, {
      kind: 'remittance',
      transactionId: remittanceId,
      title: `${isHispaPay ? 'HispaPay' : 'Remesa'} ${operator}`,
      reference: txId || String(requestId || '') || remittanceId,
      userName: senderName,
      userCode: String(identity.profile?.clientCode || ''),
      provider: operator,
      recipientName: resolvedRecipientName,
      recipientPhone,
      amount: reservation.sourceAmount,
      currency: reservation.sourceCurrency,
      fee: roundMoney(reservation.sourceAmount * reservation.feePercent / 100),
      total: reservation.sourceAmount,
      deliveredAmount: reservation.amountHTG,
      deliveredCurrency: 'HTG',
      status,
    }).catch((printError) => console.error('[Remote print] remittance queue error:', printError));

    if (preparedPreviewRef) {
      await preparedPreviewRef.set({ status: 'completed', completedAt: FieldValue.serverTimestamp() }, { merge: true });
    }

    return NextResponse.json({
      success: true,
      remittance: {
        id: remittanceId,
        status,
        operator,
        recipientName: resolvedRecipientName,
        recipientNameVerified: Boolean(apiRecipientName),
        providerRecipientName: apiRecipientName || undefined,
        recipientPhone,
        amount: reservation.sourceAmount,
        sourceCurrency: reservation.sourceCurrency,
        amountUSD: roundMoney(toUsd(reservation.sourceAmount, reservation.sourceCurrency, effectiveRates)),
        amountDOP: reservation.amountDOP,
        feeUSD: reservation.feeUSD,
        feePercent: reservation.feePercent,
        amountHTG: reservation.amountHTG,
        benefitRatePercent: reservation.benefitRatePercent,
        benefitEarnedDOP: reservation.benefitEarnedDOP,
        txId,
        requestId,
        message: providerMessage,
      },
      walletBalanceUSD: reservation.newBalance,
      walletBalance: reservation.newBalance,
      primaryCurrency: reservation.sourceCurrency,
    });
  } catch (error) {
    if (error instanceof MobileApiError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error('[Mobile remittance] unexpected error:', error);
    if (fundsReserved) {
      await remittanceRef.set({
        status: 'review',
        message: 'Resultado pendiente de revisión por un error interno',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => undefined);
      return NextResponse.json({
        success: false,
        pendingReview: true,
        error: 'La operación quedó en revisión. No repita el envío.',
        remittanceId,
      }, { status: 202 });
    }
    return NextResponse.json({ success: false, error: 'No se pudo procesar la remesa de forma segura' }, { status: 500 });
  }
}
