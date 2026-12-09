"use client";

import { useMemo, useRef, type ClipboardEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { actualesIniciales, base, diferencias, recalcularTotales, type SeccionCorreccion } from "@/lib/correccion";
import "../ConsultarREM/ConsultarREM.css";

const marcar = (td: HTMLElement, cambiado: boolean, antes: number) => {
  td.classList.toggle("correccion-cambio", cambiado);
  td.title = cambiado ? `Antes: ${antes}` : "";
};

/**
 * Tabla de una sección con los valores corregidos resaltados. Editable: se escribe en las celdas de dato,
 * los totales se recalculan al escribir y al salir de la celda se llama a onGuardar con todas las diferencias.
 * La tabla se arma una vez por sección; lo que se escribe vive en el DOM (React no la vuelve a pintar).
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
      if (editable && editables.has(c)) { td.contentEditable = "true"; td.inputMode = "numeric"; }
    });
    return { __html: doc.body.innerHTML };
    // Editable: no se rearma al guardar (perdería el foco); sólo lectura: se rearma si llegan cambios nuevos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.html, editable, editable ? null : s.cambios]);

  const celda = (e: SyntheticEvent) => (e.target as HTMLElement).closest<HTMLElement>("td[contenteditable]");

  const alEscribir = (e: SyntheticEvent) => {
    const td = celda(e);
    if (!td) return;
    const c = td.dataset.celda!;
    const texto = (td.textContent ?? "").trim().replace(/\./g, "");
    const valido = /^\d*$/.test(texto);
    td.classList.toggle("correccion-invalida", !valido);
    td.title = valido ? td.title : "Sólo números enteros, sin signos";
    if (!valido) return;
    actuales.current[c] = Number(texto || 0);
    marcar(td, actuales.current[c] !== base(s, c), base(s, c));
    for (const [t, v] of Object.entries(recalcularTotales(s, actuales.current))) {
      const total = contenedor.current?.querySelector<HTMLElement>(`td[data-celda="${t}"]`);
      if (total) { total.textContent = String(v); marcar(total, v !== base(s, t), base(s, t)); }
    }
  };

  const alSalir = async (e: SyntheticEvent) => {
    const td = celda(e);
    if (!td || !onGuardar || contenedor.current?.querySelector(".correccion-invalida")) return;
    if (!(td.textContent ?? "").trim()) td.textContent = "0";
    const d = diferencias(s, actuales.current);
    const json = JSON.stringify(d);
    if (json === enviado.current) return;
    enviado.current = json;
    if (!(await onGuardar(d))) enviado.current = ""; // falló: se reintenta al salir de otra celda
  };

  const alTeclear = (e: KeyboardEvent) => {
    if (e.key === "Enter" && celda(e)) { e.preventDefault(); (e.target as HTMLElement).blur(); }
  };

  // Pegar sólo texto: el formato de Excel rompería la celda.
  const alPegar = (e: ClipboardEvent) => {
    if (!celda(e)) return;
    e.preventDefault();
    document.execCommand("insertText", false, e.clipboardData.getData("text/plain").trim());
  };

  return <div ref={contenedor} className="consulta-rem-tabla" onInput={alEscribir} onBlur={e => void alSalir(e)} onKeyDown={alTeclear} onPaste={alPegar}
    dangerouslySetInnerHTML={html} />;
}
