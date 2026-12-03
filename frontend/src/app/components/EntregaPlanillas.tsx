"use client";

import { ReactNode, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Circle, FileText, MinusCircle, Paperclip, RefreshCw, Trash2, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ACCIONES, erroresSinJustificar, fechaHora, plural, type Evento, type FilaSerie, type Planilla } from "@/lib/entrega";
import { inputStyle } from "../Interno/InternoGate";

// Detalle de una entrega, común a Enviar REM (sector) y Panel REM (departamento).
export const tarjeta = { background: "var(--surface)", borderColor: "var(--border)" };
export const suave = { color: "var(--text-light)" };
const nada = () => {};
const MOTIVOS = ["Sin prestaciones este mes", "El establecimiento no realiza esta serie"];

export function Historial({ eventos }: { eventos: Evento[] }) {
  if (eventos.length === 0) return null;
  return <details>
    <summary className="cursor-pointer font-bold">Historial ({eventos.length})</summary>
    <ol className="mt-3 flex flex-col gap-2">{[...eventos].reverse().map((ev, i) => (
      <li key={i}><span style={suave}>{fechaHora(ev.fecha)}</span> · <strong>{ev.usuario}</strong> {ACCIONES[ev.accion] ?? ev.accion}{ev.comentario && <span className="block whitespace-pre-wrap break-words" style={suave}>{ev.comentario}</span>}</li>))}
    </ol>
  </details>;
}

type Justificar = (id: number, clave: string, texto: string) => void;

/** Una serie de un establecimiento: la planilla con sus complementarias, o el motivo por el que falta. */
export function FilaPlanillas({ fila, nombre, editable = false, ocupado = false, faltante, otrasFaltantes = 0, onFaltante = nada, onJustificar = nada, onSubir = nada, onBorrar = nada, onComplementaria = nada, revision }: {
  fila: FilaSerie; nombre: string; editable?: boolean; ocupado?: boolean; faltante: string;
  /** Otras planillas de la misma serie que faltan y no tienen motivo. */
  otrasFaltantes?: number;
  onFaltante?: (texto: string, aTodas: boolean) => void;
  onJustificar?: Justificar;
  onSubir?: () => void;
  onBorrar?: (p: Planilla, complementarias: number) => void;
  onComplementaria?: (idBase: number) => void;
  /** Lo que agrega el departamento bajo cada planilla. */
  revision?: (p: Planilla) => ReactNode;
}) {
  const { planilla: p, complementarias } = fila;
  if (!p) return <Faltante serie={fila.serie} nombre={nombre} motivo={faltante} editable={editable} ocupado={ocupado} otras={otrasFaltantes} onMotivo={onFaltante} onSubir={onSubir} />;
  return <div className="flex flex-col gap-3">
    <DetallePlanilla p={p} titulo={`Serie ${fila.serie}`} editable={editable} ocupado={ocupado} noEsperada={!fila.esperada} onJustificar={onJustificar} onSubir={onSubir}
      onBorrar={() => onBorrar(p, complementarias.length)} onComplementaria={() => onComplementaria(p.id)} revision={revision} />
    {complementarias.map(c => <div key={c.id} className="ml-3 border-l-2 pl-3 sm:ml-6" style={{ borderColor: "var(--border)" }}>
      <DetallePlanilla p={c} titulo="Complementaria" editable={editable} ocupado={ocupado} onJustificar={onJustificar} onBorrar={() => onBorrar(c, 0)} revision={revision} />
    </div>)}
  </div>;
}

function Faltante({ serie, nombre, motivo, editable, ocupado, otras, onMotivo, onSubir }: {
  serie: string; nombre: string; motivo: string; editable: boolean; ocupado: boolean; otras: number;
  onMotivo: (texto: string, aTodas: boolean) => void; onSubir: () => void;
}) {
  const [editando, setEditando] = useState(false);
  const [aTodas, setATodas] = useState(false);
  const cerrar = (texto: string) => { if (texto) onMotivo(texto, aTodas); setEditando(false); setATodas(false); };
  const Icono = motivo ? MinusCircle : Circle;
  return <div className="text-sm">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Icono size={18} style={suave} aria-hidden />
      <span className="w-20 font-semibold">Serie {serie}</span>
      <span className="min-w-40 flex-1 break-words" style={suave}>{motivo && !editando ? <>No se envía: <span className="italic">{motivo}</span></> : editable ? "Falta subir" : "Sin subir"}</span>
      {editable && !editando && <span className="flex flex-wrap gap-2">
        {!motivo && <Button variant="outline" disabled={ocupado} data-pendiente aria-label={`Subir la serie ${serie} de ${nombre}`} onClick={onSubir}><Upload aria-hidden />Subir</Button>}
        <Button variant={motivo ? "ghost" : "outline"} aria-label={`${motivo ? "Cambiar el motivo de" : "Marcar como no enviada"} la serie ${serie} de ${nombre}`} onClick={() => setEditando(true)}>{motivo ? "Cambiar" : "No se envía"}</Button>
      </span>}
    </div>
    {editando && <div className="mt-2 flex flex-col gap-2 rounded-lg p-3 sm:ml-8" style={{ background: "var(--background)" }}>
      <p className="font-semibold">¿Por qué no se envía?</p>
      {otras > 0 && <label className="flex items-center gap-2"><input type="checkbox" checked={aTodas} onChange={e => setATodas(e.target.checked)} className="size-4" />Usar el mismo motivo en {otras === 1 ? "la otra planilla" : `las otras ${otras} planillas`} de la serie {serie} sin subir</label>}
      <div className="flex flex-wrap gap-2">{MOTIVOS.map(m => <Button key={m} variant="outline" className="h-auto min-h-8 whitespace-normal py-1 text-left" onClick={() => cerrar(m)}>{m}</Button>)}</div>
      <Justificacion valor={motivo} editable etiqueta={`Motivo por el que no se envía la serie ${serie} de ${nombre}`} placeholder="Otro motivo" onGuardar={t => onMotivo(t, false)} />
      <div className="flex gap-2">
        <Button onClick={() => cerrar(motivo)}>Listo</Button>
        {motivo && <Button variant="ghost" onClick={() => { onMotivo("", false); setEditando(false); }}>Quitar motivo</Button>}
      </div>
    </div>}
  </div>;
}

function DetallePlanilla({ p, titulo, editable, ocupado, noEsperada, onJustificar, onSubir, onBorrar, onComplementaria, revision }: {
  p: Planilla; titulo: string; editable: boolean; ocupado: boolean; noEsperada?: boolean;
  onJustificar: Justificar; onSubir?: () => void; onBorrar: () => void; onComplementaria?: () => void; revision?: (p: Planilla) => ReactNode;
}) {
  const errores = [...new Set(p.analisis.errores)], advertencias = [...new Set(p.analisis.advertencias)];
  const pendientes = erroresSinJustificar(p).length;
  // Sólo el estado inicial: si se cerrara al justificar el último error, la página saltaría bajo el cursor.
  const [abierto] = useState(pendientes > 0 || !!revision);
  const Icono = p.requiereCambio ? AlertTriangle : pendientes ? XCircle : CheckCircle2;
  const color = p.requiereCambio ? "var(--warning)" : pendientes ? "var(--error)" : "var(--success)";
  const estado = p.requiereCambio ? "Requiere cambio" : pendientes ? `${plural(pendientes, "error", "errores")} por justificar` : errores.length ? "Errores justificados" : "Sin errores";
  const colorTexto = p.requiereCambio ? "var(--warning-text)" : pendientes ? "var(--error-dark)" : "var(--success-text)";
  return <div id={`planilla-${p.id}`} tabIndex={-1} data-pendiente={editable && p.requiereCambio ? true : undefined} className="scroll-mt-24 text-sm outline-offset-4">
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
      <Icono size={18} className="mt-0.5 shrink-0" style={{ color }} aria-hidden />
      <div className="min-w-48 flex-1">
        <p><span className="font-semibold">{titulo}</span> <span className="ml-2 font-semibold" style={{ color: colorTexto }}>{estado}</span>
          <span style={suave}>{advertencias.length ? ` · ${plural(advertencias.length, "advertencia")}` : ""}{noEsperada ? " · no estaba entre las esperadas" : ""}</span></p>
        <p className="flex items-center gap-1" style={suave}><FileText size={13} className="shrink-0" aria-hidden /><span className="truncate" title={`SHA-256: ${p.sha256}`}>{p.nombreArchivo}</span><span className="shrink-0">· {fechaHora(p.subidoEn)}</span></p>
      </div>
      {editable && <span className="flex flex-wrap gap-1">
        {onSubir && <Button variant={p.requiereCambio ? "default" : "outline"} disabled={ocupado} aria-label={`Reemplazar ${p.nombreArchivo}`} title="Subir de nuevo esta planilla, corregida" onClick={onSubir}><RefreshCw aria-hidden />{p.requiereCambio ? "Subir corregida" : "Reemplazar"}</Button>}
        {onComplementaria && <Button variant="ghost" disabled={ocupado} title="Adjuntar otra planilla de la misma serie y versión; sus valores se suman a ésta" onClick={onComplementaria}><Paperclip aria-hidden />Complementaria</Button>}
        <Button size="icon" variant="ghost" disabled={ocupado} aria-label={`Borrar ${p.nombreArchivo}`} title="Borrar" onClick={onBorrar}><Trash2 aria-hidden /></Button>
      </span>}
    </div>
    <div className="sm:ml-8">
      {p.observacion && <p className="mt-2 whitespace-pre-wrap rounded-lg p-3" style={{ background: "var(--warning-bg)", color: "var(--warning-text)" }}><strong>Observación del departamento:</strong> {p.observacion}</p>}
      {errores.length > 0 && <details open={abierto} className="mt-2">
        <summary className="cursor-pointer font-semibold" style={{ color: pendientes ? "var(--error-dark)" : "var(--text)" }}>{plural(errores.length, "error", "errores")}{editable && pendientes > 0 && pendientes < errores.length ? ` · ${plural(errores.length - pendientes, "justificado")}` : ""}</summary>
        <Mensajes p={p} lista={errores} editable={editable} obligatorio onJustificar={onJustificar} />
      </details>}
      {advertencias.length > 0 && <details className="mt-2">
        <summary className="cursor-pointer font-semibold" style={{ color: "var(--warning-text)" }}>{plural(advertencias.length, "advertencia")}{editable ? " (comentario opcional)" : ""}</summary>
        <Mensajes p={p} lista={advertencias} editable={editable} onJustificar={onJustificar} />
      </details>}
      {revision && <div className="mt-2">{revision(p)}</div>}
    </div>
  </div>;
}

function Mensajes({ p, lista, editable, obligatorio = false, onJustificar }: { p: Planilla; lista: string[]; editable: boolean; obligatorio?: boolean; onJustificar: Justificar }) {
  const placeholder = obligatorio ? "Justificación: explique por qué el dato está así" : "Comentario (opcional)";
  return <ul className="mt-2 flex flex-col gap-3">{lista.map(m => {
    const valor = p.justificaciones[m] ?? "";
    return <li key={m}>
      <p className="mb-1 flex items-start gap-1.5"><span className="min-w-0 break-words">{m}</span>{obligatorio && valor && <Check size={16} className="mt-0.5 shrink-0" style={{ color: "var(--success)" }} role="img" aria-label="Justificado" />}</p>
      <Justificacion valor={valor} editable={editable} etiqueta={`${placeholder}. ${m}`} placeholder={placeholder} pendiente={obligatorio} onGuardar={t => onJustificar(p.id, m, t)} />
    </li>;
  })}</ul>;
}

/** Campo que guarda solo: un segundo después de dejar de escribir, o al salir. */
function Justificacion({ valor, editable, etiqueta, placeholder, pendiente = false, onGuardar }: { valor: string; editable: boolean; etiqueta: string; placeholder: string; pendiente?: boolean; onGuardar: (texto: string) => void }) {
  const campo = useRef<HTMLTextAreaElement>(null);
  const [texto, setTexto] = useState(valor);
  const guardar = () => { if (texto.trim() !== valor) onGuardar(texto.trim()); };
  // Mientras se escribe no se pisa el texto con lo guardado (perdería los espacios finales).
  useEffect(() => { if (document.activeElement !== campo.current) setTexto(valor); }, [valor]);
  // Sólo al cambiar el texto: si dependiera de `valor`, un guardado fallido se reintentaría sin fin.
  useEffect(() => { const t = setTimeout(guardar, 1000); return () => clearTimeout(t); }, [texto]);
  if (!editable) return valor ? <p className="whitespace-pre-wrap break-words italic" style={suave}>{valor}</p> : <p style={suave}>Sin justificación</p>;
  return <textarea ref={campo} rows={1} maxLength={2000} value={texto} aria-label={etiqueta} placeholder={placeholder} data-pendiente={pendiente && !valor ? true : undefined}
    onChange={e => setTexto(e.target.value)} onBlur={guardar}
    className="field-sizing-content min-h-9 w-full resize-y rounded-md border px-3 py-1.5" style={inputStyle} />;
}
