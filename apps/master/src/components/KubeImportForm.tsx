"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { importKubeAction, type KubeImportOutcome } from "@/app/actions";
import { useT } from "./I18nProvider";
import Icon from "./Icon";

const MAX_BYTES = 128 * 1024;

/** Form for importing Kubernetes YAML as pods on one host (administrators only). The agent reads and checks the text. */
export default function KubeImportForm({ hosts }: { hosts: { id: number; label: string }[] }) {
  const t = useT();
  const [pending, start] = useTransition();
  const [agentId, setAgentId] = useState(hosts[0]?.id ?? 0);
  const [yaml, setYaml] = useState("");
  const [result, setResult] = useState<KubeImportOutcome | null>(null);
  const [fileError, setFileError] = useState("");
  const file = useRef<HTMLInputElement>(null);

  const load = async (f: File | undefined) => {
    setFileError("");
    if (!f) return;
    if (f.size > MAX_BYTES) return setFileError(t("kube.tooBig"));
    setYaml(await f.text());
    setResult(null);
    if (file.current) file.current.value = "";
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setResult(null);
    start(async () => {
      try { setResult(await importKubeAction(agentId, yaml)); } catch (err) { setResult({ ok: false, message: err instanceof Error ? err.message : "error" }); }
    });
  };

  return (
    <form onSubmit={submit} className="card max-w-3xl space-y-4" aria-busy={pending} data-testid="kube-import">
      <p className="text-xs text-slate-400">{t("kube.intro")}</p>
      <label className="block text-sm">{t("cr.host")}
        <select value={agentId} onChange={(e) => setAgentId(Number(e.target.value))} className="input mt-1 max-w-md" name="host">
          {hosts.map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}
        </select>
      </label>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="kube-yaml" className="text-sm">{t("kube.yaml")}</label>
          <button type="button" className="btn !px-2.5 !py-1 text-xs" onClick={() => file.current?.click()}><Icon name="arrow-circle-up" />{t("kube.file")}</button>
          <input ref={file} type="file" accept=".yaml,.yml,.json,text/yaml,text/plain" className="hidden" onChange={(e) => void load(e.target.files?.[0])} aria-label={t("kube.file")} />
        </div>
        <textarea id="kube-yaml" value={yaml} onChange={(e) => { setYaml(e.target.value); setResult(null); }} spellCheck={false} rows={18} className="input w-full font-mono text-xs" placeholder={"apiVersion: v1\nkind: Pod\nmetadata:\n  name: app\nspec:\n  containers:\n  - name: web\n    image: docker.io/library/nginx:1.27"} name="yaml" />
        {fileError && <p className="text-xs text-red-400" role="alert">{fileError}</p>}
      </div>
      <p className="text-xs text-slate-500">{t("kube.limits")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-primary" disabled={pending || yaml.trim() === ""} data-testid="kube-submit">{pending ? t("kube.working") : t("kube.submit")}</button>
        {pending && <span className="text-xs text-slate-400">{t("kube.hint")}</span>}
      </div>
      {result && !result.ok && <p className="text-sm text-red-300" role="alert" data-testid="kube-error">{result.message}</p>}
      {result?.ok && (
        <div className="space-y-1 text-sm text-emerald-300" role="status" data-testid="kube-done">
          <p>{t("kube.done", { n: String(result.pods.length), names: result.pods.map((p) => p.name).join(", ") })}</p>
          <Link href="/pods" className="text-sky-400 hover:underline">{t("crp.open")}</Link>
        </div>
      )}
    </form>
  );
}
