// Correcciones de REM ya enviados (api/Controllers/CorreccionController.cs).
import type { EstadoEntrega, Evento } from "./entrega";

export interface SeccionCorreccion {
  idSeccion: number;
  hoja: string;
  nombre: string;
  html: string;
  /** Valores actuales (antes de corregir), incluidos los totales. */
  valores: Record<string, string>;
  editables: string[];
  /** Celda total → celdas que suma. */
  totales: Record<string, string[]>;
  /** Celda → [antes, después]. */
  cambios: Record<string, [number, number]>;
  etiquetas: Record<string, string>;
}

export interface Correccion {
  id: number; idSector: number; sector: string; idEstablecimiento: number; codDeis: string; establecimiento: string;
  serie: string; version: string; mes: number; año: number; estado: EstadoEntrega; motivo: string | null;
  creadoPor: string; creadoEn: string; enviadaEn: string | null; aceptadaEn: string | null; tieneOriginal: boolean;
  /** Hay plantilla base para la versión de la planilla (descargas sobre plantilla). */
  tienePlantilla: boolean;
  disponibles: { id: number; hoja: string; nombre: string }[];
  secciones: SeccionCorreccion[];
  eventos: Evento[];
}

export interface ResumenCorreccion {
  id: number; sector: string; codDeis: string; establecimiento: string; serie: string; mes: number; año: number;
  estado: EstadoEntrega; creadoEn: string; enviadaEn: string | null; aceptadaEn: string | null; secciones: number; celdas: number;
}

/** Una planilla y hoja corregida del reporte de correcciones aceptadas. */
export interface FilaReporte { mes: number; archivo: string; version: string; hoja: string; celda: string; comentario: string }

export const COLUMNAS_REPORTE = ["MES", "ARCHIVO", "Versión", "HOJA", "CELDA", "COMENTARIO"];

/**
 * Reporte como texto tabulado para pegar en Excel, con encabezado. El comentario queda en una línea, sin comillas dobles
 * ni signos iniciales (= + - @): Excel los leería como varias celdas o como fórmula.
 */
export const textoReporte = (filas: FilaReporte[]): string =>
  [COLUMNAS_REPORTE, ...filas.map(f => [f.mes, f.archivo, f.version, f.hoja, f.celda,
    f.comentario.replace(/\s+/g, " ").replaceAll('"', "'").replace(/^[\s=+\-@]+/, "").trim()])]
    .map(f => f.join("\t")).join("\n");

export interface OpcionEstablecimiento { id: number; codDeis: string; nombre: string; series: string[] }

/** Secciones con datos de un .xlsm: celda → [valor actual, valor del archivo]. */
export interface ComparacionPlanilla {
  secciones: { idSeccion: number; valores: Record<string, [number, number]> }[];
  avisos: string[];
}

export type ModoCarga = "reemplazar" | "sumar";

/** Celdas que cambian al cargar una sección del archivo: su valor reemplaza al actual o se le suma. */
export const valoresCarga = (valores: Record<string, [number, number]>, modo: ModoCarga): Record<string, number> =>
  Object.fromEntries(Object.entries(valores)
    .map(([c, [actual, archivo]]) => [c, modo === "sumar" ? actual + archivo : archivo, actual] as const)
    .filter(([, nuevo, actual]) => nuevo !== actual).map(([c, nuevo]) => [c, nuevo]));

/** Valor actual de una celda que no es total. */
export const base = (s: SeccionCorreccion, celda: string) => Number(s.valores[celda] ?? 0) || 0;

/**
 * Totales con las celdas editadas: total original + (suma con los valores nuevos − suma con los originales).
 * Así un total que en el archivo incluye celdas fuera de la sección conserva esa parte.
 */
export function recalcularTotales(s: SeccionCorreccion, actuales: Record<string, number>): Record<string, number> {
  const suma = (celda: string, valor: (c: string) => number, camino: Set<string>): number => {
    const deps = s.totales[celda];
    if (!deps) return valor(celda);
    if (camino.has(celda)) return 0; // referencia circular
    const siguiente = new Set(camino).add(celda);
    return deps.reduce((n, d) => n + suma(d, valor, siguiente), 0);
  };
  const nuevo = (c: string) => actuales[c] ?? base(s, c);
  const original = (c: string) => base(s, c);
  return Object.fromEntries(Object.keys(s.totales).map(c => [c, base(s, c) + suma(c, nuevo, new Set()) - suma(c, original, new Set())]));
}

/** Valores de partida de las celdas editables: lo actual con los cambios ya guardados. */
export const actualesIniciales = (s: SeccionCorreccion): Record<string, number> =>
  Object.fromEntries(s.editables.map(c => [c, s.cambios[c]?.[1] ?? base(s, c)]));

/** Lo que se envía al guardar: sólo las celdas que difieren del valor actual. */
export const diferencias = (s: SeccionCorreccion, actuales: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(actuales).filter(([c, v]) => v !== base(s, c)));

/** Celda desplazada: desplazar("Z9", 1, 2) = "AB10". */
export function desplazar(celda: string, filas: number, columnas: number): string {
  const m = /^([A-Z]+)(\d+)$/i.exec(celda);
  if (!m) return "";
  let n = [...m[1].toUpperCase()].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) + columnas;
  let col = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) col = String.fromCharCode(65 + (n - 1) % 26) + col;
  return col + (Number(m[2]) + filas);
}

/** Texto copiado de Excel → filas de celdas (tabulador y salto de línea). */
export const leerPegado = (texto: string): string[][] =>
  texto.replace(/(\r?\n)+$/, "").split(/\r?\n/).map(f => f.split("\t"));

/** Texto de una celda → entero, "" si está vacía, null si no es válido. Acepta separador de miles con punto. */
export function leerNumero(texto: string): number | "" | null {
  const t = texto.replace(/[\s .]/g, "");
  return t === "" ? "" : /^\d+$/.test(t) ? Number(t) : null;
}

const normalizar = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Secciones cuya hoja + nombre contienen todas las palabras buscadas (sin tildes ni mayúsculas). */
export function filtrarSecciones<T extends { hoja: string; nombre: string }>(secciones: T[], texto: string): T[] {
  const palabras = normalizar(texto).split(/\s+/).filter(Boolean);
  return secciones.filter(s => { const t = normalizar(`${s.hoja} ${s.nombre}`); return palabras.every(p => t.includes(p)); });
}

export const totalCambios = (c: Correccion) => c.secciones.reduce((n, s) => n + Object.keys(s.cambios).length, 0);
