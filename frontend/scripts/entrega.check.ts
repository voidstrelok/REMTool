// Reglas de la entrega que deciden si se puede enviar.
// Ejecutar: node --experimental-strip-types scripts/entrega.check.ts
import assert from "node:assert/strict";
import { agrupar, comprobante, entradasPanel, erroresSinJustificar, faltantesSinJustificar, periodoAnterior, unirEntradas } from "../src/lib/entrega.ts";
import type { Entrega, Planilla } from "../src/lib/entrega.ts";

const esp = (idEstablecimiento: number, serie: string) => ({ idEstablecimiento, codDeis: `10${idEstablecimiento}`, establecimiento: `E${idEstablecimiento}`, serie });
const pl = (id: number, idEstablecimiento: number, serie: string, errores: string[], justificaciones = {}, idBase: number | null = null) =>
  ({ id, idEstablecimiento, idBase, serie, errores, justificaciones, nombreArchivo: "x.xlsm", sha256: "abc", analisis: { serie, errores, advertencias: [], codDeis: `10${idEstablecimiento}`, nombreEstablecimiento: `E${idEstablecimiento}` } }) as unknown as Planilla;

const e = {
  sector: "S", mes: 10, año: 2026, estado: "preparacion",
  esperadas: [esp(1, "A"), esp(1, "BM"), esp(2, "A")],
  faltantes: [esp(1, "BM"), esp(2, "A")],
  justificacionFaltantes: { "101|BM": "no aplica", "102|A": "   " },
  planillas: [pl(1, 1, "a", ["x", "x", "y"], { x: "ok", y: " " }), pl(2, 1, "A", [], {}, 1), pl(3, 1, "D", [])],
} as unknown as Entrega;

assert.deepEqual(erroresSinJustificar(e.planillas[0]), ["y"]); // repetidos cuentan una vez; espacios no justifican
assert.deepEqual(faltantesSinJustificar(e).map(f => f.establecimiento), ["E2"]);

const g = agrupar(e);
assert.deepEqual(g.map(x => [x.nombre, x.series.map(s => s.serie)]), [["E1", ["A", "BM", "D"]], ["E2", ["A"]]]);
assert.equal(g[0].series[0].planilla?.id, 1); // la serie se compara sin mayúsculas
assert.equal(g[0].series[0].complementarias.length, 1);
assert.equal(g[0].series[2].esperada, null); // D se subió sin ser esperada
assert.match(comprobante(e), /E1 · Serie BM: no aplica/);

const panel = entradasPanel(e);
assert.equal(panel.length, 2); // la complementaria va dentro de su base, no como planilla aparte
assert.equal(panel[0].complementarias.length, 1);
const local = (key: string) => ({ ...panel[0], key, deEntrega: false });
assert.deepEqual(unirEntradas([local("a_101_10_2026"), local("A_999_10_2026")], panel).map(x => [x.key, x.deEntrega]),
  [["A_999_10_2026", false], ["a_101_10_2026", true], ["D_101_10_2026", true]]); // sin doble conteo

assert.deepEqual(periodoAnterior(new Date(2026, 0, 31)), { mes: 12, año: 2025 });
assert.deepEqual(periodoAnterior(new Date(2026, 2, 31)), { mes: 2, año: 2026 });
console.log("entrega.check OK");
