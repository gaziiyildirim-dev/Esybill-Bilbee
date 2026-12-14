import type { ReactNode } from "react";
import Link from "next/link";
import { getContext } from "@/lib/auth";
import { can, type Permission } from "@/modules/core/rbac";
import { getT } from "@/i18n/server";
import { LangSwitcher } from "@/i18n/LangSwitcher";
import type { Key } from "@/i18n/dict/de";
import { isEmailVerified } from "@/modules/auth/auth-service";
import { resendVerificationAction } from "@/app/auth-actions";

export const dynamic = "force-dynamic";

const NAV: { href: string; label: Key; perm: Permission }[] = [
  { href: "/", label: "nav.overview", perm: "orders:read" },
  { href: "/agent", label: "nav.agent", perm: "orders:read" },
  { href: "/approvals", label: "nav.approvals", perm: "invoices:issue" },
  { href: "/purchasing", label: "nav.purchasing", perm: "stock:read" },
  { href: "/incidents", label: "nav.incidents", perm: "orders:read" },
  { href: "/orders", label: "nav.orders", perm: "orders:read" },
  { href: "/warehouses", label: "nav.warehouses", perm: "stock:read" },
  { href: "/inventory", label: "nav.inventory", perm: "stock:read" },
  { href: "/pack", label: "nav.pack", perm: "shipping:write" },
  { href: "/customers", label: "nav.customers", perm: "orders:read" },
  { href: "/invoices", label: "nav.invoices", perm: "invoices:read" },
  { href: "/receivables", label: "nav.receivables", perm: "invoices:read" },
  { href: "/recurring", label: "nav.recurring", perm: "invoices:read" },
  { href: "/cashflow", label: "nav.cashflow", perm: "invoices:read" },
  { href: "/inbound", label: "nav.inbound", perm: "inbound:read" },
  { href: "/products", label: "nav.products", perm: "stock:read" },
  { href: "/pricing", label: "nav.pricing", perm: "stock:read" },
  { href: "/margin", label: "nav.margin", perm: "invoices:read" },
  { href: "/rules", label: "nav.rules", perm: "rules:read" },
  { href: "/export", label: "nav.export", perm: "accounting:export" },
  { href: "/settings", label: "nav.settings", perm: "team:manage" },
  { href: "/account", label: "nav.account", perm: "orders:read" },
];

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const ctx = await getContext({ allowMfaGap: true });
  const { t, lang } = await getT();
  const verified = await isEmailVerified(ctx.userId);
  const items = NAV.filter((n) => can(ctx, n.perm) || (n.href === "/" && can(ctx, "invoices:read")));
  return (
    <div className="shell">
      <nav className="side">
        <div className="logo">saas-erp</div>
        {items.map((n) => (
          <Link key={n.href} href={n.href}>{t(n.label)}</Link>
        ))}
        <div className="role">{t("nav.role", { role: t(`role.${ctx.role}` as Key) })}</div>
        <LangSwitcher lang={lang} label={t("lang.label")} />
      </nav>
      <main>
        {!verified && (
          <form action={resendVerificationAction} className="card" role="status" style={{ marginBottom: 12 }}>
            {t("auth.verify.banner")} <button>{t("auth.verify.resend")}</button>
          </form>
        )}
        {children}
      </main>
    </div>
  );
}
