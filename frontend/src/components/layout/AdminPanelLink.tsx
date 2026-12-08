"use client";

import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { useAuth } from "@/lib/auth/AuthProvider";

export interface AdminPanelLinkProps {
  // "bar": header row; "menu": mobile menu sheet; "nav": the account page's nav.
  variant: "bar" | "menu" | "nav";
  onNavigate?: () => void;
  className?: string;
}

const CLASSES: Record<AdminPanelLinkProps["variant"], string> = {
  // Below 1024px the menu sheet carries it, so the crowded header row does not.
  bar: "hidden h-11 items-center justify-center gap-2 rounded-control border border-outline/30 px-4 text-on-surface-variant transition-colors duration-200 hover:bg-surface-container hover:text-primary desktop:inline-flex",
  menu: "flex min-h-13 w-full items-center justify-center gap-2 rounded-control border border-primary px-6 font-label text-label-caps uppercase text-primary transition-colors duration-200 hover:bg-surface-container",
  nav: "",
};

// Shown only to a signed-in administrator; a convenience, not a boundary:
// every /admin route and /api/v1/admin/* call is guarded on its own (ADR-017).
export function AdminPanelLink({ variant, onNavigate, className = "" }: AdminPanelLinkProps) {
  const { user } = useAuth();
  if (user?.role !== "admin") {
    return null;
  }

  if (variant === "bar") {
    return (
      <Link href="/admin" className={CLASSES.bar}>
        <Icon name="settings" className="h-5 w-5" />
        <span className="font-label text-label-caps uppercase">Admin panel</span>
      </Link>
    );
  }

  return (
    <Link href="/admin" onClick={onNavigate} className={`${CLASSES[variant]} ${className}`.trim()}>
      <Icon name="settings" className="h-5 w-5" />
      Admin panel
    </Link>
  );
}
