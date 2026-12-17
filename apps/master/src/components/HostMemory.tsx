"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

const KEY = "pm.host";

/**
 * Remembers the host filter of the container, pod and resource lists for this browser tab (sessionStorage:
 * gone when the tab or browser is closed). An address with a host wins and is stored; "all hosts" clears it;
 * an address without one gets the remembered host back (only if the host is still in the list).
 */
export default function HostMemory() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  useEffect(() => {
    try {
      const cur = sp.get("host");
      if (cur !== null) {
        if (cur) sessionStorage.setItem(KEY, cur);
        else sessionStorage.removeItem(KEY);
        return;
      }
      const saved = sessionStorage.getItem(KEY);
      if (!saved) return;
      const select = document.querySelector<HTMLSelectElement>('select[name="host"]');
      if (!select || ![...select.options].some((o) => o.value === saved)) {
        sessionStorage.removeItem(KEY);
        return;
      }
      const next = new URLSearchParams(sp.toString());
      next.set("host", saved);
      router.replace(`${path}?${next.toString()}`);
    } catch { /* storage not available: the filter is simply not remembered */ }
  }, [sp, path, router]);
  return null;
}
