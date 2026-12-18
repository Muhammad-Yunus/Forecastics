import React from 'react';
import {
  Activity,
  Cpu,
  Database,
  FolderKanban,
  GitBranch,
  Settings,
} from 'lucide-react';
import type { ViewId } from '../types/foresense';

interface AppShellProps {
  activeView: ViewId;
  onNavigate: (view: ViewId) => void;
  breadcrumb: string;
  headerRight?: React.ReactNode;
  statusPillText: string;
  statusHealthy?: boolean;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: ViewId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'canvas', label: 'Pipeline Canvas', icon: GitBranch },
  { id: 'datasources', label: 'Data Sources', icon: Database },
  { id: 'deployment', label: 'Deployment', icon: Cpu },
  { id: 'telemetry', label: 'Telemetry & Logging', icon: Activity },
];

export const AppShell: React.FC<AppShellProps> = ({
  activeView,
  onNavigate,
  breadcrumb,
  headerRight,
  statusPillText,
  statusHealthy = true,
  children,
}) => {
  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#F3F6FA] text-[#0F172A]">
      {/* Top 48px Breadcrumb Header */}
      <header className="h-12 shrink-0 bg-white border-b border-[#E2E8F0] px-4 flex items-center justify-between gap-4 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('projects')}
            className="flex items-center gap-2.5 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A] rounded-md"
            title="Forecastics Home"
          >
            <div className="w-7 h-7 rounded-lg bg-[#15803D] flex items-center justify-center shadow-xs">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 12h3l2.5-7 4 14 3.5-10 2.5 5H22" />
              </svg>
            </div>
            <span className="font-bold text-[15px] tracking-tight text-[#0F172A] whitespace-nowrap">
              Forecastics
            </span>
          </button>

          <span className="text-[#CBD5E1] text-base font-light select-none">/</span>

          <div className="flex items-center gap-1.5 text-[14px] font-medium text-[#334155] truncate">
            <span>{breadcrumb}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {headerRight}
          <div
            className={`hidden sm:flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium border whitespace-nowrap ${
              statusHealthy
                ? 'bg-[#E6F4EA] text-[#107C41] border-[#B7E1C4]'
                : 'bg-[#FFF4CE] text-[#9A6700] border-[#FDE68A]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                statusHealthy ? 'bg-[#107C41]' : 'bg-[#D97706]'
              }`}
            />
            <span className="tabular-nums">{statusPillText}</span>
          </div>
        </div>
      </header>

      {/* Body: 56px Left Icon Rail + Main Viewport */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <aside className="w-14 shrink-0 bg-white border-r border-[#E2E8F0] flex flex-col items-center justify-between py-2.5 z-10">
          <nav className="flex flex-col items-center gap-1.5 w-full px-1.5" aria-label="Primary Navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  title={item.label}
                  aria-label={item.label}
                  className={`relative w-10 h-10 rounded-lg flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A] ${
                    isActive
                      ? 'bg-[#F0FDF4] text-[#15803D]'
                      : 'text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                  }`}
                >
                  {isActive && (
                    <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[#16A34A]" />
                  )}
                  <Icon className="w-[18px] h-[18px]" />
                </button>
              );
            })}
          </nav>

          <div className="flex flex-col items-center w-full px-1.5">
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              title="Infrastructure & Settings"
              aria-label="Settings"
              className={`relative w-10 h-10 rounded-lg flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A] ${
                activeView === 'settings'
                  ? 'bg-[#F0FDF4] text-[#15803D]'
                  : 'text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
              }`}
            >
              {activeView === 'settings' && (
                <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[#16A34A]" />
              )}
              <Settings className="w-[18px] h-[18px]" />
            </button>
          </div>
        </aside>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
          {children}
        </main>
      </div>
    </div>
  );
};
