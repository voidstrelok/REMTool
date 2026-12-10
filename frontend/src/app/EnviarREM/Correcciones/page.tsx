"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, FilePen, Loader2, Plus, Search, Send, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ESTADOS, MESES, fechaHora, periodoAnterior, plural } from "@/lib/entrega";
import { filtrarSecciones, totalCambios, valoresCarga, type ComparacionPlanilla, type Correccion, type ModoCarga, type OpcionEstablecimiento, type ResumenCorreccion, type SeccionCorreccion } from "@/lib/correccion";
import Breadcrumbs from "../../components/Breadcrumbs";
import { Historial, suave, tarjeta } from "../../components/EntregaPlanillas";
import TablaCorreccion from "../../components/TablaCorreccion";
import InternoGate, { inputStyle, internoFetch } from "../../Interno/InternoGate";

const mensaje = (e: unknown) => e instanceof Error ? e.message : "No se pudo completar la operación.";
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
/** Ref de un <dialog> que se monta abierto. */
const abrirModal = (d: HTMLDialogElement | null) => { if (d && !d.open) d.showModal(); };
type Carga = { idSeccion: number; valores: Record<string, number> };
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
  const [guardando, setGuardando] = useState(0);
  const [ocupado, setOcupado] = useState(false);
  // Los guardados van en orden; enviar espera a que terminen.
  const cola = useRef<Promise<unknown>>(Promise.resolve());
  const archivoInput = useRef<HTMLInputElement>(null);

  const editable = c.estado === "preparacion" || c.estado === "devuelta";
  const base = `correccion/mias/${c.id}`;
  const orden = c.disponibles.map(d => d.id);
  /** Agrega la sección o reemplaza la que está, en el orden de la planilla. */
  const poner = (s: SeccionCorreccion) => setC(prev => ({
    ...prev, secciones: [...prev.secciones.filter(x => x.idSeccion !== s.idSeccion), s].sort((a, b) => orden.indexOf(a.idSeccion) - orden.indexOf(b.idSeccion)),
  }));
  // Sube al cargar una sección desde archivo: rearma su tabla, que no se repinta sola.
  const [cargas, setCargas] = useState<Record<number, number>>({});
  const [comparacion, setComparacion] = useState<ComparacionPlanilla & { archivo: string } | null>(null);
  const [avance, setAvance] = useState("");

  const guardar = (idSeccion: number, valores: Record<string, number>) => {
    setGuardando(n => n + 1);
    const p = cola.current.then(() => internoFetch<SeccionCorreccion>(`${base}/secciones/${idSeccion}`, json("PUT", valores)))
      .then(s => { poner(s); onError(""); return true; })
      .catch(e => { onError(`No se guardó el último cambio. ${mensaje(e)}`); return false; })
      .finally(() => setGuardando(n => n - 1));
    cola.current = p;
    return p;
  };

  // El motivo se guarda como borrador al salir del campo, en la misma cola que las celdas.
  const motivoGuardado = useRef(inicial.motivo ?? "");
  const guardarMotivo = () => {
    if (motivo === motivoGuardado.current) return;
    const texto = motivo;
    const p = cola.current.then(() => internoFetch(`${base}/motivo`, json("PUT", { motivo: texto })))
      .then(() => { motivoGuardado.current = texto; })
      .catch(e => onError(`No se guardó el motivo. ${mensaje(e)}`));
    cola.current = p;
  };
  const salir = async () => { setOcupado(true); await cola.current; onVolver(); };

  const agregar = async (id: number) => {
    setOcupado(true); onError("");
    try {
      poner(await internoFetch<SeccionCorreccion>(`${base}/secciones/${id}`, json("PUT", {})));
      setTimeout(() => document.getElementById(`seccion-${id}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    } catch (e) { onError(mensaje(e)); }
    setOcupado(false);
  };

  const comparar = async (archivo: File) => {
    setOcupado(true); onError(""); setAvance(`Comparando ${archivo.name}…`);
    const form = new FormData();
    form.append("archivo", archivo);
    try { setComparacion({ ...await internoFetch<ComparacionPlanilla>(`${base}/planilla`, { method: "POST", body: form }), archivo: archivo.name }); }
    catch (e) { onError(mensaje(e)); window.scrollTo({ top: 0, behavior: "smooth" }); }
    setAvance(""); setOcupado(false);
  };

  /** Guarda las secciones elegidas una a una; si una falla, las anteriores quedan cargadas. */
  const cargar = async (elegidas: Carga[]) => {
    setOcupado(true); onError("");
    await cola.current;
    let hechas = 0;
    try {
      for (const { idSeccion, valores } of elegidas) {
        setAvance(`Cargando ${hechas + 1} de ${elegidas.length}…`);
        poner(await internoFetch<SeccionCorreccion>(`${base}/secciones/${idSeccion}`, json("PUT", valores)));
        setCargas(prev => ({ ...prev, [idSeccion]: (prev[idSeccion] ?? 0) + 1 }));
        hechas++;
      }
      setTimeout(() => document.getElementById(`seccion-${elegidas[0].idSeccion}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    } catch (e) {
      onError(`Se cargaron ${hechas} de ${plural(elegidas.length, "sección", "secciones")}. ${mensaje(e)}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    setComparacion(null); setAvance(""); setOcupado(false);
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
  const devolucion = c.eventos.filter(e => e.accion === "correccion_devuelta").at(-1);
  const listo = cambios > 0 && motivo.trim().length > 0 && guardando === 0 && !ocupado;

  return <>
    <div><Button variant="outline" onClick={() => void salir()}><ArrowLeft aria-hidden />Mis correcciones</Button></div>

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

    {editable && <section className="flex flex-col gap-3 rounded-xl border p-5 text-sm" style={tarjeta}>
      <BuscadorSecciones disponibles={c.disponibles} agregadas={agregadas} ocupado={ocupado} onAgregar={id => void agregar(id)} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={ocupado} onClick={() => archivoInput.current?.click()}>{avance ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}Cargar secciones desde .xlsm</Button>
        <input ref={archivoInput} type="file" accept=".xlsm" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void comparar(f); }} />
        <span style={suave} aria-live="polite">{avance || "Suba la planilla corregida y elija qué secciones cargar y si reemplazan o se suman a los valores actuales."}</span>
      </div>
      <p style={suave}>Cada sección se carga con la información actual. Escriba en las celdas con borde (si sale sin escribir, conserva su valor; Esc deshace) o pegue un rango copiado de Excel desde su primera celda. Los totales se recalculan y el cambio se guarda al salir de la celda.</p>
    </section>}

    {c.secciones.length === 0 && <p className="text-sm" style={suave}>{editable ? "Aún no agrega secciones." : "Sin secciones."}</p>}
    {c.secciones.map(s => {
      const n = Object.keys(s.cambios).length;
      return <section key={s.idSeccion} id={`seccion-${s.idSeccion}`} className="flex flex-col gap-3 rounded-xl border p-5" style={tarjeta}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">{s.hoja} · {s.nombre} <span className="text-sm font-normal" style={suave}>· {n ? plural(n, "celda corregida", "celdas corregidas") : "sin cambios"}</span></h3>
          {editable && <Button size="sm" variant="outline" disabled={ocupado} onClick={() => void quitar(s)}><X aria-hidden />Quitar sección</Button>}
        </div>
        <TablaCorreccion key={cargas[s.idSeccion] ?? 0} seccion={s} editable={editable} onGuardar={v => guardar(s.idSeccion, v)} />
      </section>;
    })}

    {editable && <section className="sticky bottom-0 z-10 flex flex-col gap-3 rounded-xl border p-4 text-sm shadow-lg" style={tarjeta}>
      <label className="flex flex-col gap-1 font-semibold">Motivo de la corrección (obligatorio)
        <textarea value={motivo} maxLength={2000} rows={2} placeholder="Qué se corrige y por qué, como lo explicaría en el correo." onChange={e => setMotivo(e.target.value)} onBlur={guardarMotivo} className="rounded-md border px-3 py-2 font-normal" style={inputStyle} />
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

    {comparacion && <DialogoPlanilla comparacion={comparacion} correccion={c} ocupado={ocupado} avance={avance} onCargar={s => void cargar(s)} onCerrar={() => setComparacion(null)} />}
  </>;
}

/** Secciones con datos del archivo: cuáles cargar y si reemplazan o se suman a los valores actuales. Las iguales a lo actual sólo se pueden sumar. */
function DialogoPlanilla({ comparacion, correccion: c, ocupado, avance, onCargar, onCerrar }: {
  comparacion: ComparacionPlanilla & { archivo: string }; correccion: Correccion; ocupado: boolean; avance: string;
  onCargar: (secciones: Carga[]) => void; onCerrar: () => void;
}) {
  const [marcadas, setMarcadas] = useState(() => new Set(comparacion.secciones.map(s => s.idSeccion)));
  const [modos, setModos] = useState<Record<number, ModoCarga>>({});
  const filas = c.disponibles.flatMap(d => {
    const s = comparacion.secciones.find(x => x.idSeccion === d.id);
    const modo = modos[d.id] ?? "reemplazar";
    return s ? [{ ...d, idSeccion: d.id, modo, valores: valoresCarga(s.valores, modo), previos: Object.keys(c.secciones.find(x => x.idSeccion === d.id)?.cambios ?? {}).length }] : [];
  });
  const cargables = filas.filter(f => Object.keys(f.valores).length > 0);
  const elegidas = cargables.filter(f => marcadas.has(f.id));
  const marcar = (id: number, si: boolean) => setMarcadas(prev => { const n = new Set(prev); if (si) n.add(id); else n.delete(id); return n; });

  return <dialog ref={abrirModal} onCancel={e => { if (ocupado) e.preventDefault(); }} onClose={onCerrar} aria-labelledby="titulo-planilla"
    className="m-auto w-full max-w-2xl rounded-xl border p-6 text-sm backdrop:bg-black/40" style={{ ...tarjeta, color: "var(--text)" }}>
    <h2 id="titulo-planilla" className="text-lg font-bold">Cargar secciones</h2>
    <p className="mt-1 break-words" style={suave}>{comparacion.archivo}</p>
    {filas.length === 0 ? <p className="mt-3">El archivo no tiene secciones con datos.</p> : <>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p>{plural(filas.length, "sección con datos", "secciones con datos")}. Cada una puede reemplazar los valores originales o sumarse a ellos.</p>
        <label className="flex items-center gap-2"><input type="checkbox" disabled={ocupado} checked={cargables.length > 0 && elegidas.length === cargables.length} onChange={e => setMarcadas(new Set(e.target.checked ? cargables.map(f => f.id) : []))} />Todas</label>
      </div>
      <ul className="mt-2 max-h-80 divide-y overflow-y-auto rounded-md border" style={{ borderColor: "var(--border)" }}>{filas.map(f => <li key={f.id} className="flex items-start gap-3 px-3 py-2">
        <label className="flex min-w-0 flex-1 items-start gap-3">
          <input type="checkbox" className="mt-1" disabled={ocupado || !cargables.includes(f)} checked={elegidas.includes(f)} onChange={e => marcar(f.id, e.target.checked)} />
          <span className="min-w-0 flex-1">{f.hoja} · {f.nombre}
            {f.previos > 0 && <span className="block" style={{ color: "var(--warning-text)" }}>Descarta {plural(f.previos, "celda ya corregida", "celdas ya corregidas")}.</span>}
          </span>
          <span className="shrink-0" style={suave}>{cargables.includes(f) ? plural(Object.keys(f.valores).length, "celda cambia", "celdas cambian") : "Igual a lo actual"}</span>
        </label>
        <select aria-label={`Cómo cargar ${f.hoja} · ${f.nombre}`} value={f.modo} disabled={ocupado} className="shrink-0 rounded-md border px-2 py-1" style={inputStyle}
          onChange={e => { setModos(prev => ({ ...prev, [f.id]: e.target.value as ModoCarga })); marcar(f.id, true); }}>
          <option value="reemplazar">Reemplazar</option>
          <option value="sumar">Sumar</option>
        </select>
      </li>)}</ul>
    </>}
    {comparacion.avisos.length > 0 && <details open className="mt-3 rounded-lg p-3" style={{ background: "var(--warning-bg)", color: "var(--warning-text)" }}>
      <summary className="cursor-pointer font-semibold">{plural(comparacion.avisos.length, "dato que no se puede leer", "datos que no se pueden leer")}</summary>
      <ul className="mt-1 max-h-40 list-inside list-disc overflow-y-auto">{comparacion.avisos.map(a => <li key={a} className="break-words">{a}</li>)}</ul>
    </details>}
    <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
      <span className="mr-auto" style={suave} aria-live="polite">{avance}</span>
      <Button size="lg" variant="outline" disabled={ocupado} onClick={onCerrar}>{filas.length ? "Cancelar" : "Cerrar"}</Button>
      {filas.length > 0 && <Button size="lg" disabled={ocupado || elegidas.length === 0} onClick={() => onCargar(elegidas)}>{ocupado ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}Cargar {plural(elegidas.length, "sección", "secciones")}</Button>}
    </div>
  </dialog>;
}

/** Búsqueda por hoja y nombre (sin tildes, todas las palabras), filtro por hoja y lista agrupada. Enter agrega la primera. */
function BuscadorSecciones({ disponibles, agregadas, ocupado, onAgregar }: {
  disponibles: Correccion["disponibles"]; agregadas: Set<number>; ocupado: boolean; onAgregar: (id: number) => void;
}) {
  const [texto, setTexto] = useState("");
  const [hoja, setHoja] = useState(-1);
  const hojas = [...new Set(disponibles.map(d => d.hoja))];
  const visibles = filtrarSecciones(disponibles.filter(d => hoja < 0 || d.hoja === hojas[hoja]), texto);
  const pendientes = visibles.filter(d => !agregadas.has(d.id));
  const ir = (id: number) => document.getElementById(`seccion-${id}`)?.scrollIntoView({ block: "start", behavior: "smooth" });

  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex min-w-72 flex-1 flex-col gap-1 font-semibold">Buscar sección a corregir
        <span className="relative">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={suave} aria-hidden />
          <input type="search" value={texto} autoComplete="off" placeholder="Hoja o nombre, p. ej. «A01 sección B»" onChange={e => setTexto(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && pendientes[0] && !ocupado) { e.preventDefault(); onAgregar(pendientes[0].id); } }}
            className="w-full rounded-md border py-2 pl-9 pr-3 font-normal" style={inputStyle} />
        </span>
      </label>
      <label className="flex flex-col gap-1 font-semibold">Hoja
        <select value={hoja} onChange={e => setHoja(Number(e.target.value))} className={selectClass} style={inputStyle}>
          <option value={-1}>Todas</option>
          {hojas.map((h, i) => <option key={h} value={i}>{h}</option>)}
        </select>
      </label>
      {ocupado && <Loader2 className="mb-2 animate-spin" aria-hidden />}
    </div>
    <p style={suave} aria-live="polite">{plural(pendientes.length, "sección disponible", "secciones disponibles")}{pendientes.length > 0 && texto.trim() ? ` · Enter agrega «${pendientes[0].nombre}»` : ""}</p>
    <ul className="max-h-72 overflow-y-auto rounded-md border" style={{ borderColor: "var(--border)" }}>
      {visibles.length === 0 && <li className="px-3 py-2" style={suave}>Ninguna sección coincide.</li>}
      {hojas.filter(h => visibles.some(d => d.hoja === h)).map(h => <li key={h}>
        <p className="sticky top-0 px-3 py-1 text-xs font-bold uppercase" style={{ ...tarjeta, ...suave }}>{h}</p>
        <ul>{visibles.filter(d => d.hoja === h).map(d => {
          const ya = agregadas.has(d.id);
          return <li key={d.id}>
            <button type="button" disabled={ocupado} onClick={() => ya ? ir(d.id) : onAgregar(d.id)}
              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/10">
              <span>{d.nombre}</span>
              {ya ? <span className="flex shrink-0 items-center gap-1 text-xs" style={suave}><Check size={14} aria-hidden />Agregada · ver</span>
                : <span className="flex shrink-0 items-center gap-1 text-xs font-semibold"><Plus size={14} aria-hidden />Agregar</span>}
            </button>
          </li>;
        })}</ul>
      </li>)}
    </ul>
  </div>;
}
