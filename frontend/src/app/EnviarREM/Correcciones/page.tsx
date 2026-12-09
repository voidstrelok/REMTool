"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, FilePen, Loader2, Send, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ESTADOS, MESES, fechaHora, periodoAnterior, plural } from "@/lib/entrega";
import { totalCambios, type Correccion, type OpcionEstablecimiento, type ResumenCorreccion, type SeccionCorreccion } from "@/lib/correccion";
import Breadcrumbs from "../../components/Breadcrumbs";
import { Historial, suave, tarjeta } from "../../components/EntregaPlanillas";
import TablaCorreccion from "../../components/TablaCorreccion";
import InternoGate, { inputStyle, internoFetch } from "../../Interno/InternoGate";

const mensaje = (e: unknown) => e instanceof Error ? e.message : "No se pudo completar la operación.";
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const selectClass = "rounded-md border px-3 py-2 font-normal";

export default function CorreccionesPage() {
  return (
    <div className="mx-auto max-w-6xl py-4">
      <Breadcrumbs items={[{ label: "Operación REM" }, { label: "Enviar REM", href: "/EnviarREM" }, { label: "Correcciones" }]} />
      <InternoGate sector><Correcciones /></InternoGate>
    </div>
  );
}

function Correcciones() {
  const [lista, setLista] = useState<ResumenCorreccion[] | null>(null);
  const [abierta, setAbierta] = useState<Correccion | null>(null);
  const [error, setError] = useState("");

  const cargarLista = useCallback(async () => {
    try { setLista(await internoFetch<ResumenCorreccion[]>("correccion/mias")); } catch (e) { setError(mensaje(e)); }
  }, []);
  useEffect(() => { void cargarLista(); }, [cargarLista]);

  const abrir = async (id: number) => {
    setError("");
    try { setAbierta(await internoFetch<Correccion>(`correccion/mias/${id}`)); window.scrollTo({ top: 0 }); } catch (e) { setError(mensaje(e)); }
  };
  const volver = () => { setAbierta(null); void cargarLista(); };

  return <div className="flex flex-col gap-4">
    <div className="page-intro">
      <h1 className="text-3xl font-bold">Correcciones REM</h1>
      <p>Corrija un REM ya enviado: elija la planilla, agregue las secciones a corregir y modifique sus celdas. El departamento revisa la corrección antes de aplicarla.</p>
    </div>
    {error && <p role="alert" className="rounded-xl p-4 text-sm" style={{ background: "var(--error-bg)", color: "var(--error-dark)" }}>{error}</p>}
    {abierta
      ? <Editor key={abierta.id} inicial={abierta} onVolver={volver} onError={setError} />
      : <>
        <Nueva onAbrir={abrir} onError={setError} />
        <Lista lista={lista} onAbrir={abrir} />
      </>}
  </div>;
}

function Nueva({ onAbrir, onError }: { onAbrir: (id: number) => Promise<void>; onError: (t: string) => void }) {
  const [{ mes, año }, setPeriodo] = useState(() => periodoAnterior());
  const [opciones, setOpciones] = useState<OpcionEstablecimiento[]>([]);
  const [idEst, setIdEst] = useState(0);
  const [serie, setSerie] = useState("");
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => { internoFetch<OpcionEstablecimiento[]>("correccion/mias/opciones").then(setOpciones).catch(e => onError(mensaje(e))); }, [onError]);
  const est = opciones.find(o => o.id === idEst);
  const añoActual = new Date().getFullYear();

  const comenzar = async () => {
    setOcupado(true); onError("");
    try {
      const { id } = await internoFetch<{ id: number; existente: boolean }>("correccion/mias", json("POST", { mes, año, idEstablecimiento: idEst, serie }));
      await onAbrir(id);
    } catch (e) { onError(mensaje(e)); }
    setOcupado(false);
  };

  return <section className="rounded-xl border p-5" style={tarjeta}>
    <h2 className="text-lg font-bold">Nueva corrección</h2>
    <div className="mt-3 flex flex-wrap items-end gap-4 text-sm">
      <label className="flex flex-col gap-1 font-semibold">Mes
        <select value={mes} onChange={e => setPeriodo({ mes: Number(e.target.value), año })} className={selectClass} style={inputStyle}>
          {MESES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 font-semibold">Año
        <select value={año} onChange={e => setPeriodo({ mes, año: Number(e.target.value) })} className={selectClass} style={inputStyle}>
          {[añoActual - 1, añoActual].map(a => <option key={a}>{a}</option>)}
        </select>
      </label>
      <label className="flex min-w-64 flex-1 flex-col gap-1 font-semibold">Establecimiento
        <select value={idEst} onChange={e => { const id = Number(e.target.value); setIdEst(id); setSerie(opciones.find(o => o.id === id)?.series[0] ?? ""); }} className={selectClass} style={inputStyle}>
          <option value={0} disabled>Elija un establecimiento</option>
          {opciones.map(o => <option key={o.id} value={o.id}>{o.nombre} ({o.codDeis})</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 font-semibold">Serie
        <select value={serie} disabled={!est} onChange={e => setSerie(e.target.value)} className={selectClass} style={inputStyle}>
          {(est?.series ?? []).map(s => <option key={s}>{s}</option>)}
        </select>
      </label>
      <Button size="lg" disabled={!est || !serie || ocupado} onClick={() => void comenzar()}>{ocupado ? <Loader2 className="animate-spin" aria-hidden /> : <FilePen aria-hidden />}Comenzar</Button>
    </div>
    <p className="mt-2 text-sm" style={suave}>Si ya hay una corrección abierta para esa planilla, se abre la misma.</p>
  </section>;
}

function Lista({ lista, onAbrir }: { lista: ResumenCorreccion[] | null; onAbrir: (id: number) => Promise<void> }) {
  return <section className="rounded-xl border p-5 text-sm" style={tarjeta}>
    <h2 className="text-lg font-bold">Mis correcciones</h2>
    {!lista && <p className="mt-2 flex items-center gap-2" style={suave}><Loader2 size={16} className="animate-spin" aria-hidden />Cargando…</p>}
    {lista?.length === 0 && <p className="mt-2" style={suave}>Aún no ha enviado correcciones.</p>}
    {lista && lista.length > 0 && <ul className="mt-2 divide-y" style={{ borderColor: "var(--border)" }}>{lista.map(c => (
      <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
        <strong className="min-w-28">{MESES[c.mes - 1]} {c.año}</strong>
        <span className="min-w-56 flex-1">{c.establecimiento} · Serie {c.serie}</span>
        <span className="rounded-full px-3 py-0.5 font-semibold" style={{ background: ESTADOS[c.estado].bg, color: ESTADOS[c.estado].color }}>{ESTADOS[c.estado].label}</span>
        <span style={suave}>{plural(c.celdas, "celda corregida", "celdas corregidas")}</span>
        <Button size="sm" variant="outline" onClick={() => void onAbrir(c.id)}>Abrir</Button>
      </li>))}
    </ul>}
  </section>;
}

function Editor({ inicial, onVolver, onError }: { inicial: Correccion; onVolver: () => void; onError: (t: string) => void }) {
  const [c, setC] = useState(inicial);
  const [motivo, setMotivo] = useState(inicial.motivo ?? "");
  const [elegida, setElegida] = useState("");
  const [guardando, setGuardando] = useState(0);
  const [ocupado, setOcupado] = useState(false);
  // Los guardados van en orden; enviar espera a que terminen.
  const cola = useRef<Promise<unknown>>(Promise.resolve());

  const editable = c.estado === "preparacion" || c.estado === "devuelta";
  const base = `correccion/mias/${c.id}`;
  const reemplazar = (s: SeccionCorreccion) => setC(prev => ({ ...prev, secciones: prev.secciones.map(x => x.idSeccion === s.idSeccion ? s : x) }));

  const guardar = (idSeccion: number, valores: Record<string, number>) => {
    setGuardando(n => n + 1);
    const p = cola.current.then(() => internoFetch<SeccionCorreccion>(`${base}/secciones/${idSeccion}`, json("PUT", valores)))
      .then(s => { reemplazar(s); onError(""); return true; })
      .catch(e => { onError(`No se guardó el último cambio. ${mensaje(e)}`); return false; })
      .finally(() => setGuardando(n => n - 1));
    cola.current = p;
    return p;
  };

  const agregar = async (id: number) => {
    setElegida(""); setOcupado(true); onError("");
    try {
      const s = await internoFetch<SeccionCorreccion>(`${base}/secciones/${id}`, json("PUT", {}));
      const orden = c.disponibles.map(d => d.id);
      setC(prev => ({ ...prev, secciones: [...prev.secciones, s].sort((a, b) => orden.indexOf(a.idSeccion) - orden.indexOf(b.idSeccion)) }));
      setTimeout(() => document.getElementById(`seccion-${id}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    } catch (e) { onError(mensaje(e)); }
    setOcupado(false);
  };

  const quitar = async (s: SeccionCorreccion) => {
    const n = Object.keys(s.cambios).length;
    if (n > 0 && !confirm(`¿Quitar ${s.nombre}? Se descartan ${plural(n, "celda corregida", "celdas corregidas")}.`)) return;
    setOcupado(true); onError("");
    await cola.current;
    try {
      await internoFetch(`${base}/secciones/${s.idSeccion}`, { method: "DELETE" });
      setC(prev => ({ ...prev, secciones: prev.secciones.filter(x => x.idSeccion !== s.idSeccion) }));
    } catch (e) { onError(mensaje(e)); }
    setOcupado(false);
  };

  const enviar = async () => {
    setOcupado(true); onError("");
    await cola.current;
    try { setC(await internoFetch<Correccion>(`${base}/enviar`, json("POST", { motivo }))); window.scrollTo({ top: 0 }); } catch (e) { onError(mensaje(e)); }
    setOcupado(false);
  };

  const borrar = async () => {
    if (!confirm("¿Eliminar esta corrección? Se pierden todos los cambios.")) return;
    setOcupado(true);
    try { await internoFetch(base, { method: "DELETE" }); onVolver(); } catch (e) { onError(mensaje(e)); setOcupado(false); }
  };

  const cambios = totalCambios(c);
  const agregadas = new Set(c.secciones.map(s => s.idSeccion));
  const hojas = [...new Set(c.disponibles.map(d => d.hoja))];
  const devolucion = c.eventos.filter(e => e.accion === "correccion_devuelta").at(-1);
  const listo = cambios > 0 && motivo.trim().length > 0 && guardando === 0 && !ocupado;

  return <>
    <div><Button variant="outline" onClick={onVolver}><ArrowLeft aria-hidden />Mis correcciones</Button></div>

    <section className="rounded-xl border p-5 text-sm" style={tarjeta}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-bold">{c.establecimiento} · Serie {c.serie} · {MESES[c.mes - 1]} {c.año}</h2>
        <span className="rounded-full px-3 py-1 font-semibold" style={{ background: ESTADOS[c.estado].bg, color: ESTADOS[c.estado].color }}>{ESTADOS[c.estado].label}</span>
      </div>
      <p className="mt-1" style={suave}>{c.codDeis} · versión {c.version}</p>
      {c.estado === "enviada" && <p className="mt-3">Enviada el {fechaHora(c.enviadaEn)}. El departamento la está revisando; no se puede modificar hasta que la devuelva.</p>}
      {c.estado === "aceptada" && <p className="mt-3">Aceptada el {fechaHora(c.aceptadaEn)}. Para otro cambio en esta planilla, inicie una nueva corrección.</p>}
      {c.estado === "devuelta" && devolucion?.comentario && <p className="mt-3 whitespace-pre-wrap rounded-lg p-3" style={{ background: "var(--warning-bg)", color: "var(--warning-text)" }}>{devolucion.comentario}</p>}
      {!editable && c.motivo && <p className="mt-3 whitespace-pre-wrap"><strong>Motivo:</strong> {c.motivo}</p>}
    </section>

    {editable && <section className="flex flex-wrap items-end gap-3 rounded-xl border p-5 text-sm" style={tarjeta}>
      <label className="flex min-w-72 flex-1 flex-col gap-1 font-semibold">Agregar una sección a corregir
        <select value={elegida} disabled={ocupado} onChange={e => { setElegida(e.target.value); if (e.target.value) void agregar(Number(e.target.value)); }} className={selectClass} style={inputStyle}>
          <option value="">Elija hoja y sección…</option>
          {hojas.map(h => <optgroup key={h} label={h}>
            {c.disponibles.filter(d => d.hoja === h && !agregadas.has(d.id)).map(d => <option key={d.id} value={d.id}>{d.nombre}</option>)}
          </optgroup>)}
        </select>
      </label>
      {ocupado && <Loader2 className="mb-2 animate-spin" aria-hidden />}
      <p className="basis-full" style={suave}>Cada sección se carga con la información actual. Escriba en las celdas con borde (si sale sin escribir, conserva su valor; Esc deshace) o pegue un rango copiado de Excel desde su primera celda. Los totales se recalculan y el cambio se guarda al salir de la celda.</p>
    </section>}

    {c.secciones.length === 0 && <p className="text-sm" style={suave}>{editable ? "Aún no agrega secciones." : "Sin secciones."}</p>}
    {c.secciones.map(s => {
      const n = Object.keys(s.cambios).length;
      return <section key={s.idSeccion} id={`seccion-${s.idSeccion}`} className="flex flex-col gap-3 rounded-xl border p-5" style={tarjeta}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">{s.hoja} · {s.nombre} <span className="text-sm font-normal" style={suave}>· {n ? plural(n, "celda corregida", "celdas corregidas") : "sin cambios"}</span></h3>
          {editable && <Button size="sm" variant="outline" disabled={ocupado} onClick={() => void quitar(s)}><X aria-hidden />Quitar sección</Button>}
        </div>
        <TablaCorreccion seccion={s} editable={editable} onGuardar={v => guardar(s.idSeccion, v)} />
      </section>;
    })}

    {editable && <section className="sticky bottom-0 z-10 flex flex-col gap-3 rounded-xl border p-4 text-sm shadow-lg" style={tarjeta}>
      <label className="flex flex-col gap-1 font-semibold">Motivo de la corrección (obligatorio)
        <textarea value={motivo} maxLength={2000} rows={2} placeholder="Qué se corrige y por qué, como lo explicaría en el correo." onChange={e => setMotivo(e.target.value)} className="rounded-md border px-3 py-2 font-normal" style={inputStyle} />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-1" style={suave} aria-live="polite">{guardando > 0 ? <><Loader2 size={13} className="animate-spin" aria-hidden />Guardando…</> : cambios ? `${plural(cambios, "celda corregida", "celdas corregidas")}. Los cambios quedan guardados; puede seguir después.` : "Modifique al menos una celda."}</p>
        <div className="flex gap-2">
          <Button size="lg" variant="outline" disabled={ocupado} onClick={() => void borrar()}><Trash2 aria-hidden />Eliminar</Button>
          <Button size="lg" disabled={!listo} onClick={() => void enviar()}><Send aria-hidden />Enviar para revisión</Button>
        </div>
      </div>
    </section>}

    {c.eventos.length > 0 && <div className="rounded-xl border p-5 text-sm" style={tarjeta}><Historial eventos={c.eventos} /></div>}
  </>;
}
