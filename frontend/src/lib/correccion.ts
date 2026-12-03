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
  disponibles: { id: number; hoja: string; nombre: string }[];
  secciones: SeccionCorreccion[];
  eventos: Evento[];
}

export interface ResumenCorreccion {
  id: number; sector: string; codDeis: string; establecimiento: string; serie: string; mes: number; año: number;
  estado: EstadoEntrega; creadoEn: string; enviadaEn: string | null; aceptadaEn: string | null; secciones: number; celdas: number;
}

export interface OpcionEstablecimiento { id: number; codDeis: string; nombre: string; series: string[] }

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

export const totalCambios = (c: Correccion) => c.secciones.reduce((n, s) => n + Object.keys(s.cambios).length, 0);
