// Totales y diferencias de una corrección.
// Ejecutar: node --experimental-strip-types scripts/correccion.check.ts
import assert from "node:assert/strict";
import { actualesIniciales, desplazar, diferencias, filtrarSecciones, leerNumero, leerPegado, recalcularTotales, textoReporte, valoresCarga } from "../src/lib/correccion.ts";
import type { SeccionCorreccion } from "../src/lib/correccion.ts";

const s = {
  // B1 = A1 + A2; C1 = B1 + A3; D1 (original 100) suma A1 y una celda fuera de la sección.
  valores: { A1: "2", A2: "3", A3: "1", B1: "5", C1: "6", D1: "100" },
  editables: ["A1", "A2", "A3"],
  totales: { B1: ["A1", "A2"], C1: ["B1", "A3"], D1: ["A1", "Z9"], E1: ["E1"] },
  cambios: { A2: [3, 7] },
} as unknown as SeccionCorreccion;

const actuales = actualesIniciales(s);
assert.deepEqual(actuales, { A1: 2, A2: 7, A3: 1 });
assert.deepEqual(diferencias(s, actuales), { A2: 7 });

actuales.A1 = 4;
const t = recalcularTotales(s, actuales);
assert.equal(t.B1, 11);   // 4 + 7
assert.equal(t.C1, 12);   // anidado
assert.equal(t.D1, 102);  // conserva lo de fuera de la sección: 100 + (4 - 2)
assert.equal(t.E1, 0);    // circular no se cuelga
assert.deepEqual(diferencias(s, { A1: 2, A2: 3, A3: 1 }), {}); // volver al original = sin cambios

// Pegado desde Excel.
assert.equal(desplazar("C12", 0, 0), "C12");
assert.equal(desplazar("Z9", 1, 2), "AB10");
assert.equal(desplazar("AZ1", 0, 1), "BA1");
assert.deepEqual(leerPegado("1\t2\r\n3\t\r\n"), [["1", "2"], ["3", ""]]);
assert.equal(leerNumero(" 1.234 "), 1234);
assert.equal(leerNumero(""), "");
assert.equal(leerNumero("-3"), null);
assert.equal(leerNumero("1,5"), null);

// Cargar desde archivo: [actual, archivo].
assert.deepEqual(valoresCarga({ A1: [2, 5], A2: [3, 3], A3: [4, 0] }, "reemplazar"), { A1: 5, A3: 0 });
assert.deepEqual(valoresCarga({ A1: [2, 5], A2: [3, 3], A3: [4, 0] }, "sumar"), { A1: 7, A2: 6 });

// Reporte para copiar: una línea por fila, aunque el motivo traiga saltos, comillas o un guion inicial.
const fila = { mes: 7, archivo: "105307A07corr", version: "Versión 1.2: Junio 2026", hoja: "A11", celda: "I144,K144", comentario: "Correccion laboratorio." };
assert.equal(textoReporte([fila, { ...fila, comentario: "- Uno\n\t\"dos\" " }]), [
  "MES\tARCHIVO\tVersión\tHOJA\tCELDA\tCOMENTARIO",
  "7\t105307A07corr\tVersión 1.2: Junio 2026\tA11\tI144,K144\tCorreccion laboratorio.",
  "7\t105307A07corr\tVersión 1.2: Junio 2026\tA11\tI144,K144\tUno 'dos'",
].join("\n"));

// Búsqueda de secciones.
const secs = [{ hoja: "A01", nombre: "Sección B: Controles" }, { hoja: "A03", nombre: "Sección A: Aplicación" }];
assert.deepEqual(filtrarSecciones(secs, "a01 seccion b").map(x => x.hoja), ["A01"]);
assert.deepEqual(filtrarSecciones(secs, "APLICACIÓN").map(x => x.hoja), ["A03"]);
assert.equal(filtrarSecciones(secs, "  ").length, 2);

console.log("correccion.check OK");
