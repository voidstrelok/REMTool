"use client";

import { FormEvent, useState } from "react";
import { api, Run } from "../lib/api";

type Hoja = { hoja: string; estado: string; cambios: number };
type Cambio = { hoja: string; celda: string; antes?: string; despues?: string };
type Resultado = { total: number; truncado: boolean; hojas: Hoja[]; cambios: Cambio[] };

export default function CompareRemPanel({ busy, run }: { busy: boolean; run: Run }) {
  const [a, setA] = useState<File | null>(null); const [b, setB] = useState<File | null>(null);
  const [res, setRes] = useState<Resultado | null>(null); const [hoja, setHoja] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault(); if (!a || !b) return;
    void run(async () => {
      const body = new FormData(); body.append("files", a); body.append("files", b);
      setRes(await api<Resultado>("/rem/compare", { method: "POST", body })); setHoja("");
    }, "Comparación finalizada.");
  };
  const visibles = res?.cambios.filter(c => !hoja || c.hoja === hoja) ?? [];
  return <section className="query">
    <h2>Comparar REM</h2>
    <p>Compara dos archivos .xlsm celda a celda. En celdas con fórmula se compara la fórmula; en el resto, el valor.</p>
    <form className="filters" onSubmit={submit}>
      <label>Archivo A (antes)<input type="file" accept=".xlsm" required onChange={e => setA(e.target.files?.[0] ?? null)} /></label>
      <label>Archivo B (después)<input type="file" accept=".xlsm" required onChange={e => setB(e.target.files?.[0] ?? null)} /></label>
      <button type="submit" disabled={busy || !a || !b}>Comparar</button>
    </form>
    {res && <>
      <h3>{res.total.toLocaleString("es-CL")} celdas distintas{res.truncado && ` (se muestran las primeras ${res.cambios.length.toLocaleString("es-CL")})`}</h3>
      <div className="reportTable">{res.hojas.filter(h => h.estado !== "igual").map(h => <article key={h.hoja}><div><strong>{h.hoja}</strong><small>{h.estado}</small></div><div className="actions"><span>{h.cambios} cambios</span>{h.cambios > 0 && <button type="button" className="ghost" onClick={() => setHoja(hoja === h.hoja ? "" : h.hoja)}>{hoja === h.hoja ? "Ver todas" : "Ver"}</button>}</div></article>)}</div>
      {visibles.length > 0 && <div className="matrix"><table><thead><tr><th>Hoja</th><th>Celda</th><th>A</th><th>B</th></tr></thead><tbody>{visibles.map(c => <tr key={`${c.hoja}!${c.celda}`}><td>{c.hoja}</td><td>{c.celda}</td><td>{c.antes ?? "—"}</td><td>{c.despues ?? "—"}</td></tr>)}</tbody></table></div>}
    </>}
  </section>;
}
