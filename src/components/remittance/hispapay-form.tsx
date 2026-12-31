"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowRight, Loader2, Send, Smartphone } from "lucide-react"
import { useAuth } from "@/lib/auth-context"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { formatHaitiPhoneNumber } from "@/lib/bencash/utils"
import { downloadRemittanceReceipt58mm } from "@/lib/remittance/thermal-receipt-58mm"

const money = (value: number) => value.toLocaleString("es-DO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function HispaPayForm({ privateMode = false }: { privateMode?: boolean }) {
  const { user } = useAuth()
  const [operator, setOperator] = useState<"NatCash" | "MonCash">("NatCash")
  const [senderName, setSenderName] = useState("")
  const [recipientName, setRecipientName] = useState("")
  const [phone, setPhone] = useState("")
  const [amount, setAmount] = useState("")
  const [pricing, setPricing] = useState<{rate:number;legacyRate?:number;fee:number;enabled:boolean;unlimited?:boolean;balanceDOP?:number}|null>(null)
  useEffect(()=>{if(!user)return; let active=true; void user.getIdToken().then(token=>fetch('/api/hispapay/pricing',{headers:{Authorization:`Bearer ${token}`},cache:'no-store'})).then(r=>{if(!r.ok)throw new Error();return r.json()}).then(p=>{if(active)setPricing(p)}).catch(()=>{if(active)setPricing({rate:2,fee:10,enabled:false})});return()=>{active=false}},[user])
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(false)
  const [message, setMessage] = useState("")
  const [result, setResult] = useState<{ status: string; id: string; txId?: string; amountDOP?:number;totalDOP?:number;amountHTG?:number;feePercent?:number;createdAtIso?:string } | null>(null)
  const attempt = useRef<{ key: string; payload: string } | null>(null)
  const inFlight = useRef(false)
  const dop = Math.round(Number(amount) * 100) / 100
  const rate = privateMode ? pricing?.rate ?? 1.9 : pricing?.legacyRate ?? 2
  const fee = privateMode ? pricing?.fee ?? 10 : 10
  const commission = Math.round(dop * fee) / 100
  const total = Math.round((dop + (privateMode ? commission : 0))*100)/100
  const receive = Math.round(dop * rate * (privateMode ? 1 : 0.9) * 100) / 100
  const normalizedPhone = formatHaitiPhoneNumber(phone)
  const receiptDOP = result?.amountDOP ?? dop
  const receiptHTG = result?.amountHTG ?? receive
  const receiptFee = result?.feePercent ?? fee
  const receiptTotal = result?.totalDOP ?? total
  const receiptMessage = result ? `HispaPay: ${result.status === 'completed' ? 'Remesa completada' : 'Solicitud registrada, pendiente de envío'}. Canal: ${operator}. Remitente: ${senderName}. Destinatario: ${recipientName}, +${normalizedPhone}. Envía RD$${money(receiptDOP)}. Recibe ${money(receiptHTG)} HTG. Comisión ${receiptFee}%. Total RD$${money(receiptTotal)}. Referencia: ${result.txId || result.id}. www.hispaniolapay.com` : ''
  async function receipt(){if(!result)return;try{await downloadRemittanceReceipt58mm({id:result.id,requestId:'',txId:result.txId||result.id,operator,toAccountNumber:normalizedPhone,recipientName,senderName,amountUSD:0,amountSent:receiptDOP,sourceCurrency:'DOP',feeAmount:Math.round(receiptDOP*receiptFee)/100,amountHTG:receiptHTG,feeHTG:0,totalAmountHTG:receiptHTG,content:'HispaPay',status:result.status==='completed'?'confirmed':'pending',createdAt:result.createdAtIso||new Date().toISOString(),timestamp:Date.now()},undefined,receiptTotal)}catch{setMessage('No se pudo generar el recibo')}}
  const valid = Boolean(user && pricing && senderName.trim().length >= 3 && recipientName.trim().length >= 3 && /^509\d{8}$/.test(normalizedPhone) && Number.isFinite(dop) && dop > 0 && dop <= 500000)

  async function submit() {
    if (!valid || !user || inFlight.current || result) return
    const payload = JSON.stringify({ operator, senderName: senderName.trim(), recipientName: recipientName.trim(), recipientPhone: normalizedPhone, amount: dop, expectedTotalDOP:total, expectedAmountHTG:receive })
    if (!attempt.current || attempt.current.payload !== payload) attempt.current = { key: crypto.randomUUID(), payload }
    inFlight.current = true
    setBusy(true)
    setMessage("")
    try {
      const response = await fetch(privateMode ? "/api/hispapay/private-remittances" : "/api/hispapay/remittances", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ ...JSON.parse(payload), idempotencyKey: attempt.current.key }),
      })
      const data = await response.json()
      if (data.pendingReview || data.remittance?.status === "review" || data.remittance?.status === "processing") {
        setResult({ status: "review", id: data.remittanceId || data.remittance?.id || attempt.current.key })
        setMessage("La operación requiere revisión. Consulta su estado antes de iniciar otra remesa.")
      } else if (response.ok && data.success && data.remittance) {
        setResult(data.remittance)
        if (!data.duplicate) setPricing(p=>p&&!p.unlimited?{...p,balanceDOP:Math.max(0,(p.balanceDOP||0)-total)}:p)
      } else {
        setMessage(data.error || "No se pudo procesar el envío. Revisa el estado de la operación.")
        if (data.providerCode || data.remittance?.status === "failed") setResult({ status: "failed", id: data.remittance?.id || attempt.current.key })
      }
    } catch {
      setMessage("No se pudo verificar la respuesta. Mantén estos datos y vuelve a consultar la misma operación.")
    } finally { setBusy(false); inFlight.current = false }
  }

  if(privateMode && !pricing?.enabled) return <p>{pricing ? 'Acceso restringido. Solicita autorización al administrador.' : 'Verificando acceso…'}</p>
  return <div className="mx-auto max-w-3xl space-y-5 pb-12">
    <div><h1 className="text-3xl font-black">HispaPay</h1><p className="text-muted-foreground">Envía desde República Dominicana a billeteras de Haití.</p></div>
    <div className="rounded-xl border bg-emerald-500/10 p-4"><p className="text-sm">Saldo disponible HispaPay</p><p className="text-2xl font-bold">{pricing?.unlimited ? 'Ilimitado' : `RD$${money(pricing?.balanceDOP || 0)}`}</p></div>
    <Card><CardHeader><CardTitle>Canal de envío</CardTitle></CardHeader><CardContent className="grid grid-cols-2 gap-3">
      {(["NatCash", "MonCash"] as const).map(channel => <button key={channel} type="button" disabled={busy || review} onClick={() => setOperator(channel)} aria-pressed={operator === channel} className={`flex items-center gap-3 rounded-xl border-2 p-4 text-left ${operator === channel ? channel === "NatCash" ? "border-blue-600 bg-blue-500/10" : "border-red-700 bg-red-500/10" : "border-border"}`}><Smartphone className={channel === "NatCash" ? "text-blue-600" : "text-red-700"}/><span className="font-bold">{channel}</span></button>)}
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Datos del envío</CardTitle></CardHeader><CardContent className="space-y-4">
      <fieldset disabled={busy || review} className="space-y-4">
        <div><Label htmlFor="hp-client">Nombre del cliente (remitente)</Label><Input id="hp-client" value={senderName} onChange={e => setSenderName(e.target.value)} maxLength={100}/></div>
        <div><Label htmlFor="hp-phone">Número del destinatario en Haití (+509)</Label><Input id="hp-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="8 dígitos o 509 + número"/></div>
        <div><Label htmlFor="hp-recipient">Nombre del destinatario</Label><Input id="hp-recipient" value={recipientName} onChange={e => setRecipientName(e.target.value)} maxLength={100}/></div>
        {!privateMode && <div><Label htmlFor="hp-amount">Monto a enviar (RD$)</Label><Input id="hp-amount" type="number" min="0.01" max="500000" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="100.00"/></div>}
      </fieldset>
      {privateMode ? <div className="overflow-hidden rounded-xl border-2 border-primary/20">
        <table className="w-full table-fixed text-lg font-bold tabular-nums">
          <tbody className="divide-y divide-border">
            <tr><th scope="row" className="px-4 py-4 text-left"><Label htmlFor="hp-amount" className="text-lg font-bold">ENVIAR</Label></th><td className="p-3"><div className="flex items-center gap-2"><span className="text-sm text-muted-foreground">RD$</span><Input id="hp-amount" aria-label="Monto a enviar en pesos dominicanos" type="number" inputMode="decimal" min="0.01" max="500000" step="0.01" value={amount} disabled={busy || review} onChange={e=>setAmount(e.target.value)} placeholder="0.00" className="h-12 border-2 border-primary/40 text-right text-xl font-bold"/></div></td></tr>
            <tr><th scope="row" className="px-4 py-4 text-left">RECIBE</th><td className="px-4 py-4 text-right text-emerald-600" aria-live="polite">{money(receive > 0 ? receive : 0)} <span className="text-sm">HTG</span></td></tr>
            <tr><th scope="row" className="px-4 py-4 text-left">COMISIÓN</th><td className="px-4 py-4 text-right">{fee}%</td></tr>
            <tr className="bg-primary/10"><th scope="row" className="px-4 py-5 text-left">PAGAR</th><td className="px-4 py-5 text-right text-xl font-black" aria-live="polite">RD${money(total > 0 ? total : 0)}</td></tr>
          </tbody>
        </table>
      </div> : <div className="rounded-xl border bg-muted/30 p-4 space-y-2"><div className="flex justify-between text-sm"><span>Tasa</span><span>RD$1 = {rate.toFixed(2)} HTG</span></div><div className="flex justify-between text-sm"><span>Comisión ({fee}%)</span><span>RD${money(dop > 0 ? commission : 0)}</span></div><div className="flex items-center justify-between border-t pt-3 font-bold"><span>Recibe</span><span className="text-2xl text-emerald-600">{money(receive > 0 ? receive : 0)} HTG</span></div></div>}
      {!review && <Button className="w-full" disabled={!valid} onClick={() => { setMessage(""); setReview(true) }}>Revisar envío <ArrowRight className="ml-2 h-4 w-4"/></Button>}
      {review && !result && <div className="space-y-3 rounded-xl border p-4"><p className="font-bold">Confirmar {operator}</p><p className="text-sm">{recipientName} · +{normalizedPhone} · RD${money(dop)} → {money(receive)} HTG</p><Button className="w-full" disabled={busy} onClick={submit}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Send className="mr-2 h-4 w-4"/>}{attempt.current ? "Consultar o confirmar operación" : "Confirmar envío"}</Button>{!attempt.current && <Button variant="outline" className="w-full" onClick={() => setReview(false)}>Editar datos</Button>}</div>}
      {message && <p role="alert" className="rounded-lg border p-3 text-sm">{message}</p>}
      {result && ['pending','completed'].includes(result.status) && <div className="space-y-3 rounded-xl border p-4"><p className="text-sm">{receiptMessage}</p><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={receipt}>Descargar recibo PDF 58 mm</Button><Button variant="outline" onClick={()=>navigator.clipboard.writeText(receiptMessage).catch(()=>setMessage('No se pudo copiar'))}>Copiar mensaje</Button><Button asChild variant="outline"><a href={`https://wa.me/?text=${encodeURIComponent(receiptMessage)}`} target="_blank" rel="noopener noreferrer">Compartir WhatsApp</a></Button></div></div>}
      {result && <div className="space-y-3 rounded-xl border p-4"><p className="font-bold">{result.status === "completed" ? "Envío confirmado" : result.status === "pending" ? "Envío pendiente de confirmación" : result.status === "failed" ? "Envío rechazado" : "Envío en revisión"}</p><p className="break-all text-xs text-muted-foreground">Referencia: {result.txId || result.id}</p>{["pending", "completed", "failed"].includes(result.status) && <Button variant="outline" onClick={() => { attempt.current = null; setResult(null); setReview(false); setMessage(""); setAmount(""); setPhone(""); setRecipientName(""); setSenderName("") }}>Nueva remesa</Button>}</div>}
    </CardContent></Card>
  </div>
}

