"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import { signOutStaff } from "@/lib/staff-auth/sign-out";

export function StaffLogoutButton({ className = "" }: { className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await signOutStaff();
      window.location.replace("/staff/login");
    } catch {
      setBusy(false);
      setError("登出失敗，請確認網路後再試一次。");
    }
  }

  return (
    <div>
      <button
        type="button"
        disabled={busy}
        onClick={handleLogout}
        className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-border bg-surface px-4 text-[15px] font-semibold text-secondary-text disabled:opacity-60 ${className}`}
      >
        <LogOut className="h-5 w-5" aria-hidden />
        {busy ? "登出中…" : "登出"}
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-center text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
