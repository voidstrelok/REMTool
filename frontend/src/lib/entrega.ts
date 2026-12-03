// Entrega mensual de un sector (api/Controllers/EntregaController.cs).
import type { PanelEntry } from "./hooks/usePanelREM";

export type EstadoEntrega = "preparacion" | "enviada" | "devuelta" | "aceptada";

export interface Esperada { idEstablecimiento: number; codDeis: string; establecimiento: string; serie: string }

export interface Planilla {
  id: number;
  idEstablecimiento: number;
  idBase: number | null;
  serie: string;
  version: string;
  nombreArchivo: string;
  sha256: string;
  analisis: {
    codDeis: string; nombreEstablecimiento: string; idSector: number; nombreSector: string;
    serie: string; version: string; mes: number; año: number; incluidoEnResumen: boolean;
    validaciones: { campo: string; esperado: string; encontrado: string; mensaje: string }[];
    errores: string[]; advertencias: string[]; datos: { prestacion: string; valores: string[] }[];
  };
  justificaciones: Record<string, string>;
  observacion: string | null;
  requiereCambio: boolean;
  tieneArchivo: boolean;
  subidoPor: string;
  subidoEn: string;
}

export interface Evento { usuario: string; accion: string; comentario: string | null; fecha: string }

export interface Entrega {
  id: number | null;
  idSector: number;
  sector: string;
  mes: number;
  año: number;
  estado: EstadoEntrega;
  enviadaEn?: string | null;
  aceptadaEn?: string | null;
  esperadas: Esperada[];
  faltantes: Esperada[];
  justificacionFaltantes: Record<string, string>;
  planillas: Planilla[];
  eventos: Evento[];
}

export const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

export const ESTADOS: Record<EstadoEntrega, { label: string; color: string; bg: string }> = {
  preparacion: { label: "En preparación", color: "var(--text)", bg: "var(--border-light)" },
  enviada: { label: "Enviada, en revisión", color: "var(--primary)", bg: "var(--accent-light)" },
  devuelta: { label: "Devuelta con observaciones", color: "var(--warning-text)", bg: "var(--warning-bg)" },
  aceptada: { label: "Aceptada", color: "var(--success-text)", bg: "var(--success-bg)" },
};

export const ACCIONES: Record<string, string> = {
  subida: "subió una planilla", complementaria: "adjuntó una complementaria", borrada: "borró una planilla",
  enviada: "envió la entrega", devuelta: "devolvió la entrega", reabierta: "reabrió la entrega", aceptada: "aceptó la entrega",
  correccion_creada: "inició la corrección", correccion_enviada: "envió la corrección para revisión",
  correccion_devuelta: "devolvió la corrección", correccion_aceptada: "aceptó la corrección",
};

export const esEditable = (e: Entrega) => e.estado === "preparacion" || e.estado === "devuelta";

/** Misma clave que ClaveFaltante en la API. */
export const claveFaltante = (f: Esperada) => `${f.codDeis}|${f.serie}`;

export const plural = (n: number, uno: string, varios = `${uno}s`) => `${n} ${n === 1 ? uno : varios}`;

const vacio = (s?: string) => !s?.trim();

export const erroresSinJustificar = (p: Planilla) =>
  [...new Set(p.analisis.errores)].filter(e => vacio(p.justificaciones[e]));

export const faltantesSinJustificar = (e: Entrega) =>
  e.faltantes.filter(f => vacio(e.justificacionFaltantes[claveFaltante(f)]));

export interface FilaSerie { serie: string; esperada: Esperada | null; planilla: Planilla | null; complementarias: Planilla[] }
export interface GrupoEstablecimiento { id: number; nombre: string; codDeis: string; series: FilaSerie[] }

/** Establecimientos con sus series: las esperadas más lo que se subió sin estar configurado como esperado. */
export function agrupar(e: Entrega): GrupoEstablecimiento[] {
  const grupos = new Map<number, GrupoEstablecimiento>();
  const grupo = (id: number, nombre: string, codDeis: string) => {
    if (!grupos.has(id)) grupos.set(id, { id, nombre, codDeis, series: [] });
    return grupos.get(id)!;
  };
  const bases = e.planillas.filter(p => p.idBase === null);
  const misma = (p: Planilla, x: Esperada) => p.idEstablecimiento === x.idEstablecimiento && p.serie.toUpperCase() === x.serie.toUpperCase();
  const fila = (serie: string, esperada: Esperada | null, planilla: Planilla | null): FilaSerie =>
    ({ serie, esperada, planilla, complementarias: planilla ? e.planillas.filter(p => p.idBase === planilla.id) : [] });

  for (const x of e.esperadas)
    grupo(x.idEstablecimiento, x.establecimiento, x.codDeis).series.push(fila(x.serie, x, bases.find(p => misma(p, x)) ?? null));
  for (const p of bases.filter(p => !e.esperadas.some(x => misma(p, x))))
    grupo(p.idEstablecimiento, p.analisis.nombreEstablecimiento, p.analisis.codDeis).series.push(fila(p.serie, null, p));
  return [...grupos.values()];
}

/** Período por defecto: el mes anterior. */
export function periodoAnterior(hoy = new Date()) {
  const d = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  return { mes: d.getMonth() + 1, año: d.getFullYear() };
}

export const fechaHora = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short", hourCycle: "h23" }) : "";

export function comprobante(e: Entrega): string {
  const nombres = new Map(agrupar(e).map(g => [g.id, g.nombre]));
  return [
    "COMPROBANTE DE ENVÍO DE ESTADÍSTICAS REM",
    `Sector: ${e.sector}`,
    `Período: ${MESES[e.mes - 1]} ${e.año}`,
    `Enviado: ${fechaHora(e.enviadaEn)}`,
    `Estado: ${ESTADOS[e.estado].label}${e.aceptadaEn && e.estado === "aceptada" ? ` (${fechaHora(e.aceptadaEn)})` : ""}`,
    "",
    "PLANILLAS",
    ...e.planillas.map(p => `- ${nombres.get(p.idEstablecimiento) ?? p.analisis.codDeis} · Serie ${p.serie}${p.idBase ? " (complementaria)" : ""} · ${p.nombreArchivo} · ${fechaHora(p.subidoEn)}\r\n  SHA-256: ${p.sha256}`),
    ...(e.faltantes.length ? ["", "FALTANTES JUSTIFICADAS", ...e.faltantes.map(f => `- ${f.establecimiento} · Serie ${f.serie}: ${e.justificacionFaltantes[claveFaltante(f)] ?? ""}`)] : []),
  ].join("\r\n");
}

/** Fila de GET entrega: una por sector, tenga o no entrega en el período. */
export interface ResumenEntrega {
  idSector: number; sector: string; id: number | null; estado: EstadoEntrega | "sin iniciar";
  enviadaEn: string | null; aceptadaEn: string | null; esperadas: number; recibidas: number;
}

export const panelKey = (serie: string, codDeis: string, mes: number, año: number) => `${serie}_${codDeis}_${mes}_${año}`;

/** Planillas de una entrega como entradas del Panel REM, con las complementarias dentro de su base. */
export function entradasPanel(e: Entrega): PanelEntry[] {
  const entrada = (p: Planilla) => ({ ...p.analisis, nombreArchivo: p.nombreArchivo, fechaSubida: p.subidoEn, justificaciones: p.justificaciones });
  return e.planillas.filter(p => p.idBase === null).map(p => ({
    ...entrada(p),
    key: panelKey(p.analisis.serie, p.analisis.codDeis, e.mes, e.año),
    contexto: { mes: e.mes, año: e.año },
    deEntrega: true,
    complementarias: e.planillas.filter(c => c.idBase === p.id).map(c => ({ ...entrada(c), key: `planilla_${c.id}` })),
  }));
}

/** Las planillas enviadas por el sector reemplazan a las revisadas en este navegador, para no sumar dos veces. */
export function unirEntradas(locales: PanelEntry[], deEntregas: PanelEntry[]): PanelEntry[] {
  const claves = new Set(deEntregas.map(x => x.key));
  return [...locales.filter(x => !claves.has(x.key)), ...deEntregas];
}
