"use client";

import { Fragment, useEffect, useState } from "react";
import { api, Run } from "../lib/api";

type Serie = { id: number; nombre: string; meses: string | null };
type Establecimiento = { id: number; nombre: string; sector: string };
type Par = { idEstablecimiento: number; idSerie: number };
type Datos = { series: Serie[]; establecimientos: Establecimiento[]; pares: Par[] };

const clave = (e: number, s: number) => `${e}-${s}`;
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

export default function EstablecimientoSeriesPanel({ busy, run }: { busy: boolean; run: Run }) {
  const [datos, setDatos] = useState<Datos | null>(null);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    try {
      const d = await api<Datos>("/establecimiento-series");
      setDatos(d); setMarcados(new Set(d.pares.map(p => clave(p.idEstablecimiento, p.idSerie)))); setDirty(false); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo cargar la matriz."); }
  };
  useEffect(() => { void load(); }, []);

  const marcar = (claves: string[], on: boolean) => {
    const next = new Set(marcados);
    claves.forEach(k => { if (on) next.add(k); else next.delete(k); });
    setMarcados(next); setDirty(true);
  };
  const guardar = () => void run(async () => {
    const pares = [...marcados].map(k => { const [idEstablecimiento, idSerie] = k.split("-").map(Number); return { idEstablecimiento, idSerie }; });
    await api("/establecimiento-series", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pares) });
    await load();
  }, "Series por establecimiento guardadas.");

  return <section className="query">
    <h2>Series por establecimiento</h2>
    <p>Qué series envía cada establecimiento. Define lo esperado y lo faltante en la carga de estadísticas de cada sector. Rige en el sitio al publicar la configuración.</p>
    {error && <p className="err" role="alert">{error}</p>}
    {datos && <>
      <div className="matrix"><table>
        <thead><tr><th scope="col">Establecimiento</th>{datos.series.map(s => {
          const claves = datos.establecimientos.map(e => clave(e.id, s.id));
          const todos = claves.every(k => marcados.has(k));
          return <th scope="col" key={s.id}>Serie {s.nombre}<small>{s.meses ? s.meses.split(",").map(m => MESES[Number(m) - 1]).join(" y ") : "todos los meses"}</small><button type="button" className="link" disabled={busy} onClick={() => marcar(claves, !todos)}>{todos ? "ninguno" : "todos"}</button></th>;
        })}</tr></thead>
        <tbody>{datos.establecimientos.map((e, i) => <Fragment key={e.id}>
          {e.sector !== datos.establecimientos[i - 1]?.sector && <tr><th scope="colgroup" colSpan={datos.series.length + 1} className="group">{e.sector}</th></tr>}
          <tr><th scope="row">{e.nombre}</th>{datos.series.map(s => {
            const k = clave(e.id, s.id);
            return <td key={s.id}><input type="checkbox" aria-label={`${e.nombre}, serie ${s.nombre}`} disabled={busy} checked={marcados.has(k)} onChange={ev => marcar([k], ev.target.checked)} /></td>;
          })}</tr>
        </Fragment>)}</tbody>
      </table></div>
      <div className="actions"><button type="button" disabled={busy || !dirty} onClick={guardar}>Guardar</button><button type="button" className="ghost" disabled={busy || !dirty} onClick={() => void load()}>Descartar cambios</button></div>
    </>}
  </section>;
}
