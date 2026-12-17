import Link from "next/link";
import Icon from "@/components/Icon";
import { getT } from "@/lib/lang";
import { HIT_KINDS, MIN_QUERY, normalizeQuery, runSearch } from "@/lib/search";
import { requireAuth } from "@/lib/session";

export const dynamic = "force-dynamic";

const LIMIT = 50;
const TITLE = { host: "search.host", container: "search.container", pod: "search.pod", image: "search.image", network: "search.network", volume: "search.volume" } as const;

export default async function Search({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const session = await requireAuth();
  const t = await getT();
  const q = normalizeQuery((await searchParams).q);
  const res = q.length >= MIN_QUERY ? await runSearch(q, session) : null;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t("search.title")}</h1>
      <form method="get" action="/search" className="flex flex-wrap gap-2" role="search">
        <input id="global-search-page" name="q" defaultValue={q} placeholder={t("search.ph")} maxLength={100} className="input w-64" data-testid="search-input" />
        <button className="btn"><Icon name="funnel" />{t("search.btn")}</button>
      </form>
      {!res && <p className="text-sm text-slate-400">{t("search.short", { n: String(MIN_QUERY) })}</p>}
      {res && res.unreachable.length > 0 && <p className="card border-amber-900 text-sm text-amber-300">{t("search.partial", { hosts: res.unreachable.join(", ") })}</p>}
      {res && res.hits.length === 0 && <p className="card text-sm text-slate-400" data-testid="search-none">{t("search.none", { q })}</p>}
      {res && HIT_KINDS.map((k) => {
        const list = res.hits.filter((h) => h.kind === k);
        if (list.length === 0) return null;
        return (
          <section key={k} className="space-y-2" data-testid={`search-${k}`}>
            <h2 className="text-sm font-semibold text-slate-300">{t(TITLE[k])} <span className="font-normal text-slate-500">({list.length})</span></h2>
            <ul className="card divide-y divide-slate-800 p-0">
              {list.slice(0, LIMIT).map((h, i) => (
                <li key={`${h.href}-${i}`}>
                  <Link href={h.href} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5 transition hover:bg-slate-900">
                    <span className="break-all font-medium text-sky-400">{h.title}</span>
                    {h.kind !== "host" && <span className="text-xs text-slate-400">{h.host}</span>}
                    <span className="break-all text-xs text-slate-500">{h.sub}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {list.length > LIMIT && <p className="text-xs text-slate-500">{t("search.more", { n: String(list.length - LIMIT) })}</p>}
          </section>
        );
      })}
    </div>
  );
}
