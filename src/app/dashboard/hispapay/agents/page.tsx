"use client"

import { useCallback, useEffect, useState } from "react"
import { useAuth } from "@/lib/auth-context"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"

type Order = { id: string; operator: string; recipientPhone: string; recipientName: string; amountHTG: number; status: string; assignedAgentUid?: string; txId?: string }

export default function HispaPayAgents() {
  const { user, userProfile } = useAuth()
  const [orders, setOrders] = useState<Order[]>([])
  const [references, setReferences] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const load = useCallback(async () => {
    if (!user || userProfile?.role !== 'hispapay_agent') return
    try {
      const response = await fetch('/api/hispapay/agents', { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      setOrders(data.orders)
    } catch { setMessage('No se pudo actualizar la bandeja.') }
  }, [user, userProfile?.role])
  useEffect(() => { void load(); const timer = window.setInterval(load, 10000); return () => window.clearInterval(timer) }, [load])
  async function act(id: string, action: 'accept' | 'complete') {
    if (!user || busy) return
    setBusy(true); setMessage('')
    try {
      const response = await fetch('/api/hispapay/agents', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }, body: JSON.stringify({ id, action, reference: references[id] }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      await load()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Operación rechazada'); await load() }
    finally { setBusy(false) }
  }
  if (userProfile?.role !== 'hispapay_agent') return <p>Acceso exclusivo para agentes HispaPay.</p>
  return <div className="mx-auto max-w-3xl space-y-4"><h1 className="text-3xl font-bold">Bandeja HispaPay</h1><Button variant="outline" onClick={load}>Actualizar</Button>{message && <p role="alert">{message}</p>}{!orders.length && <p>No hay remesas disponibles.</p>}{orders.map(order => <Card key={order.id}><CardHeader><CardTitle>{order.operator} · {Number(order.amountHTG).toFixed(2)} HTG</CardTitle></CardHeader><CardContent className="space-y-3"><p>{order.recipientName} · +{order.recipientPhone}</p><p>Estado: {order.status === 'pending' ? 'Por aceptar' : order.status === 'processing' ? 'Asignada a ti' : 'Completada'}</p>{order.status === 'pending' && <Button disabled={busy} onClick={() => act(order.id, 'accept')}>Aceptar transacción</Button>}{order.status === 'processing' && <><Button variant="outline" onClick={() => navigator.clipboard.writeText(order.recipientPhone)}>Copiar número</Button><p>Realiza el envío desde {order.operator} y registra la referencia.</p><Input placeholder="Referencia del envío" value={references[order.id] || ''} onChange={e => setReferences(previous => ({ ...previous, [order.id]: e.target.value }))}/><Button disabled={busy || !references[order.id]?.trim()} onClick={() => act(order.id, 'complete')}>Completar transacción</Button></>}{order.txId && <p>Referencia: {order.txId}</p>}</CardContent></Card>)}</div>
}
