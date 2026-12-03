"use client";

import { FormEvent, useEffect, useState } from "react";
import { api, Run } from "../lib/api";

type Establecimiento = { id: number; nombre: string; codDeis: string | null; director: string | null; idSector: number; sector: string };
type Sector = { id: number; nombre: string };
const blank = { nombre: "", codDeis: "", director: "", idSector: 0 };

export default function EstablecimientosPanel({ busy, run }: { busy: boolean; run: Run }) {
  const [items, setItems] = useState<Establecimiento[]>([]);
  const [sectores, setSectores] = useState<Sector[]>([]);
  const [selected, setSelected] = useState<Establecimiento | null>(null);
  const [draft, setDraft] = useState(blank);
  const [error, setError] = useState("");
  const load = async () => {
    try { setItems(await api<Establecimiento[]>("/establecimientos")); setSectores(await api<Sector[]>("/sectores")); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudieron cargar los establecimientos."); }
  };
  useEffect(() => { void load(); }, []);

  const choose = (x: Establecimiento | null) => { setSelected(x); setDraft(x ? { nombre: x.nombre, codDeis: x.codDeis ?? "", director: x.director ?? "", idSector: x.idSector } : blank); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api(selected ? `/establecimientos/${selected.id}` : "/establecimientos", { method: selected ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) });
      choose(null); await load();
    }, selected ? "Establecimiento guardado." : "Establecimiento creado. Marca las series que envía en «Series por establecimiento».");
  };
  const remove = (x: Establecimiento) => {
    if (!confirm(`¿Eliminar ${x.nombre}? También se eliminan sus filtros, series y resultados calculados. Esta acción no se puede deshacer.`)) return;
    void run(async () => { await api(`/establecimientos/${x.id}`, { method: "DELETE" }); choose(null); await load(); }, "Establecimiento eliminado.");
  };

  return <section className="workspace">
    <aside className="list">
      <div><h2>Establecimientos</h2><button type="button" onClick={() => choose(null)}>Nuevo</button></div>
      <p>{items.length} registros</p>
      {items.map(x => <button type="button" key={x.id} className={x.id === selected?.id ? "selected" : ""} onClick={() => choose(x)}>{x.nombre}<small>{x.codDeis ?? "sin código"} / {x.sector}</small></button>)}
    </aside>
    <form className="editor" onSubmit={submit}>
      <h2>{selected ? "Editar establecimiento" : "Nuevo establecimiento"}</h2>
      <p>Los cambios rigen en el sitio al publicar la configuración.</p>
      {error && <p className="err" role="alert">{error}</p>}
      <label>Nombre<input required value={draft.nombre} onChange={e => setDraft({ ...draft, nombre: e.target.value })} /></label>
      <label>Código DEIS<input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} title="6 dígitos" value={draft.codDeis} onChange={e => setDraft({ ...draft, codDeis: e.target.value })} /></label>
      <label>Director<input value={draft.director} onChange={e => setDraft({ ...draft, director: e.target.value })} /></label>
      <label>Sector<select required value={draft.idSector || ""} onChange={e => setDraft({ ...draft, idSector: Number(e.target.value) })}><option value="" disabled>Selecciona...</option>{sectores.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select></label>
      <button disabled={busy}>Guardar establecimiento</button>
      {selected && <button type="button" className="danger" disabled={busy} onClick={() => remove(selected)}>Eliminar</button>}
    </form>
  </section>;
}
