"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, Download, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ESTADOS, MESES, fechaHora, plural } from "@/lib/entrega";
import { COLUMNAS_REPORTE, textoReporte, type Correccion, type FilaReporte, type ResumenCorreccion } from "@/lib/correccion";
import { Historial, suave, tarjeta } from "../components/EntregaPlanillas";
import TablaCorreccion from "../components/TablaCorreccion";
import InternoGate, { inputStyle, internoDescargar, internoFetch } from "../Interno/InternoGate";

const mensaje = (e: unknown) => e instanceof Error ? e.message : "No se pudo completar la operación.";

/** Correcciones enviadas por los sectores (/EnviarREM/Correcciones), para revisión del departamento. */
export default function CorreccionesSectores() {
  return <details className="mb-6 rounded-xl border p-4" style={tarjeta}>
    <summary className="cursor-pointer text-base font-semibold">Correcciones de los sectores <span className="text-xs font-normal" style={suave}>· todas las pendientes, de cualquier mes (requiere usuario)</span></summary>
    <div className="mt-3"><InternoGate><Lista /></InternoGate></div>
  </details>;
}

function Lista() {
  const [filas, setFilas] = useState<ResumenCorreccion[] | null>(null);
  const [abierta, setAbierta] = useState<Correccion | null>(null);
  const [cargando, setCargando] = useState<number | null>(null);
  const [error, setError] = useState("");

  const cargar = useCallback(async () => {
    setError("");
    try { setFilas(await internoFetch<ResumenCorreccion[]>("correccion")); } catch (e) { setError(mensaje(e)); }
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);

  const alternar = async (id: number) => {
    if (abierta?.id === id) { setAbierta(null); return; }
    setCargando(id); setError("");
    try { setAbierta(await internoFetch<Correccion>(`correccion/${id}`)); } catch (e) { setError(mensaje(e)); }
    setCargando(null);
  };

  const resuelta = (c: Correccion) => { setAbierta(c); void cargar(); };

  return <div className="flex flex-col gap-3 text-sm">
    <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => { setAbierta(null); void cargar(); }}><RotateCcw aria-hidden />Actualizar</Button></div>
    {error && <p role="alert" className="rounded-lg p-3" style={{ background: "var(--error-bg)", color: "var(--error-dark)" }}>{error}</p>}
    {!filas && !error && <p className="flex items-center gap-2" style={suave}><Loader2 size={16} className="animate-spin" aria-hidden />Cargando…</p>}
    {filas?.length === 0 && <p style={suave}>No hay correcciones enviadas.</p>}
    {filas?.some(f => f.estado === "aceptada") && <Reporte lista={filas} />}
    <ul className="flex flex-col gap-2">{(filas ?? []).map(f => {
      const abiertaAqui = abierta?.id === f.id;
      return <li key={f.id} className="rounded-lg border p-3" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <strong className="min-w-28">{MESES[f.mes - 1]} {f.año}</strong>
          <span className="min-w-56 flex-1">{f.sector} · {f.establecimiento} · Serie {f.serie}</span>
          <span className="rounded-full px-3 py-0.5 font-semibold" style={{ background: ESTADOS[f.estado].bg, color: ESTADOS[f.estado].color }}>{ESTADOS[f.estado].label}</span>
          <span style={suave}>{plural(f.celdas, "celda", "celdas")} · {f.enviadaEn ? `enviada el ${fechaHora(f.enviadaEn)}` : ""}</span>
          <Button size="sm" variant={abiertaAqui ? "outline" : "default"} disabled={cargando !== null} aria-expanded={abiertaAqui} onClick={() => void alternar(f.id)}>
            {cargando === f.id && <Loader2 className="animate-spin" aria-hidden />}{abiertaAqui ? "Cerrar" : "Abrir"}
          </Button>
        </div>
        {abiertaAqui && <Revision key={abierta.estado} c={abierta} onResuelta={resuelta} onError={setError} />}
      </li>;
    })}</ul>
  </div>;
}

/** Correcciones aceptadas, una fila por planilla y hoja, para copiar y pegar. Se rearma cada vez que se recarga la lista. */
function Reporte({ lista }: { lista: ResumenCorreccion[] }) {
  const [desde, setDesde] = useState(() => { const h = new Date(); return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, "0")}-01`; });
  const [filas, setFilas] = useState<FilaReporte[] | null>(null);
  const [aviso, setAviso] = useState("");

  useEffect(() => {
    if (!desde) return;
    let vigente = true;
    setFilas(null); setAviso("");
    internoFetch<FilaReporte[]>(`correccion/reporte?desde=${new Date(`${desde}T00:00`).toISOString()}`)
      .then(f => { if (vigente) setFilas(f); }).catch(e => { if (vigente) setAviso(mensaje(e)); });
    return () => { vigente = false; };
  }, [desde, lista]);

  const copiar = async () => {
    try { await navigator.clipboard.writeText(textoReporte(filas!)); setAviso("Copiado."); }
    catch { setAviso("El navegador no permitió copiar: seleccione la tabla y use Ctrl+C."); }
  };

  return <section className="flex flex-col gap-3 rounded-lg border p-4" style={tarjeta}>
    <div className="flex flex-wrap items-center gap-3">
      <h3 className="font-bold">Reporte de correcciones</h3>
      <label className="flex items-center gap-2">Aceptadas desde
        <input type="date" required value={desde} onChange={e => setDesde(e.target.value)} className="rounded-md border px-2 py-1" style={inputStyle} />
      </label>
      <Button size="sm" disabled={!filas?.length} onClick={() => void copiar()}><Copy aria-hidden />Copiar reporte</Button>
      <span style={suave} aria-live="polite">{aviso}</span>
    </div>
    {filas?.length === 0 && <p style={suave}>No hay correcciones aceptadas desde esa fecha.</p>}
    {filas && filas.length > 0 && <div className="max-h-72 overflow-auto"><table className="w-full text-left">
      <thead><tr style={suave}>{COLUMNAS_REPORTE.map(c => <th key={c} className="pr-4 font-normal">{c}</th>)}</tr></thead>
      <tbody>{filas.map((f, i) => <tr key={i} className="align-top">
        <td className="pr-4">{f.mes}</td><td className="pr-4">{f.archivo}</td><td className="whitespace-nowrap pr-4">{f.version}</td>
        <td className="pr-4">{f.hoja}</td><td className="break-all pr-4">{f.celda}</td><td>{f.comentario}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function Revision({ c, onResuelta, onError }: { c: Correccion; onResuelta: (c: Correccion) => void; onError: (t: string) => void }) {
  const [comentario, setComentario] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const resolver = async (accion: "aceptar" | "devolver", pregunta: string) => {
    if (!confirm(pregunta)) return;
    setOcupado(true); onError("");
    try {
      onResuelta(await internoFetch<Correccion>(`correccion/${c.id}/${accion}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ comentario }) }));
    } catch (e) { onError(mensaje(e)); }
    setOcupado(false);
  };

  const prefijo = `${c.codDeis}${c.serie}${String(c.mes).padStart(2, "0")}`;
  const descargar = async (ruta: string, nombre: string) => {
    onError("");
    try { await internoDescargar(`correccion/${c.id}/${ruta}`, `${prefijo}-${nombre}.xlsm`); } catch (e) { onError(mensaje(e)); }
  };
  const sinPlantilla = `No hay plantilla base para la versión ${c.version}: súbala en el panel admin (Estructura).`;

  return <div className="mt-3 flex flex-col gap-3">
    {c.motivo && <p className="whitespace-pre-wrap rounded-lg border p-3" style={tarjeta}><strong>Motivo del sector:</strong> {c.motivo}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" disabled={!c.tieneOriginal} onClick={() => void descargar("archivo", "corregido")}
        title={c.tieneOriginal ? "Archivo que subió el sector por Enviar REM, con estas correcciones aplicadas" : "No está el archivo original (no se envió por Enviar REM o ya se eliminó)"}>
        <Download aria-hidden />Planilla corregida (.xlsm)
      </Button>
      {!c.tieneOriginal && <span style={suave}>Sin archivo original: aplique los cambios en su copia.</span>}
    </div>
    {c.estado === "aceptada" && <div className="flex flex-wrap items-center gap-2">
      <Button disabled={!c.tienePlantilla} onClick={() => void descargar("plantilla", "mes-corregido")}
        title={c.tienePlantilla ? `Plantilla base ${c.version} con todo el mes del establecimiento y la corrección aplicada` : sinPlantilla}>
        <Download aria-hidden />Mes compilado corregido (.xlsm)
      </Button>
      <Button variant="outline" disabled={!c.tienePlantilla} onClick={() => void descargar("plantilla?soloSecciones=true", "secciones-corregidas")}
        title={c.tienePlantilla ? `Plantilla base ${c.version} sólo con las secciones corregidas` : sinPlantilla}>
        <Download aria-hidden />Sólo secciones corregidas (.xlsm)
      </Button>
      {!c.tienePlantilla && <span style={suave}>{sinPlantilla}</span>}
    </div>}

    {c.secciones.map(s => <section key={s.idSeccion} className="flex flex-col gap-2 rounded-lg border p-4" style={tarjeta}>
      <h3 className="font-bold">{s.hoja} · {s.nombre}</h3>
      <table className="w-fit text-left">
        <thead><tr style={suave}><th className="pr-4 font-normal">Celda</th><th className="pr-4 font-normal">Prestación</th><th className="pr-4 text-right font-normal">Antes</th><th className="text-right font-normal">Después</th></tr></thead>
        <tbody>{Object.entries(s.cambios).map(([celda, [antes, despues]]) => <tr key={celda}>
          <td className="pr-4 font-mono">{celda}</td><td className="pr-4">{s.etiquetas[celda]}</td>
          <td className="pr-4 text-right tabular-nums">{antes}</td><td className="text-right font-semibold tabular-nums">{despues}</td>
        </tr>)}</tbody>
      </table>
      <details><summary className="cursor-pointer" style={suave}>Ver la sección completa</summary><div className="mt-2"><TablaCorreccion seccion={s} /></div></details>
    </section>)}

    {c.estado === "enviada" && <div className="flex flex-col gap-3 rounded-lg border p-4" style={tarjeta}>
      <label className="flex flex-col gap-1 font-semibold">Comentario para el sector (obligatorio para devolver)
        <textarea rows={2} maxLength={2000} value={comentario} onChange={e => setComentario(e.target.value)} className="rounded-md border px-3 py-2 font-normal" style={inputStyle} />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={ocupado || !comentario.trim()} onClick={() => void resolver("devolver", `¿Devolver la corrección de ${c.sector}? El sector podrá modificarla.`)}><Undo2 aria-hidden />Devolver</Button>
        <Button disabled={ocupado} onClick={() => void resolver("aceptar", `¿Aceptar la corrección de ${c.establecimiento}, Serie ${c.serie}, ${MESES[c.mes - 1]} ${c.año}?`)}><CheckCircle2 aria-hidden />Aceptar</Button>
      </div>
    </div>}
    {c.estado === "devuelta" && <p style={suave}>Devuelta: el sector la está revisando.</p>}
    <Historial eventos={c.eventos} />
  </div>;
}
