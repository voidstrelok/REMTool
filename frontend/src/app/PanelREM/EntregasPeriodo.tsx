"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ESTADOS, MESES, agrupar, claveFaltante, fechaHora, type Entrega, type ResumenEntrega } from "@/lib/entrega";
import { FilaPlanillas, Historial, suave, tarjeta } from "../components/EntregaPlanillas";
import InternoGate, { inputStyle, internoDescargar, internoFetch } from "../Interno/InternoGate";

type Props = { mes: number; año: number; sector: string; onAbiertas: (entregas: Entrega[]) => void };
type Borrador = { comentario: string; obs: Record<number, string> };

const mensaje = (e: unknown) => e instanceof Error ? e.message : "No se pudo completar la operación.";
const sinBorrador: Borrador = { comentario: "", obs: {} };

/** Entregas de los sectores dentro del Panel REM. El resto del panel es público; esto pide la cuenta del departamento. */
export default function EntregasPeriodo(props: Props) {
  const [abierto, setAbierto] = useState(false);
  return <details open={abierto} onToggle={e => setAbierto(e.currentTarget.open)} className="mb-6 rounded-xl border p-4" style={tarjeta}>
    <summary className="cursor-pointer text-base font-semibold">Entregas de los sectores <span className="text-xs font-normal" style={suave}>· revisión del departamento (requiere usuario)</span></summary>
    <div className="mt-3"><InternoGate><Lista {...props} onSesion={setAbierto} /></InternoGate></div>
  </details>;
}

function Lista({ mes, año, sector, onAbiertas, onSesion }: Props & { onSesion: (abrir: boolean) => void }) {
  const [filas, setFilas] = useState<ResumenEntrega[] | null>(null);
  const [abiertas, setAbiertas] = useState<Entrega[]>([]);
  const [borradores, setBorradores] = useState<Record<number, Borrador>>({});
  const [cargando, setCargando] = useState<number | null>(null);
  const [error, setError] = useState("");
  // Descarta respuestas de un período que ya no se está mirando.
  const periodo = useRef("");
  periodo.current = `${mes}-${año}`;

  useEffect(() => { onSesion(true); }, [onSesion]);
  useEffect(() => { onAbiertas(abiertas); }, [abiertas, onAbiertas]);
  // Al cerrar sesión, las planillas de los sectores salen del panel.
  useEffect(() => () => onAbiertas([]), [onAbiertas]);

  const cargar = useCallback(async () => {
    setError("");
    try {
      const f = await internoFetch<ResumenEntrega[]>(`entrega?mes=${mes}&año=${año}`);
      if (periodo.current === `${mes}-${año}`) setFilas(f);
    } catch (e) { setError(mensaje(e)); }
  }, [mes, año]);

  useEffect(() => { setFilas(null); setAbiertas([]); void cargar(); }, [cargar]);

  const leer = (id: number) => internoFetch<Entrega>(`entrega/${id}`);

  const alternar = async (id: number) => {
    if (abiertas.some(x => x.id === id)) { setAbiertas(prev => prev.filter(x => x.id !== id)); return; }
    setCargando(id); setError("");
    try {
      const e = await leer(id);
      if (periodo.current === `${e.mes}-${e.año}`) setAbiertas(prev => [...prev, e]);
    } catch (e) { setError(mensaje(e)); }
    setCargando(null);
  };

  // Las entregas abiertas se vuelven a leer junto con la lista: si el sector corrigió, se ve lo último.
  const actualizar = async () => {
    await cargar();
    try {
      const nuevas = await Promise.all(abiertas.map(x => leer(x.id!)));
      setAbiertas(prev => prev.map(x => nuevas.find(n => n.id === x.id) ?? x));
    } catch (e) { setError(mensaje(e)); }
  };

  const resolver = async (e: Entrega, accion: "aceptar" | "devolver", cuerpo: unknown) => {
    setError("");
    try {
      const nueva = await internoFetch<Entrega>(`entrega/${e.id}/${accion}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
      setBorradores(prev => ({ ...prev, [e.id!]: sinBorrador }));
      setAbiertas(prev => prev.map(x => x.id === e.id ? nueva : x));
      await cargar();
    } catch (err) { setError(mensaje(err)); }
  };

  const visibles = (filas ?? []).filter(f => (f.id !== null || f.esperadas > 0) && (!sector || sector === String(f.idSector)));

  return <div className="flex flex-col gap-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p style={suave}>{MESES[mes - 1]} {año}. Las entregas abiertas se suman al resumen, a la lista de planillas y a la revisión exportada.</p>
      <Button size="sm" variant="outline" disabled={cargando !== null} onClick={() => void actualizar()}><RotateCcw aria-hidden />Actualizar</Button>
    </div>
    {error && <p role="alert" className="rounded-lg p-3" style={{ background: "var(--error-bg)", color: "var(--error-dark)" }}>{error}</p>}
    {!filas && !error && <p className="flex items-center gap-2" style={suave}><Loader2 size={16} className="animate-spin" aria-hidden />Cargando…</p>}
    {filas && visibles.length === 0 && <p style={suave}>No hay sectores con planillas esperadas en este período.</p>}
    <ul className="flex flex-col gap-2">{visibles.map(f => {
      const abierta = abiertas.find(x => x.id === f.id);
      const estado = f.estado === "sin iniciar" ? null : ESTADOS[f.estado];
      return <li key={f.idSector} className="rounded-lg border p-3" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <strong className="min-w-40">{f.sector}</strong>
          <span className="rounded-full px-3 py-0.5 font-semibold" style={estado ? { background: estado.bg, color: estado.color } : suave}>{estado?.label ?? "Sin iniciar"}</span>
          <span style={suave}>{f.recibidas} planilla(s) de {f.esperadas} esperada(s)</span>
          <span className="flex-1" style={suave}>{f.estado === "aceptada" ? `Aceptada el ${fechaHora(f.aceptadaEn)}` : f.enviadaEn ? `Enviada el ${fechaHora(f.enviadaEn)}` : ""}</span>
          {f.id !== null && <Button size="sm" variant={abierta ? "outline" : "default"} disabled={cargando !== null} aria-expanded={!!abierta} aria-label={`${abierta ? "Cerrar" : "Abrir"} la entrega de ${f.sector}`} onClick={() => void alternar(f.id!)}>
            {cargando === f.id && <Loader2 className="animate-spin" aria-hidden />}{abierta ? "Cerrar" : "Abrir"}
          </Button>}
        </div>
        {abierta && <Revision entrega={abierta} borrador={borradores[abierta.id!] ?? sinBorrador}
          onBorrador={b => setBorradores(prev => ({ ...prev, [abierta.id!]: b }))} onResolver={resolver} onError={setError} />}
      </li>;
    })}</ul>
  </div>;
}

function Revision({ entrega: e, borrador, onBorrador, onResolver, onError }: {
  entrega: Entrega; borrador: Borrador; onBorrador: (b: Borrador) => void; onError: (texto: string) => void;
  onResolver: (e: Entrega, accion: "aceptar" | "devolver", cuerpo: unknown) => Promise<void>;
}) {
  const [reabriendo, setReabriendo] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => setReabriendo(false), [e.estado]);

  const enviada = e.estado === "enviada";
  const observando = enviada || (e.estado === "aceptada" && reabriendo);
  // Sólo planillas que siguen en la entrega: el borrador puede traer alguna que el sector borró.
  const planillas = e.planillas.map(p => ({ id: p.id, observacion: (borrador.obs[p.id] ?? "").trim() })).filter(p => p.observacion);
  const comentario = borrador.comentario.trim();

  const resolver = async (accion: "aceptar" | "devolver", pregunta: string) => {
    if (!confirm(pregunta)) return;
    setOcupado(true);
    await onResolver(e, accion, accion === "aceptar" ? { comentario } : { comentario, planillas });
    setOcupado(false);
  };

  const descargar = async (path: string, nombre: string) => {
    onError("");
    try { await internoDescargar(path, nombre); } catch (err) { onError(mensaje(err)); }
  };
  const [bajando, setBajando] = useState(false);
  const descargarTodos = async () => {
    setBajando(true);
    await descargar(`entrega/${e.id}/archivos`, `REM-${e.sector}-${e.año}-${String(e.mes).padStart(2, "0")}.zip`);
    setBajando(false);
  };
  const disponibles = e.planillas.filter(p => p.tieneArchivo).length;

  return <div className="mt-3 flex flex-col gap-3">
    {e.planillas.length > 0 && <div className="flex flex-wrap items-center justify-end gap-3">
      {disponibles < e.planillas.length && <span style={suave}>{disponibles} de {e.planillas.length} originales disponibles; se eliminan 90 días después de aceptada la entrega.</span>}
      <Button size="sm" variant="outline" disabled={bajando || disponibles === 0} title="Descargar en un ZIP los archivos tal como los subió el sector" onClick={() => void descargarTodos()}>
        {bajando ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}{bajando ? "Preparando…" : `Descargar todos (${disponibles})`}
      </Button>
    </div>}
    {agrupar(e).map(g => <section key={g.id} className="rounded-lg border p-4" style={tarjeta}>
      <h3 className="font-bold">{g.nombre} <span className="font-normal" style={suave}>{g.codDeis}</span></h3>
      <ul className="mt-1 divide-y" style={{ borderColor: "var(--border)" }}>{g.series.map(f => <li key={f.serie} className="py-2">
        <FilaPlanillas fila={f} nombre={g.nombre} faltante={f.esperada ? e.justificacionFaltantes[claveFaltante(f.esperada)] ?? "" : ""} revision={p => <div className="flex flex-wrap items-start gap-2">
          <Button size="sm" variant="outline" disabled={!p.tieneArchivo} title={p.tieneArchivo ? "Descargar el archivo tal como lo subió el sector" : "El original se elimina 90 días después de aceptada la entrega"} onClick={() => void descargar(`entrega/planillas/${p.id}/archivo`, p.nombreArchivo)}><Download aria-hidden />Original</Button>
          {observando && <textarea rows={1} maxLength={2000} value={borrador.obs[p.id] ?? ""} aria-label={`Observación para ${p.nombreArchivo}`} placeholder="Observación: qué debe corregir el sector en esta planilla"
            onChange={ev => onBorrador({ ...borrador, obs: { ...borrador.obs, [p.id]: ev.target.value } })} className="min-w-56 flex-1 rounded-md border px-3 py-1.5" style={inputStyle} />}
        </div>} />
      </li>)}</ul>
    </section>)}

    {!observando && e.estado !== "aceptada" && <p style={suave}>{e.estado === "devuelta" ? "Devuelta: el sector la está corrigiendo." : "El sector aún no la envía; estos datos pueden cambiar."}</p>}
    {e.estado === "aceptada" && !reabriendo && <div><Button variant="outline" onClick={() => setReabriendo(true)}><Undo2 aria-hidden />Reabrir entrega</Button></div>}
    {observando && <div className="flex flex-col gap-3 rounded-lg border p-4" style={tarjeta}>
      <label className="flex flex-col gap-1 font-semibold">Comentario para el sector
        <textarea rows={2} maxLength={2000} value={borrador.comentario} onChange={ev => onBorrador({ ...borrador, comentario: ev.target.value })} className="rounded-md border px-3 py-2 font-normal" style={inputStyle} />
      </label>
      <p style={suave}>{planillas.length > 0 ? `${planillas.length} planilla(s) con observación.${enviada ? " Para aceptar, borre las observaciones." : ""}` : `Para ${enviada ? "devolver" : "reabrir"}, escriba un comentario o una observación en alguna planilla.`}</p>
      <div className="flex flex-wrap justify-end gap-2">
        {reabriendo && <Button variant="outline" disabled={ocupado} onClick={() => setReabriendo(false)}>Cancelar</Button>}
        <Button variant="outline" disabled={ocupado || (!comentario && planillas.length === 0)} onClick={() => void resolver("devolver", `¿${enviada ? "Devolver" : "Reabrir"} la entrega de ${e.sector}? El sector podrá modificarla.`)}><Undo2 aria-hidden />{enviada ? "Devolver" : "Reabrir"}</Button>
        {enviada && <Button disabled={ocupado || planillas.length > 0} onClick={() => void resolver("aceptar", `¿Aceptar la entrega de ${e.sector}, ${MESES[e.mes - 1]} ${e.año}?`)}><CheckCircle2 aria-hidden />Aceptar</Button>}
      </div>
    </div>}
    <Historial eventos={e.eventos} />
  </div>;
}
