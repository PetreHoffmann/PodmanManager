import { ImageDelete, ImagePrune } from "@/components/ImageActions";
import { fmt, fmtBytes, fmtShort } from "@/components/ui";
import { fetchAllImages } from "@/lib/agents";
import { errText } from "@/lib/i18n";
import { getT, getLang } from "@/lib/lang";
import { allowedAgentIds } from "@/lib/groups";
import { requireAuth } from "@/lib/session";
import Icon from "@/components/Icon";
import SortTh from "@/components/SortTh";
import SortForm from "@/components/SortForm";
import { sortLabels } from "@/lib/sort-labels";
import { parseSortFor, sortRows, timeOf, type SortValue } from "@/lib/table-sort";

const SORT_KEYS = ["image", "id", "host", "size", "usedBy", "created"] as const;
type SortKey = (typeof SORT_KEYS)[number];

export default async function ImagesTab({ host, q, sort: sortParam, dir }: { host: string; q: string; sort?: string; dir?: string }) {
  const sort = parseSortFor(SORT_KEYS, sortParam, dir);
  const session = await requireAuth();
  const t = await getT();
  const lang = await getLang();
  const admin = session.access === "all";
  const hosts = await fetchAllImages(undefined, allowedAgentIds(session));

  // one row per tag; an image without tag (dangling) is one row
  const filtered = hosts
    .flatMap((h) => (h.result.ok ? h.result.data.map((img) => ({ agent: h.agent, img })) : []))
    .flatMap(({ agent, img }) => (img.tags.length > 0 ? img.tags.map((tag) => ({ agent, img, tag: tag as string | null })) : [{ agent, img, tag: null as string | null }]))
    .filter(({ agent, tag, img }) => (!host || String(agent.id) === host) && (!q || (tag ?? img.id).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (a.tag ?? "~").localeCompare(b.tag ?? "~") || a.agent.hostname.localeCompare(b.agent.hostname));
  const value = ({ agent, img, tag }: (typeof filtered)[number], key: SortKey): SortValue => {
    switch (key) {
      case "image": return tag ?? null;
      case "id": return img.id;
      case "host": return agent.hostname;
      case "size": return img.size;
      case "usedBy": return img.containers;
      case "created": return timeOf(img.createdAt);
    }
  };
  const rows = sortRows(filtered, sort, value);
  const params = { tab: "images", host, q };
  const failed = hosts.filter((h) => !h.result.ok && h.agent.enabled);
  // the prune button acts on what the host filter shows: one host, or every reachable host
  const pruneHosts = hosts.filter((h) => h.result.ok && (!host || String(h.agent.id) === host)).map((h) => ({ id: h.agent.id, name: h.agent.hostname }));
  const label = (tag: string | null, id: string) => tag ?? `<${t("images.dangling")}> ${id.slice(0, 12)}`;
  const blocked = (img: { protected: boolean; containers: number; tags: string[] }) =>
    img.protected ? t("images.protected") : img.containers > 0 && img.tags.length <= 1 ? t("errc.IMAGE_IN_USE") : undefined;
  const cols = [["images.image", "image"], ["cont.id", "id"], ["cont.host", "host"], ["images.size", "size"], ["images.usedBy", "usedBy"], ["cont.created", "created"]] as const;

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap gap-2" method="get">
        <input type="hidden" name="tab" value="images" />
        {sort && <input type="hidden" name="sort" value={sort.key} />}
        {sort && <input type="hidden" name="dir" value={sort.dir} />}
        <select key={host} name="host" defaultValue={host} className="input w-auto">
          <option value="">{t("cont.allHosts")}</option>
          {hosts.map((h) => <option key={h.agent.id} value={h.agent.id}>{h.agent.agent_id} ({h.agent.hostname})</option>)}
        </select>
        <input name="q" defaultValue={q} placeholder={t("images.namePh")} className="input w-48" />
        <button className="btn"><Icon name="funnel" />{t("cont.filter")}</button>
      </form>
      {admin && <ImagePrune hosts={pruneHosts} />}

      {failed.map((h) => (
        <p key={h.agent.id} className="card border-red-900 text-sm text-red-300">
          {t("images.unavailable", { host: h.agent.hostname, msg: h.result.ok ? "" : errText(t, h.result.code, h.result.message) })}
        </p>
      ))}

      <div className="card hidden overflow-x-auto p-0 md:block">
        <table className="w-full min-w-[900px]">
          <thead className="border-b border-slate-800">
            <tr>
              {cols.map(([k, key]) => <SortTh key={k} label={t(k)} sortKey={key} current={sort} base="/resources" params={params} />)}
              {admin && <th className="th">{t("cont.actions")}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {rows.length === 0 && <tr><td className="td text-slate-400" colSpan={admin ? 7 : 6}>{t("images.none")}</td></tr>}
            {rows.map(({ agent, img, tag }) => (
              <tr key={`${agent.id}-${img.id}-${tag ?? ""}`} className="transition hover:bg-slate-900">
                <td className="td max-w-[22rem] break-all font-medium">{label(tag, img.id)}{img.protected && <div className="text-xs font-normal text-amber-300">{t("images.protected")}</div>}</td>
                <td className="td font-mono text-xs">{img.id.slice(0, 12)}</td>
                <td className="td max-w-[11rem] truncate" title={agent.hostname}>{agent.hostname}</td>
                <td className="td whitespace-nowrap tabular-nums">{fmtBytes(img.size, lang)}</td>
                <td className="td tabular-nums">{img.containers > 0 ? img.containers : <span className="text-slate-500">{t("images.noneUsed")}</span>}</td>
                <td className="td whitespace-nowrap text-xs" title={fmt(img.createdAt)}>{fmtShort(img.createdAt)}</td>
                {admin && <td className="td w-px"><ImageDelete agentId={agent.id} imageId={img.id} tag={tag} name={label(tag, img.id)} multiTag={!!tag && img.tags.length > 1} blockedReason={blocked(img)} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-3 md:hidden">
        {rows.length > 1 && <SortForm base="/resources" params={params} current={sort} labels={sortLabels(t)} options={cols.map(([k, key]) => ({ key, label: t(k) }))} />}
        {rows.length === 0 && <p className="card text-sm text-slate-400">{t("images.none")}</p>}
        {rows.map(({ agent, img, tag }) => (
          <div key={`${agent.id}-${img.id}-${tag ?? ""}`} className="card space-y-2">
            <div className="break-all font-medium">{label(tag, img.id)}</div>
            <div className="text-xs text-slate-500">{agent.agent_id} · {img.id.slice(0, 12)} · {fmtBytes(img.size, lang)} · {t("images.usedBy")}: {img.containers}</div>
            {img.protected && <div className="text-xs text-amber-300">{t("images.protected")}</div>}
            {admin && <ImageDelete agentId={agent.id} imageId={img.id} tag={tag} name={label(tag, img.id)} multiTag={!!tag && img.tags.length > 1} blockedReason={blocked(img)} />}
          </div>
        ))}
      </div>
    </div>
  );
}
