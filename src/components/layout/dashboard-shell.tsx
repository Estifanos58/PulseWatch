"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  AlertOctagon,
  ChevronRight,
  FolderKanban,
  Menu,
  Moon,
  Radar,
  Rocket,
  Settings,
  X,
} from "lucide-react";
import {
  CONSOLE_EASE,
  ConsoleMotionRoot,
  ConsolePageMotion,
} from "@/components/shared/console-motion";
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
  { href: "/scheduling", label: "Scheduling", icon: Moon },
  { href: "/incidents", label: "Incidents", icon: AlertOctagon },
  { href: "/settings", label: "Settings", icon: Settings },
];

interface DashboardShellProps {
  ownerEmail: string;
  openIncidentCount: number;
  children: React.ReactNode;
}

function resolveSectionLabel(pathname: string): string {
  if (pathname === "/dashboard") return "Overview";
  if (pathname.startsWith("/projects")) return "Projects";
  if (pathname.startsWith("/deployments")) return "Deployments";
  if (pathname.startsWith("/scheduling")) return "Service Scheduling";
  if (pathname.startsWith("/incidents")) return "Incidents";
  if (pathname.startsWith("/settings")) return "Settings";
  return "Overview";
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
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-muted text-foreground transition-colors group-hover:border-foreground/30">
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

        <nav className="space-y-0.5 p-3" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className={cn(
                  "relative flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 whitespace-nowrap",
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
                      stiffness: 460,
                      damping: 36,
                    }}
                    className="absolute inset-0 rounded-lg bg-muted border border-border"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="relative z-10 flex items-center gap-2.5">
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0 transition-colors",
                      active ? "text-foreground" : "text-muted-foreground"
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

      <div className="border-t border-border p-3 space-y-2.5">
        <div className="px-2.5 py-1">
          <p className="text-[11px] text-muted-foreground">Owner Account</p>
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
        {/* Desktop Workspace Sidebar (248px) */}
        <aside className="hidden lg:block w-[248px] shrink-0 border-r border-border bg-card sticky top-0 h-screen">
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
                transition={{ duration: 0.16, ease: CONSOLE_EASE }}
                className="fixed inset-0 bg-black/60 backdrop-blur-sm"
                onClick={() => setMobileMenuOpen(false)}
              />
              <motion.aside
                initial={{ x: -256 }}
                animate={{ x: 0 }}
                exit={{ x: -256 }}
                transition={{ duration: 0.2, ease: CONSOLE_EASE }}
                className="relative z-10 w-[248px] max-w-[82vw] bg-card border-r border-border h-full shadow-2xl"
              >
                {renderSidebarNav(true)}
              </motion.aside>
            </div>
          ) : null}
        </AnimatePresence>

        {/* Main Workspace Viewport */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Top Breadcrumb Bar */}
          <header className="flex h-14 items-center justify-between gap-8 border-b border-border bg-background/85 backdrop-blur-md px-4 sm:px-6 lg:px-10 sticky top-0 z-30">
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
                <Radar className="h-4 w-4 text-foreground" aria-hidden="true" />
                <span>PulseWatch</span>
              </Link>
              <nav
                aria-label="Workspace breadcrumb"
                className="hidden lg:flex items-center gap-2 text-xs text-muted-foreground whitespace-nowrap shrink-0"
              >
                <Link
                  href="/dashboard"
                  className="hover:text-foreground transition-colors"
                >
                  PulseWatch
                </Link>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="font-medium text-foreground">
                  {sectionLabel}
                </span>
              </nav>
            </div>

            <div className="flex items-center gap-4 shrink-0">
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

          <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-8 sm:py-10">
            <ConsolePageMotion routeKey={pathname}>
              {children}
            </ConsolePageMotion>
          </main>
        </div>
      </div>
    </ConsoleMotionRoot>
  );
}
