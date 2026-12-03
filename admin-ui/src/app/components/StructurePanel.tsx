"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { api, Run } from "../lib/api";

type Section = { hoja: string; codigo: string; titulo: string; filas: number; prestaciones: number; celdas: number };
type Preview = { version: string; serie: string; formato: string; advertencias: string[]; existente: { fecha: string; prestaciones: number; registros: number; reportes: number } | null; secciones: Section[]; mapa: unknown[]; parametros: string };
type LoadResult = { version: string; serie: string; reemplazada: boolean; hojas: number; secciones: number; prestaciones: number; registrosEliminados: number; reportesEliminados: number; avisos: string[] };
const fmt = (n: number) => n.toLocaleString("es-CL");

export default function StructurePanel({ busy, run }: { busy: boolean; run: Run }) {
  const form = useRef<HTMLFormElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null); const [result, setResult] = useState<LoadResult | null>(null);
  const [accepted, setAccepted] = useState(false);
  // Cualquier cambio en el formulario invalida la extracción: sólo se carga lo que se revisó.
  const reset = () => { setPreview(null); setResult(null); setAccepted(false); };

  const extract = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); reset();
    const body = new FormData(e.currentTarget);
    void run(async () => setPreview(await api<Preview>("/structure/preview", { method: "POST", body })), "Estructura extraída. Aún no se guarda nada.");
  };
  const load = () => {
    if (!preview || !form.current) return;
    const x = preview.existente;
    if (!confirm(!x ? `¿Crear la versión «${preview.version}» de la serie ${preview.serie}?`
      : `La versión «${preview.version}» (serie ${preview.serie}) ya existe y se reemplazará completa.\n`
        + (x.registros ? `Se ELIMINARÁN ${fmt(x.registros)} registros de ${fmt(x.reportes)} reportes; tendrás que volver a importarlos.\n` : "")
        + "Esta acción no se puede deshacer. ¿Continuar?")) return;
    const body = new FormData(form.current); body.set("expectedRecords", String(x?.registros ?? 0));
    void run(async () => { const r = await api<LoadResult>("/structure/load", { method: "POST", body }); reset(); setResult(r); }, "Estructura cargada en la base local.");
  };
  const download = (nombre: string, json: string) => {
    if (!preview) return;
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = `${nombre}_${preview.serie}_${preview.version.replace(/[^\p{L}\p{N}.]+/gu, "_")}.json`; a.click();
    URL.revokeObjectURL(url);
  };
  const total = (key: "prestaciones" | "celdas") => preview?.secciones.reduce((sum, s) => sum + s[key], 0) ?? 0;
  const needsAccept = Boolean(preview?.advertencias.length);

  return <section className="query">
    <h2>Estructura de versiones</h2>
    <p>Extrae hojas, secciones y prestaciones de una versión REM. Primero se revisa el resultado; nada se guarda hasta pulsar «Cargar». Admite el diccionario de códigos (≤2026) y la glosa (2027).</p>
    <form ref={form} className="filters" onSubmit={extract} onChange={reset}>
      <label>Plantilla base (.xlsm)<input type="file" name="base" accept=".xlsm" required disabled={busy} /></label>
      <label>Diccionario (códigos o glosa)<input type="file" name="dictionary" accept=".xlsm,.xlsx,.xls" required disabled={busy} /></label>
      <label>Parámetros (.json, opcional: sin él se detectan las secciones)<input type="file" name="parameters" accept=".json" disabled={busy} /></label>
      <label>Año de la versión<input type="number" name="year" min="2000" max="2100" required disabled={busy} defaultValue={new Date().getFullYear()} /></label>
      <label>Mes de la versión<input type="number" name="month" min="1" max="12" required disabled={busy} defaultValue={1} /></label>
      <button disabled={busy}>Extraer estructura</button>
    </form>

    {preview && <>
      <h3>{preview.version} · Serie {preview.serie}</h3>
      <p>{preview.formato} · {preview.secciones.length} secciones · {fmt(total("prestaciones"))} prestaciones · {fmt(total("celdas"))} celdas de captura</p>
      {preview.existente
        ? <p className="err">Ya existe en la base ({preview.existente.fecha.slice(0, 7)}, {fmt(preview.existente.prestaciones)} prestaciones). Cargar la reemplaza, conserva su fecha y elimina {fmt(preview.existente.registros)} registros de {fmt(preview.existente.reportes)} reportes.</p>
        : <p>Versión nueva: se creará en la base local.</p>}
      {needsAccept && <>
        <details open={preview.advertencias.length <= 10}><summary className="err">{preview.advertencias.length} advertencia(s)</summary><ul>{preview.advertencias.map((a, i) => <li key={i}>{a}</li>)}</ul></details>
        <label className="check"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} />Revisé las advertencias y quiero cargar igualmente</label>
      </>}
      <div className="actions">
        <button type="button" disabled={busy || (needsAccept && !accepted)} onClick={load}>{preview.existente ? "Reemplazar en la base local" : "Cargar en la base local"}</button>
        <button type="button" className="ghost" onClick={() => download("mapa", JSON.stringify(preview.mapa))}>Descargar mapa de coordenadas (JSON)</button>
        <button type="button" className="ghost" onClick={() => download("param", preview.parametros)}>Descargar parámetros usados (JSON)</button>
      </div>
      <details><summary><b>Secciones extraídas</b></summary><div className="reportTable">{preview.secciones.map((s, i) => <article key={i}><div><strong>{s.titulo || s.codigo}</strong><small>{s.codigo} · {s.filas} filas</small></div><div className="actions"><span>{fmt(s.prestaciones)} prestaciones</span><span>{fmt(s.celdas)} celdas</span></div></article>)}</div></details>
    </>}

    {result && <>
      <h3>{result.reemplazada ? "Versión reemplazada" : "Versión creada"}: {result.version} · Serie {result.serie}</h3>
      <p>{result.hojas} hojas · {result.secciones} secciones · {fmt(result.prestaciones)} prestaciones{result.registrosEliminados > 0 && <> · {fmt(result.registrosEliminados)} registros y {fmt(result.reportesEliminados)} reportes eliminados</>}</p>
      {result.avisos.length > 0 && <ul>{result.avisos.map((a, i) => <li key={i} className="err">{a}</li>)}</ul>}
      <p>Siguiente paso: {result.registrosEliminados > 0 && "reimporta los REM de esta versión, "}sube su plantilla base abajo, verifica sus reglas en «Reglas» y publica con «Estructura REM» marcada en Operaciones{result.registrosEliminados > 0 && " (junto con los registros del año)"}.</p>
    </>}
    <TemplatesSection busy={busy} run={run} />
  </section>;
}

type Plantilla = { id: number; serie: string; version: string; fecha: string; archivo: string | null; bytes: number | null; actualizado: string | null };

function TemplatesSection({ busy, run }: { busy: boolean; run: Run }) {
  const [items, setItems] = useState<Plantilla[] | null>(null);
  const load = () => run(async () => setItems(await api<Plantilla[]>("/plantillas")), "Plantillas cargadas.");
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const upload = (p: Plantilla, file: File | undefined) => {
    if (!file) return;
    const body = new FormData(); body.set("file", file);
    void run(async () => { await api(`/plantillas/${p.id}`, { method: "POST", body }); setItems(await api<Plantilla[]>("/plantillas")); },
      `Plantilla de «${p.version}» guardada. Publica con «Estructura REM» marcada para llevarla a producción.`);
  };

  return <>
    <h2>Plantillas base de exportación</h2>
    <p>El .xlsm vacío de cada versión, que se usa al compilar/armar REM. Debe indicar la misma versión en NOMBRE!A9. Se exporta con la plantilla de la versión más reciente que tenga una; viaja a producción con «Estructura REM».</p>
    <div className="reportTable">{items?.map(p => <article key={p.id}>
      <div><strong>Serie {p.serie} · {p.version}</strong><small>{p.fecha} · {p.archivo ? `${p.archivo} · ${fmt(Math.round((p.bytes ?? 0) / 1024))} KB · ${p.actualizado?.slice(0, 10)}` : "sin plantilla"}</small></div>
      <div className="actions"><label>{p.archivo ? "Reemplazar" : "Subir"} .xlsm<input type="file" accept=".xlsm" disabled={busy} onChange={e => { upload(p, e.target.files?.[0]); e.target.value = ""; }} /></label></div>
    </article>)}</div>
  </>;
}
