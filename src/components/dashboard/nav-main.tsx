"use client"

import {
  History,
  LayoutDashboard,
  Send,
  Settings,
  ShieldCheck,
  Wallet,
  Calculator,
  Users,
  Smartphone,
  Receipt,
  BarChart3,
  MailCheck,
  PiggyBank,
  Terminal,
  MessageSquare,
  UserCog,
  UserRound,
  UsersRound,
  Zap,
} from "lucide-react"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useAuth } from "@/lib/auth-context"
import { useSidebar } from "@/components/ui/sidebar"
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { useI18n } from "@/lib/i18n/context"
import type { UserProfile } from "@/lib/types"

export function NavMain({ user }: { user: UserProfile }) {
  const { t } = useI18n();
  const { setOpenMobile, isMobile } = useSidebar();
  const role = user.role;
  const {user: firebaseUser}=useAuth();
  const [privateAccess,setPrivateAccess]=useState(false);
  useEffect(()=>{let active=true;setPrivateAccess(false);if(firebaseUser)void firebaseUser.getIdToken().then(token=>fetch('/api/hispapay/pricing',{headers:{Authorization:`Bearer ${token}`},cache:'no-store'})).then(r=>r.json()).then(d=>{if(active)setPrivateAccess(d.enabled===true)}).catch(()=>{});return()=>{active=false}},[firebaseUser]);
  const isAdmin = role === 'admin';
  const canAccessSettings = isAdmin && user.canAccessSettings !== false;
  const canManageAdmins = isAdmin && user.canManageAdmins === true;
  const isOperationsAdmin = isAdmin && user.canAccessSettings === false;

  const menuItems = [
    {
      title: t('sidebar_dashboard'),
      icon: LayoutDashboard,
      url: "/dashboard",
      show: !isOperationsAdmin,
    },
    {
      title: "Mi Billetera & Ahorro",
      icon: PiggyBank,
      url: "/dashboard/wallet",
      show: !isOperationsAdmin,
    },
    {
      title: t('sidebar_haiti_remittances'),
      icon: Smartphone,
      url: "/dashboard/haiti-remittances",
      show: !isOperationsAdmin,
    },
    {
      title: "HispaPay",
      icon: Send,
      url: "/dashboard/hispapay",
      show: !isOperationsAdmin,
    },
    { title: "HispaPay · Envío privado", icon: Send, url: "/dashboard/hispapay/private", show: privateAccess && !isOperationsAdmin },
    { title: "Configuración HispaPay", icon: Settings, url: "/dashboard/hispapay/config", show: canAccessSettings },
    {
      title: "Bandeja HispaPay",
      icon: MessageSquare,
      url: "/dashboard/hispapay/agents",
      show: role === 'hispapay_agent',
    },
    {
      title: "Recargas y servicios",
      icon: Zap,
      url: "/dashboard/recharges",
      show: !isOperationsAdmin,
    },
    {
      title: t('sidebar_send'),
      icon: Send,
      url: "/dashboard/send",
      show: !isOperationsAdmin,
    },
    {
      title: t('sidebar_history'),
      icon: History,
      url: "/dashboard/history",
      show: !isOperationsAdmin,
    },
    {
      title: t('sidebar_payouts'),
      icon: Wallet,
      url: "/dashboard/payouts",
      show: role === 'agent',
    },
    {
      title: t('sidebar_qik_invoices'),
      icon: Receipt,
      url: "/dashboard/facturas-qik",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: "Depósitos Gmail RD",
      icon: MailCheck,
      url: "/dashboard/gmail-deposits",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: t('sidebar_accounting'),
      icon: Calculator,
      url: "/dashboard/accounting",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: t('sidebar_sub_agents'),
      icon: Users,
      url: "/dashboard/sub-agents",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: t('sidebar_benefits_report'),
      icon: BarChart3,
      url: "/dashboard/reports",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: t('sidebar_admin'),
      icon: ShieldCheck,
      url: "/dashboard/admin",
      show: isAdmin,
    },
    {
      title: "API Terceros (B2B)",
      icon: Terminal,
      url: "/dashboard/partners-api",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: "Bandeja WhatsApp",
      icon: MessageSquare,
      url: "/dashboard/whatsapp-inbox",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: "Mi perfil",
      icon: UserRound,
      url: "/dashboard/profile",
      show: true,
    },
    {
      title: "Perfiles de clientes",
      icon: UsersRound,
      url: "/dashboard/client-profiles",
      show: isAdmin && !isOperationsAdmin,
    },
    {
      title: "Administradores",
      icon: UserCog,
      url: "/dashboard/admin-users",
      show: canManageAdmins,
    },
    {
      title: t('sidebar_settings'),
      icon: Settings,
      url: "/dashboard/settings",
      show: canAccessSettings,
    },
  ]

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t('sidebar_main')}</SidebarGroupLabel>
      <SidebarMenu>
        {menuItems.filter(item => item.show).map((item) => (
          <SidebarMenuItem key={item.title}>
            <SidebarMenuButton asChild tooltip={item.title}>
              <Link
                href={item.url}
                onClick={() => {
                  if (isMobile) {
                    setOpenMobile(false);
                  }
                }}
              >
                <item.icon />
                <span>{item.title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  )
}
