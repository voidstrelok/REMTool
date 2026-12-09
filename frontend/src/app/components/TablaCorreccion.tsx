"use client";

import { useMemo, useRef, type ClipboardEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { actualesIniciales, base, desplazar, diferencias, leerNumero, leerPegado, recalcularTotales, type SeccionCorreccion } from "@/lib/correccion";
import "../ConsultarREM/ConsultarREM.css";

const marcar = (td: HTMLElement, cambiado: boolean, antes: number) => {
  td.classList.toggle("correccion-cambio", cambiado);
  td.title = cambiado ? `Antes: ${antes}` : "";
};

/**
 * Tabla de una sección con los valores corregidos resaltados. Editable: al entrar a una celda se vacía y su valor
 * queda como placeholder (si se sale sin escribir, lo recupera); los totales se recalculan al escribir y al salir
 * de la celda se llama a onGuardar con todas las diferencias. Pegar un rango de Excel lo reparte desde la celda
 * activa por coordenada. La tabla se arma una vez por sección; lo que se escribe vive en el DOM (React no la vuelve a pintar).
 */
export default function TablaCorreccion({ seccion: s, editable = false, onGuardar }: {
  seccion: SeccionCorreccion; editable?: boolean; onGuardar?: (valores: Record<string, number>) => Promise<boolean>;
}) {
  const contenedor = useRef<HTMLDivElement>(null);
  const actuales = useRef<Record<string, number>>({});
  const enviado = useRef("");

  // Objeto memoizado: React 19 compara dangerouslySetInnerHTML por referencia y reescribiría la tabla (borrando lo escrito) en cada render.
  const html = useMemo(() => {
    actuales.current = actualesIniciales(s);
    enviado.current = JSON.stringify(diferencias(s, actuales.current));
    if (typeof window === "undefined") return { __html: s.html };
    const doc = new DOMParser().parseFromString(s.html, "text/html");
    const editables = new Set(s.editables);
    const totales = recalcularTotales(s, actuales.current);
    doc.querySelectorAll<HTMLElement>("td[data-celda]").forEach(td => {
      const c = td.dataset.celda!;
      const valor = totales[c] ?? actuales.current[c];
      if (valor !== undefined) { td.textContent = String(valor); marcar(td, valor !== base(s, c), base(s, c)); }
      else if (c in s.valores) td.textContent = s.valores[c];
      if (editable && editables.has(c)) { td.contentEditable = "true"; td.inputMode = "numeric"; td.dataset.previo = String(base(s, c)); }
    });
    return { __html: doc.body.innerHTML };
    // Editable: no se rearma al guardar (perdería el foco); sólo lectura: se rearma si llegan cambios nuevos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.html, editable, editable ? null : s.cambios]);

  const celda = (e: SyntheticEvent) => (e.target as HTMLElement).closest<HTMLElement>("td[contenteditable]");

  /** Lee el texto de la celda. Vacía = valor original (data-previo, también el placeholder). */
  const aplicar = (td: HTMLElement) => {
    const c = td.dataset.celda!;
    const n = leerNumero(td.textContent ?? "");
    td.classList.toggle("correccion-invalida", n === null);
    if (n === null) { td.title = "Sólo números enteros, sin signos"; return; }
    actuales.current[c] = n === "" ? Number(td.dataset.previo ?? actuales.current[c]) : n;
    marcar(td, actuales.current[c] !== base(s, c), base(s, c));
  };

  const recalcular = () => {
    for (const [t, v] of Object.entries(recalcularTotales(s, actuales.current))) {
      const total = contenedor.current?.querySelector<HTMLElement>(`td[data-celda="${t}"]`);
      if (total) { total.textContent = String(v); marcar(total, v !== base(s, t), base(s, t)); }
    }
  };

  const alEntrar = (e: SyntheticEvent) => {
    const td = celda(e);
    if (!td || td.dataset.entrada !== undefined) return;
    const c = td.dataset.celda!;
    td.dataset.entrada = String(actuales.current[c]); // para Esc
    // Sin corregir: se vacía y el original queda de placeholder. Ya corregida: se edita normal.
    if (actuales.current[c] === base(s, c) || td.classList.contains("correccion-invalida")) {
      td.textContent = "";
      aplicar(td); // quita una marca de inválida que hubiera quedado
      recalcular();
    }
  };

  const alEscribir = (e: SyntheticEvent) => {
    const td = celda(e);
    if (td) { aplicar(td); recalcular(); }
  };

  const alSalir = async (e: SyntheticEvent) => {
    const td = celda(e);
    if (!td) return;
    if (!td.classList.contains("correccion-invalida")) td.textContent = String(actuales.current[td.dataset.celda!]); // vacía → valor previo; "1.234" → 1234
    delete td.dataset.entrada;
    if (!onGuardar || contenedor.current?.querySelector(".correccion-invalida")) return;
    const d = diferencias(s, actuales.current);
    const json = JSON.stringify(d);
    if (json === enviado.current) return;
    enviado.current = json;
    if (!(await onGuardar(d))) enviado.current = ""; // falló: se reintenta al salir de otra celda
  };

  const alTeclear = (e: KeyboardEvent) => {
    const td = celda(e);
    if (!td) return;
    if (e.key === "Escape") { td.textContent = td.dataset.entrada ?? ""; aplicar(td); recalcular(); }
    if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); td.blur(); }
  };

  // Un rango copiado de Excel se reparte desde la celda activa por coordenada (vacío = 0); sólo texto, sin formato.
  const alPegar = (e: ClipboardEvent) => {
    const td = celda(e);
    if (!td) return;
    e.preventDefault();
    const origen = td.dataset.celda!;
    leerPegado(e.clipboardData.getData("text/plain")).forEach((fila, i) => fila.forEach((valor, j) => {
      const destino = i || j ? contenedor.current?.querySelector<HTMLElement>(`td[contenteditable][data-celda="${desplazar(origen, i, j)}"]`) : td;
      if (!destino) return; // fórmula, total o fuera de la sección
      destino.textContent = valor.trim() || "0";
      aplicar(destino);
    }));
    recalcular();
  };

  return <div ref={contenedor} className="consulta-rem-tabla" onFocus={alEntrar} onInput={alEscribir} onBlur={e => void alSalir(e)}
    onKeyDown={alTeclear} onPaste={alPegar} dangerouslySetInnerHTML={html} />;
}
