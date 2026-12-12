import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';

export function Navbar() {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2 rounded"
        >
          <ShieldCheck className="h-5 w-5 text-slate-900" aria-hidden="true" />
          <span className="text-base font-semibold tracking-tight">StillYou</span>
        </Link>
        <nav aria-label="Primary" className="flex items-center gap-5 text-sm font-medium text-slate-600">
          <Link href="/" className="hover:text-slate-900 focus:outline-none focus:underline">
            Recruiter Console
          </Link>
          <Link href="/verify" className="hover:text-slate-900 focus:outline-none focus:underline">
            Verify Receipt
          </Link>
          <Link href="/threat-model" className="hover:text-slate-900 focus:outline-none focus:underline">
            Threat Model &amp; Privacy
          </Link>
        </nav>
      </div>
    </header>
  );
}
