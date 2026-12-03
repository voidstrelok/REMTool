"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, Check, CheckCircle2, Download, Loader2, RotateCcw, Send, Upload, XCircle } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  ESTADOS, MESES, agrupar, claveFaltante, comprobante, erroresSinJustificar, esEditable, faltantesSinJustificar, fechaHora, periodoAnterior, plural,
  type Entrega, type Esperada, type Planilla,
} from "@/lib/entrega";
import Breadcrumbs from "../components/Breadcrumbs";
import { FilaPlanillas, Historial, suave, tarjeta } from "../components/EntregaPlanillas";
import InternoGate, { inputStyle, internoFetch } from "../Interno/InternoGate";

const mensaje = (e: unknown) => e instanceof Error ? e.message : "No se pudo completar la operación.";
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export default function EnviarREMPage() {
  return (
    <div className="mx-auto max-w-4xl py-4">
      <Breadcrumbs items={[{ label: "Operación REM" }, { label: "Enviar REM" }]} />
      <InternoGate sector><EnviarREM /></InternoGate>
    </div>
  );
}

type Resultado = { archivo: string; tipo: "ok" | "aviso" | "error"; texto: string };
/** De dónde se abrió el selector de archivos: la zona general, una serie concreta o una complementaria. */
type Destino = { idBase?: number; serie?: string; codDeis?: string; nombre?: string };

function EnviarREM() {
  const [{ mes, año }, setPeriodo] = useState(() => periodoAnterior());
  const [entrega, setEntregaState] = useState<Entrega | null>(null);
  const [devueltas, setDevueltas] = useState<{ mes: number; año: number }[]>([]);
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState("");
  const [avance, setAvance] = useState<{ hechos: number; total: number } | null>(null);
  const [resultados, setResultados] = useState<Resultado[]>([]);
  const [comentario, setComentario] = useState("");
  const [arrastrando, setArrastrando] = useState(false);
  const [guardando, setGuardando] = useState(0);
  const [fallo, setFalloState] = useState(false);
  const dialogo = useRef<HTMLDialogElement>(null);
  const archivosInput = useRef<HTMLInputElement>(null);
  const destino = useRef<Destino>({});
  const ultimoPendiente = useRef<HTMLElement | null>(null);

  // Las referencias permiten que los guardados en cola lean siempre lo último.
  const actual = useRef<Entrega | null>(null);
  const setEntrega = (e: Entrega | null) => { actual.current = e; setEntregaState(e); };
  const falloRef = useRef(false);
  const setFallo = (f: boolean) => { falloRef.current = f; setFalloState(f); };
  const pedido = useRef(0);
  const cola = useRef<Promise<unknown>>(Promise.resolve());

  const cargar = useCallback(async () => {
    const n = ++pedido.current;
    try {
      const [e, d] = await Promise.all([
        internoFetch<Entrega>(`entrega/mia?mes=${mes}&año=${año}`),
        internoFetch<{ mes: number; año: number }[]>("entrega/mia/devueltas"),
      ]);
      if (n === pedido.current) { setEntrega(e); setDevueltas(d); }
    } catch (err) { if (n === pedido.current) setError(mensaje(err)); }
  }, [mes, año]);

  useEffect(() => {
    setEntrega(null); setResultados([]); setError(""); setComentario("");
    void cargar();
  }, [cargar]);

  // Los justificativos se guardan en orden; enviar y subir esperan a que termine la cola.
  // Si uno falla no se recarga: lo escrito queda en pantalla y se reintenta con guardarTodo.
  const encolar = (guardar: () => Promise<unknown>) => {
    setGuardando(n => n + 1);
    cola.current = cola.current.then(guardar).catch(err => { setFallo(true); setError(`No se guardaron los últimos cambios. ${mensaje(err)}`); }).finally(() => setGuardando(n => n - 1));
  };
  const guardarPlanilla = (p: Planilla) => internoFetch(`entrega/mia/planillas/${p.id}/justificaciones`, json("PUT", p.justificaciones));
  const guardarFaltantes = (e: Entrega) => internoFetch("entrega/mia/faltantes", json("PUT", { mes: e.mes, año: e.año, faltantes: e.justificacionFaltantes }));

  const guardarTodo = () => {
    const e = actual.current;
    if (!e) return;
    setFallo(false); setError("");
    encolar(async () => { for (const p of e.planillas) await guardarPlanilla(p); await guardarFaltantes(e); });
  };

  const justificarError = (id: number, clave: string, texto: string) => {
    const e = actual.current;
    const previa = e?.planillas.find(p => p.id === id);
    if (!e || !previa) return;
    const nueva = { ...previa, justificaciones: { ...previa.justificaciones, [clave]: texto } };
    setEntrega({ ...e, planillas: e.planillas.map(p => p.id === id ? nueva : p) });
    encolar(() => guardarPlanilla(nueva));
  };

  const justificarFaltante = (f: Esperada, texto: string, aTodas: boolean) => {
    const e = actual.current;
    if (!e) return;
    const claves = [f, ...(aTodas ? faltantesSinJustificar(e).filter(x => x.serie === f.serie) : [])].map(claveFaltante);
    const nueva = { ...e, justificacionFaltantes: { ...e.justificacionFaltantes, ...Object.fromEntries(claves.map(c => [c, texto])) } };
    setEntrega(nueva);
    encolar(() => guardarFaltantes(nueva));
  };

  const elegir = (d: Destino = {}) => { destino.current = d; if (archivosInput.current) { archivosInput.current.multiple = !d.serie && !d.idBase; archivosInput.current.click(); } };

  const subir = async (archivos: File[], d: Destino = {}) => {
    if (archivos.length === 0 || ocupado || falloRef.current) return;
    setError(""); setResultados([]); setOcupado("Preparando…");
    await cola.current;
    if (falloRef.current) { setOcupado(""); return; }
    const salida: Resultado[] = [];
    const previas = new Set((actual.current?.planillas ?? []).map(p => p.id));
    for (const [i, archivo] of archivos.entries()) {
      setOcupado(`Analizando ${archivo.name}`); setAvance({ hechos: i, total: archivos.length });
      const form = new FormData();
      form.append("mes", String(mes)); form.append("año", String(año)); form.append("archivo", archivo);
      if (d.idBase) form.append("idBase", String(d.idBase));
      try {
        const { id, analisis: a } = await internoFetch<{ id: number; analisis: Planilla["analisis"] }>("entrega/mia/planillas", { method: "POST", body: form });
        const reemplaza = previas.has(id);
        previas.add(id);
        const otra = d.serie && (a.codDeis !== d.codDeis || a.serie.toUpperCase() !== d.serie.toUpperCase());
        salida.push({
          archivo: archivo.name, tipo: otra ? "aviso" : "ok",
          texto: (otra ? `se guardó, pero no es la serie ${d.serie} de ${d.nombre}. Corresponde a ` : "")
            + `${d.idBase ? "Complementaria" : a.nombreEstablecimiento} · Serie ${a.serie}${reemplaza ? " · reemplazó la planilla anterior" : ""} · ${a.errores.length ? plural(new Set(a.errores).size, "error", "errores") : "sin errores"}`,
        });
      } catch (err) { salida.push({ archivo: archivo.name, tipo: "error", texto: `no se guardó. ${mensaje(err)}` }); }
      setResultados([...salida]);
    }
    await cola.current;
    await cargar();
    setAvance(null); setOcupado("");
  };

  const borrar = async (p: Planilla, complementarias: number) => {
    if (!confirm(`¿Borrar ${p.nombreArchivo}?${complementarias ? ` También se ${complementarias === 1 ? "borrará su complementaria" : `borrarán sus ${complementarias} complementarias`}.` : ""}`)) return;
    setOcupado("Borrando…"); setError("");
    await cola.current;
    if (!falloRef.current) {
      try { await internoFetch(`entrega/mia/planillas/${p.id}`, { method: "DELETE" }); } catch (err) { setError(mensaje(err)); }
      await cargar();
    }
    setOcupado("");
  };

  const enviar = async () => {
    dialogo.current?.close();
    setOcupado("Enviando…"); setError("");
    await cola.current;
    if (!falloRef.current) {
      try {
        setEntrega(await internoFetch<Entrega>("entrega/mia/enviar", json("POST", { mes, año, faltantes: actual.current?.justificacionFaltantes, comentario })));
        setComentario(""); setResultados([]);
        window.scrollTo({ top: 0 });
      } catch (err) { setError(mensaje(err)); await cargar(); }
    }
    setOcupado("");
  };

  const descargarComprobante = (e: Entrega) => {
    const url = URL.createObjectURL(new Blob(["\uFEFF" + comprobante(e)], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `comprobante-REM-${e.sector}-${e.año}-${String(e.mes).padStart(2, "0")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const editable = entrega !== null && esEditable(entrega);
  const bloqueado = !!ocupado || fallo;

  // Toda la página recibe archivos: soltarlos fuera del recuadro haría que el navegador los abriera y saliera de aquí.
  useEffect(() => {
    const conArchivos = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const encima = (e: DragEvent) => { if (conArchivos(e)) { e.preventDefault(); setArrastrando(true); } };
    const fuera = (e: DragEvent) => { if (!e.relatedTarget) setArrastrando(false); };
    const soltar = (e: DragEvent) => { if (!conArchivos(e)) return; e.preventDefault(); setArrastrando(false); if (editable && !dialogo.current?.open) void subir([...e.dataTransfer!.files]); };
    const salir = (e: BeforeUnloadEvent) => { if (ocupado || guardando || fallo) e.preventDefault(); };
    window.addEventListener("dragover", encima); window.addEventListener("dragleave", fuera); window.addEventListener("drop", soltar); window.addEventListener("beforeunload", salir);
    return () => { window.removeEventListener("dragover", encima); window.removeEventListener("dragleave", fuera); window.removeEventListener("drop", soltar); window.removeEventListener("beforeunload", salir); };
  });

  const mostrar = (x: HTMLElement | null | undefined, enfocar = true) => {
    if (!x) return;
    const d = x.closest("details");
    if (d) d.open = true;
    x.scrollIntoView({ block: "center" });
    if (enfocar) x.focus({ preventScroll: true });
  };
  // Recorre lo pendiente en orden; lo ya resuelto deja de estar en la lista.
  const irAlSiguiente = () => {
    const lista = [...document.querySelectorAll<HTMLElement>("[data-pendiente]")];
    ultimoPendiente.current = lista[lista.indexOf(ultimoPendiente.current as HTMLElement) + 1] ?? lista[0] ?? null;
    mostrar(ultimoPendiente.current);
  };

  const añoActual = new Date().getFullYear();
  const otras = devueltas.filter(d => d.mes !== mes || d.año !== año);
  const faltantesPend = entrega ? faltantesSinJustificar(entrega) : [];
  const erroresPend = entrega ? entrega.planillas.reduce((n, p) => n + erroresSinJustificar(p).length, 0) : 0;
  const sinCorregir = entrega ? entrega.planillas.filter(p => p.requiereCambio) : [];
  const bases = entrega ? entrega.planillas.filter(p => p.idBase === null).length : 0;
  const listo = bases > 0 && faltantesPend.length === 0 && erroresPend === 0;
  const ultimaRevision = entrega?.eventos.filter(e => e.accion === "devuelta" || e.accion === "reabierta").at(-1);
  const periodo = `${MESES[mes - 1]} ${año}`;
  const fallidos = resultados.filter(r => r.tipo !== "ok"), guardados = resultados.filter(r => r.tipo === "ok");

  const pasos = entrega ? [
    { titulo: "Subir planillas", hecho: bases > 0 && faltantesPend.length === 0 && sinCorregir.length === 0, texto: `${entrega.esperadas.length - entrega.faltantes.length} de ${entrega.esperadas.length} subidas${faltantesPend.length ? ` · ${plural(faltantesPend.length, "pendiente")}` : ""}${sinCorregir.length ? ` · ${sinCorregir.length} por corregir` : ""}` },
    { titulo: "Justificar errores", hecho: bases > 0 && erroresPend === 0, texto: bases === 0 ? "Aparecen al subir" : erroresPend ? `${plural(erroresPend, "error", "errores")} por justificar` : "Nada por justificar" },
    { titulo: "Enviar", hecho: false, texto: listo && sinCorregir.length === 0 ? "Listo para enviar" : "Cuando no queden pendientes" },
  ] : [];
  const pasoActual = pasos.findIndex(p => !p.hecho);

  return <div className="flex flex-col gap-4">
    <div className="page-intro flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-3xl font-bold">Enviar REM</h1>
        <p>{entrega ? `Sector ${entrega.sector} \u00b7 ` : ""}<Link href="/EnviarREM/Correcciones" className="font-semibold underline">Corregir un REM ya enviado</Link></p>
      </div>
      <div className="flex gap-4 text-sm">
        <label className="flex flex-col gap-1 font-semibold">Mes de la estadística
          <select value={mes} disabled={bloqueado || guardando > 0} onChange={e => setPeriodo({ mes: Number(e.target.value), año })} className="rounded-md border px-3 py-2 font-normal" style={inputStyle}>
            {MESES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-semibold">Año
          <select value={año} disabled={bloqueado || guardando > 0} onChange={e => setPeriodo({ mes, año: Number(e.target.value) })} className="rounded-md border px-3 py-2 font-normal" style={inputStyle}>
            {[añoActual - 1, añoActual].map(a => <option key={a}>{a}</option>)}
          </select>
        </label>
      </div>
    </div>

    {otras.length > 0 && <div className="rounded-xl p-4 text-sm" style={{ background: "var(--warning-bg)", color: "var(--warning-text)" }}>
      Tiene entregas devueltas por corregir:{" "}
      {otras.map(d => <button key={`${d.mes}-${d.año}`} type="button" disabled={bloqueado} onClick={() => setPeriodo(d)} className="mr-2 font-semibold underline">{MESES[d.mes - 1]} {d.año}</button>)}
    </div>}

    {error && !fallo && <p role="alert" className="rounded-xl p-4 text-sm" style={{ background: "var(--error-bg)", color: "var(--error-dark)" }}>{error}</p>}
    {!entrega && !error && <p className="flex items-center gap-2 text-sm" style={suave}><Loader2 size={16} className="animate-spin" aria-hidden />Cargando…</p>}

    {entrega && <>
      <section className="rounded-xl border p-5" style={tarjeta}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-bold">{periodo}</h2>
            <span className="rounded-full px-3 py-1 text-sm font-semibold" style={{ background: ESTADOS[entrega.estado].bg, color: ESTADOS[entrega.estado].color }}>{ESTADOS[entrega.estado].label}</span>
          </div>
          {!editable && entrega.enviadaEn && <Button variant="outline" onClick={() => descargarComprobante(entrega)}><Download aria-hidden />Descargar comprobante</Button>}
        </div>
        {entrega.estado === "enviada" && <p className="mt-3 text-sm">Enviada el {fechaHora(entrega.enviadaEn)}. El departamento la está revisando; no se puede modificar hasta que la devuelva.</p>}
        {entrega.estado === "aceptada" && <p className="mt-3 text-sm">Aceptada el {fechaHora(entrega.aceptadaEn)}. Para corregir datos, use «Corregir un REM ya enviado».</p>}
        {!editable && <p className="mt-1 text-sm" style={suave}>{entrega.esperadas.length - entrega.faltantes.length} de {entrega.esperadas.length} planillas esperadas</p>}
        {entrega.estado === "devuelta" && <div className="mt-3 rounded-lg p-3 text-sm" style={{ background: "var(--warning-bg)", color: "var(--warning-text)" }}>
          <p className="whitespace-pre-wrap">{ultimaRevision?.comentario ?? "El departamento dejó observaciones en las planillas marcadas."}</p>
          {sinCorregir.length > 0 && <>
            <p className="mt-2 font-semibold">Por corregir:</p>
            <ul className="list-inside list-disc">{sinCorregir.map(p => <li key={p.id}>
              <button type="button" className="text-left font-semibold underline" onClick={() => mostrar(document.getElementById(`planilla-${p.id}`), false)}>{p.analisis.nombreEstablecimiento} · Serie {p.serie}{p.idBase ? " (complementaria)" : ""}</button></li>)}
            </ul>
          </>}
        </div>}
        {editable && <ol className="mt-4 grid gap-3 sm:grid-cols-3">{pasos.map((p, i) => {
          const es = i === pasoActual;
          return <li key={p.titulo} aria-current={es ? "step" : undefined} className="flex items-center gap-3 rounded-lg p-3 text-sm" style={{ background: es ? "var(--accent-light)" : "var(--background)" }}>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full font-bold" style={p.hecho ? { background: "var(--success)", color: "white" } : es ? { background: "var(--primary)", color: "white" } : { background: "var(--border)", color: "var(--text)" }}>{p.hecho ? <Check size={16} role="img" aria-label="Listo" /> : i + 1}</span>
            <span><strong className="block">{p.titulo}</strong><span style={suave}>{p.texto}</span></span>
          </li>;
        })}</ol>}
      </section>

      {editable && <section>
        <button type="button" disabled={bloqueado} onClick={() => elegir()}
          className={`flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 text-sm disabled:opacity-60 ${bases ? "py-5" : "py-10"}`}
          style={{ borderColor: arrastrando ? "var(--primary)" : "var(--border)", background: arrastrando ? "var(--accent-light)" : "var(--surface)" }}>
          {ocupado ? <Loader2 size={24} className="animate-spin" aria-hidden /> : <Upload size={24} style={{ color: "var(--primary)" }} aria-hidden />}
          <span className="text-base font-semibold" aria-live="polite">{arrastrando ? "Suelte las planillas" : ocupado || "Arrastre aquí todas las planillas .xlsm, o haga clic para elegirlas"}</span>
          {avance && avance.total > 1 ? <><progress value={avance.hechos} max={avance.total} className="w-full max-w-sm" aria-label="Avance de la subida" /><span style={suave}>{avance.hechos + 1} de {avance.total}</span></>
            : <span style={suave}>Puede subir varias a la vez: cada una se ubica sola en su establecimiento y serie.</span>}
        </button>
        <input ref={archivosInput} type="file" accept=".xlsm" multiple hidden onChange={e => { const f = [...(e.target.files ?? [])]; e.target.value = ""; void subir(f, destino.current); }} />
      </section>}

      {resultados.length > 0 && <section className="flex flex-col gap-2 text-sm" aria-live="polite">
        {fallidos.map((r, i) => <p key={i} className="flex items-start gap-2 rounded-lg p-3" style={r.tipo === "error" ? { background: "var(--error-bg)", color: "var(--error-dark)" } : { background: "var(--warning-bg)", color: "var(--warning-text)" }}>
          {r.tipo === "error" ? <XCircle size={16} className="mt-0.5 shrink-0" aria-hidden /> : <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />}
          <span className="min-w-0 break-words"><strong>{r.archivo}</strong>: {r.texto}</span>
        </p>)}
        {guardados.length > 0 && <details open={guardados.length <= 3} className="rounded-lg p-3" style={{ background: "var(--success-bg)", color: "var(--success-text)" }}>
          <summary className="cursor-pointer font-semibold">{plural(guardados.length, "planilla guardada", "planillas guardadas")}</summary>
          <ul className="mt-1 flex flex-col gap-1">{guardados.map((r, i) => <li key={i} className="break-words"><strong>{r.archivo}</strong>: {r.texto}</li>)}</ul>
        </details>}
      </section>}

      {agrupar(entrega).map(g => {
        const listas = g.series.filter(f => f.planilla ? [f.planilla, ...f.complementarias].every(p => !erroresSinJustificar(p).length && !p.requiereCambio) : !!f.esperada && !!entrega.justificacionFaltantes[claveFaltante(f.esperada)]?.trim()).length;
        const completo = listas === g.series.length;
        return <section key={g.id} className="rounded-xl border p-5" style={tarjeta}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 className="font-bold">{g.nombre} <span className="text-sm font-normal" style={suave}>{g.codDeis}</span></h2>
            {editable && <span className="flex items-center gap-1 text-sm" style={completo ? { color: "var(--success-text)" } : suave}>{completo && <CheckCircle2 size={14} aria-hidden />}{completo ? "Completo" : `${listas} de ${g.series.length} listas`}</span>}
          </div>
          <ul className="mt-2 divide-y" style={{ borderColor: "var(--border)" }}>{g.series.map(f => (
            <li key={f.serie} className="py-3"><FilaPlanillas fila={f} nombre={g.nombre} editable={editable} ocupado={bloqueado} faltante={f.esperada ? entrega.justificacionFaltantes[claveFaltante(f.esperada)] ?? "" : ""}
              otrasFaltantes={faltantesPend.filter(x => x.serie === f.serie && x.idEstablecimiento !== g.id).length}
              onFaltante={(t, aTodas) => f.esperada && justificarFaltante(f.esperada, t, aTodas)} onJustificar={justificarError} onBorrar={borrar}
              onSubir={() => elegir({ serie: f.serie, codDeis: g.codDeis, nombre: g.nombre })} onComplementaria={id => elegir({ idBase: id })} /></li>))}
          </ul>
        </section>;
      })}

      {editable && <section className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 shadow-lg" style={tarjeta}>
        <div className="text-sm" aria-live="polite">
          {fallo ? <p role="alert" style={{ color: "var(--error-dark)" }}>{error}</p> : <>
            <p className="font-semibold">{listo && sinCorregir.length === 0 ? "Todo listo para enviar" : bases === 0 ? "Suba al menos una planilla" : `Por resolver: ${[sinCorregir.length && plural(sinCorregir.length, "planilla por corregir", "planillas por corregir"), faltantesPend.length && plural(faltantesPend.length, "planilla sin subir", "planillas sin subir"), erroresPend && plural(erroresPend, "error por justificar", "errores por justificar")].filter(Boolean).join(", ")}`}</p>
            <p className="flex items-center gap-1" style={suave}>{guardando > 0 ? <><Loader2 size={13} className="animate-spin" aria-hidden />Guardando…</> : "Lo que sube y escribe queda guardado; puede seguir después."}</p>
          </>}
        </div>
        {fallo ? <Button size="lg" onClick={guardarTodo}><RotateCcw aria-hidden />Reintentar</Button>
          : listo && sinCorregir.length > 0 ? <div className="flex flex-wrap gap-2"><Button size="lg" variant="outline" disabled={bloqueado} onClick={() => dialogo.current?.showModal()}><Send aria-hidden />Enviar sin corregir</Button><Button size="lg" onClick={irAlSiguiente}><ArrowDown aria-hidden />Ir al siguiente pendiente</Button></div>
          : listo ? <Button size="lg" disabled={bloqueado} onClick={() => dialogo.current?.showModal()}><Send aria-hidden />Enviar al departamento</Button>
            : bases === 0 ? <Button size="lg" disabled={bloqueado} onClick={() => elegir()}><Upload aria-hidden />Elegir planillas</Button>
              : <Button size="lg" onClick={irAlSiguiente}><ArrowDown aria-hidden />Ir al siguiente pendiente</Button>}
      </section>}

      {entrega.eventos.length > 0 && <div className="rounded-xl border p-5 text-sm" style={tarjeta}><Historial eventos={entrega.eventos} /></div>}

      <dialog ref={dialogo} aria-labelledby="titulo-envio" className="m-auto w-full max-w-lg rounded-xl border p-6 backdrop:bg-black/40" style={{ ...tarjeta, color: "var(--text)" }}>
        <h2 id="titulo-envio" className="text-lg font-bold">Enviar {periodo}</h2>
        <ul className="mt-3 list-inside list-disc text-sm">
          <li>{plural(bases, "planilla subida", "planillas subidas")}{entrega.planillas.length > bases ? ` y ${plural(entrega.planillas.length - bases, "complementaria")}` : ""}.</li>
          {entrega.faltantes.length > 0 && <li>{plural(entrega.faltantes.length, "planilla que no se envía", "planillas que no se envían")}, con su motivo.</li>}
          {sinCorregir.length > 0 && <li style={{ color: "var(--warning-text)" }}>{plural(sinCorregir.length, "planilla observada", "planillas observadas")} que no ha reemplazado.</li>}
        </ul>
        <label className="mt-4 flex flex-col gap-1 text-sm font-semibold">Comentario para el departamento (opcional)
          <textarea value={comentario} maxLength={2000} rows={3} onChange={e => setComentario(e.target.value)} className="rounded-md border px-3 py-2 font-normal" style={inputStyle} />
        </label>
        <p className="mt-3 text-sm" style={suave}>Al enviar, la entrega queda bloqueada hasta que el departamento la revise.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button size="lg" variant="outline" onClick={() => dialogo.current?.close()}>Volver</Button>
          <Button size="lg" disabled={!listo || bloqueado} onClick={() => void enviar()}><Send aria-hidden />Enviar</Button>
        </div>
      </dialog>
    </>}
  </div>;
}
