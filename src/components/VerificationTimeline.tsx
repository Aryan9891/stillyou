'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Info, XCircle } from 'lucide-react';

export interface TimelineItem {
  id: string;
  challengeId: string | null;
  eventType: string;
  verdict: 'passed' | 'failed' | 'needs_human_review' | 'info';
  reason: string;
  evidence: Record<string, unknown> | null;
  createdAt: string;
}

const VERDICT_META: Record<
  TimelineItem['verdict'],
  { label: string; badgeClass: string; Icon: typeof CheckCircle2 }
> = {
  passed: {
    label: 'Passed',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'Failed',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: XCircle,
  },
  needs_human_review: {
    label: 'Needs human review',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    Icon: AlertTriangle,
  },
  info: {
    label: 'Recorded',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    Icon: Info,
  },
};

export function VerificationTimeline({ events }: { events: TimelineItem[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (events.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600">
        No verification events recorded yet.
      </div>
    );
  }

  return (
    <ol className="relative space-y-4 border-l border-slate-200 pl-6" aria-label="Verification timeline">
      {events.map((ev) => {
        const meta = VERDICT_META[ev.verdict] ?? VERDICT_META.info;
        const Icon = meta.Icon;
        const isOpen = Boolean(expanded[ev.id]);

        return (
          <li key={ev.id} className="relative rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
            <span
              className="absolute -left-[31px] top-4 flex h-4 w-4 items-center justify-center rounded-full border border-slate-300 bg-white"
              aria-hidden="true"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
            </span>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${meta.badgeClass}`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {meta.label}
                </span>
                <span className="font-mono text-xs text-slate-500">{ev.eventType}</span>
              </div>
              <time className="font-mono text-xs text-slate-500" dateTime={ev.createdAt}>
                {new Date(ev.createdAt).toLocaleTimeString()}
              </time>
            </div>

            <p className="mt-2 text-sm leading-relaxed text-slate-800">{ev.reason}</p>

            {ev.evidence && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [ev.id]: !prev[ev.id] }))}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 focus:outline-none focus:underline"
                  aria-expanded={isOpen}
                >
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {isOpen ? 'Hide raw evidence' : 'Inspect raw evidence'}
                </button>
                {isOpen && (
                  <pre className="mt-2 overflow-x-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700">
                    {JSON.stringify(ev.evidence, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
