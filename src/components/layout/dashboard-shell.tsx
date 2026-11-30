"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  AlertOctagon,
  FolderKanban,
  Menu,
  Radar,
  Rocket,
  Settings,
  X,
} from "lucide-react";
import { ConsoleMotionRoot } from "@/components/shared/console-motion";
import { ThemeToggle } from "@/components/shared/theme-toggle";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: typeof Activity;
}

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Overview", icon: Activity },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/deployments", label: "Deployments", icon: Rocket },
  { href: "/incidents", label: "Incidents", icon: AlertOctagon },
  { href: "/settings", label: "Settings", icon: Settings },
];

interface DashboardShellProps {
  ownerEmail: string;
  openIncidentCount: number;
  children: React.ReactNode;
}

function resolveSectionLabel(pathname: string): string {
  if (pathname === "/dashboard") return "Operations Overview";
  if (pathname.startsWith("/projects")) return "Projects & Monitors";
  if (pathname.startsWith("/deployments")) return "Deployment Intelligence";
  if (pathname.startsWith("/incidents")) return "Incident Response";
  if (pathname.startsWith("/settings")) return "Settings & Operations";
  return "PulseWatch";
}

export function DashboardShell({
  ownerEmail,
  openIncidentCount,
  children,
}: DashboardShellProps) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const isNavActive = (href: string) => {
    if (href === "/dashboard") return pathname === "/dashboard";
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  const sectionLabel = resolveSectionLabel(pathname);

  const renderSidebarNav = (isMobile: boolean) => (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="flex h-14 items-center justify-between border-b border-border px-5">
          <Link
            href="/dashboard"
            onClick={() => setMobileMenuOpen(false)}
            className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 group"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-primary/35 bg-primary/10 text-primary transition-colors group-hover:border-primary/60">
              <Radar className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="font-display text-base font-bold tracking-tight text-foreground">
              PulseWatch
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 p-3.5" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className={cn(
                  "relative flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                )}
              >
                {active ? (
                  <motion.span
                    layoutId={
                      isMobile
                        ? "mobile-sidebar-active"
                        : "desktop-sidebar-active"
                    }
                    transition={{
                      type: "spring",
                      stiffness: 420,
                      damping: 34,
                    }}
                    className="absolute inset-0 rounded-lg border border-primary/30 bg-primary/10 dark:bg-primary/12"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="relative z-10 flex items-center gap-2.5">
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0 transition-colors",
                      active ? "text-primary" : "text-muted-foreground"
                    )}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </span>
                {item.href === "/incidents" && openIncidentCount > 0 ? (
                  <span className="relative z-10 font-mono text-xs font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                    {openIncidentCount}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-border p-3.5 space-y-2.5">
        <div className="px-2.5 py-1">
          <p className="text-xs text-muted-foreground">Operations Console</p>
          <p className="truncate text-xs font-medium text-foreground mt-0.5 font-mono">
            {ownerEmail}
          </p>
        </div>
        <ThemeToggle className="w-full" />
      </div>
    </div>
  );

  return (
    <ConsoleMotionRoot>
      <div className="min-h-screen text-foreground flex">
        {/* Desktop Command Sidebar (256px) */}
        <aside className="hidden lg:block w-64 shrink-0 border-r border-border bg-card/85 backdrop-blur-md sticky top-0 h-screen">
          {renderSidebarNav(false)}
        </aside>

        {/* Mobile Sidebar Drawer */}
        <AnimatePresence>
          {mobileMenuOpen ? (
            <div className="fixed inset-0 z-50 lg:hidden flex">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm"
                onClick={() => setMobileMenuOpen(false)}
              />
              <motion.aside
                initial={{ x: -264 }}
                animate={{ x: 0 }}
                exit={{ x: -264 }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                className="relative z-10 w-64 max-w-[82vw] bg-card border-r border-border h-full shadow-2xl"
              >
                {renderSidebarNav(true)}
              </motion.aside>
            </div>
          ) : null}
        </AnimatePresence>

        {/* Main Command Viewport */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Unified Contextual Top Bar */}
          <header className="flex h-14 items-center justify-between gap-4 border-b border-border bg-card/75 backdrop-blur-md px-4 sm:px-6 lg:px-8 sticky top-0 z-30">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                aria-label="Open navigation menu"
              >
                <Menu className="h-5 w-5" />
              </button>
              <Link
                href="/dashboard"
                className="lg:hidden inline-flex items-center gap-2 font-display text-base font-bold tracking-tight text-foreground whitespace-nowrap shrink-0"
              >
                <Radar className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>PulseWatch</span>
              </Link>
              <span className="hidden lg:inline-block text-xs font-medium text-muted-foreground truncate">
                {sectionLabel}
              </span>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {openIncidentCount > 0 ? (
                <Link
                  href="/incidents"
                  className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline whitespace-nowrap shrink-0 font-mono tabular-nums"
                >
                  {openIncidentCount} active{" "}
                  {openIncidentCount === 1 ? "incident" : "incidents"}
                </Link>
              ) : null}
              <ThemeToggle compact />
            </div>
          </header>

          <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            <motion.div
              key={pathname}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            >
              {children}
            </motion.div>
          </main>
        </div>
      </div>
    </ConsoleMotionRoot>
  );
}
