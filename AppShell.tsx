import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Building2,
  CreditCard,
  Inbox,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareQuote,
  Plus,
  Settings,
  Ticket,
  Users,
  UserCheck,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import type { AuthUser, Company } from '../types.ts';
import { LanguageToggle } from './LanguageToggle.tsx';
import { LegiwLogo } from './LegiwLogo.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export function AppShell({
  user,
  companies,
  activeCompany,
  onSelectCompany,
  onOpenCreateCompany,
  onLogout,
}: {
  user: AuthUser;
  companies: Company[];
  activeCompany: Company;
  onSelectCompany: (companyId: string) => void;
  onOpenCreateCompany: () => void;
  onLogout: () => Promise<void>;
}) {
  const { t } = useI18n();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { to: '/app/dashboard', label: t.nav.dashboard, icon: LayoutDashboard },
    { to: '/app/inbox', label: t.nav.inbox, icon: Inbox },
    { to: '/app/tickets', label: t.nav.tickets, icon: Ticket },
    { to: '/app/clients', label: t.nav.clients, icon: Users },
    { to: '/app/canned', label: t.nav.canned, icon: MessageSquareQuote },
    { to: '/app/team', label: t.nav.team, icon: UserCheck },
    { to: '/app/billing', label: t.nav.billing, icon: CreditCard },
    { to: '/app/settings', label: t.nav.settings, icon: Settings },
  ];

  const currentNav = navItems.find((item) => location.pathname.startsWith(item.to));

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between">
        <Link
          to="/app/dashboard"
          onClick={() => setMobileOpen(false)}
          className="whitespace-nowrap shrink-0"
        >
          <LegiwLogo label={t.brand} size="sm" />
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label={t.common.close}
          className="lg:hidden p-2 text-slate-500 hover:text-slate-900 rounded-lg"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Company Switcher */}
      <div className="p-4 border-b border-slate-200">
        <label className="block text-xs font-medium text-slate-500 mb-1.5">
          {t.common.workspace}
        </label>
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={activeCompany.id}
              onChange={(e) => onSelectCompany(e.target.value)}
              aria-label={t.common.workspace}
              className="w-full pl-9 pr-3 py-2 text-sm font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-lg truncate focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              onOpenCreateCompany();
            }}
            title={t.nav.newCompany}
            aria-label={t.nav.newCompany}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors shrink-0"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
        <div className="mt-2 text-xs text-slate-500 flex items-center gap-1.5 truncate">
          <span className="capitalize">{activeCompany.plan}</span>
          <span aria-hidden="true">·</span>
          <span>{t.common.role[activeCompany.role]}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">{activeCompany.ticket_prefix}</span>
        </div>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 min-h-[42px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-100 text-[#1D4ED8]'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* Account Footer */}
      <div className="p-4 border-t border-slate-200 space-y-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900 truncate">{user.fullName}</p>
          <p className="text-xs text-slate-500 truncate">{user.email}</p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center gap-2 px-3 py-2 min-h-[40px] rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          <span>{t.nav.logout}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block fixed inset-y-0 left-0 w-[260px] z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-[272px] max-w-[85vw] h-full z-50">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="lg:pl-[260px] flex flex-col min-h-screen">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Menu"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg min-h-[40px] min-w-[40px] flex items-center justify-center"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 truncate hidden sm:inline">{activeCompany.name}</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-medium text-slate-900 truncate">
                {currentNav?.label || t.nav.dashboard}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton />
            <LanguageToggle />
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
