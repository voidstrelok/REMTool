import { libro, type Celda } from "../Evaluadores/exportar";

export type Fonasa = { run: string; dv: string | null; corte: number; establecimiento: string; tramo: string | null };
export type Item = { entrada: string; rut: string; valido: boolean; dvEsperado: string; fonasa: Fonasa | null; enCruce: boolean | null };
export type Result = { conCruce: boolean; totalCruce: number; items: Item[] };

// Índices de ESTILOS en Evaluadores/exportar.ts
const st = (s: number) => (v: string | number | null): Celda => ({ v, s });
const [H, OK, BAD, WARN, L, C, TITULO, SUB, PCT, NUM] = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map(st);

export function excelRut({ conCruce, totalCruce, items }: Result, fecha = new Date()) {
  const cuenta = (f: (i: Item) => boolean) => items.filter(f).length;

  // Va primero y con encabezado en la fila 1: así el mismo archivo se puede volver a subir al comprobador.
  const filas: Celda[][] = [
    ["N°", "Entrada", "RUT", "Dígito verificador", "DV esperado", "Fonasa", "Corte", "Establecimiento", "Tramo", ...(conCruce ? ["Lista de cruce"] : [])].map(H),
    ...items.map((i, n) => [
      C(n + 1), L(i.entrada), L(i.rut),
      i.valido ? OK("Válido") : BAD(i.rut ? "Inválido" : "Formato inválido"),
      C(i.dvEsperado.trim()),
      i.fonasa ? OK("Inscrito") : WARN("No inscrito"),
      C(i.fonasa?.corte ?? null), L(i.fonasa?.establecimiento ?? null), C(i.fonasa?.tramo ?? null),
      ...(conCruce ? [i.enCruce ? OK("Está") : WARN("No está")] : []),
    ]),
  ];

  const kpi = (nombre: string, n: number): Celda[] => [L(nombre), NUM(n), PCT(items.length ? n / items.length : 0)];
  const validos = cuenta(i => i.valido), fonasa = cuenta(i => !!i.fonasa), cruce = cuenta(i => !!i.enCruce);
  const resumen: Celda[][] = [
    [TITULO("Comprobación de RUT"), TITULO(null), TITULO(null)],
    [SUB(`Generado el ${fecha.toLocaleString("es-CL", { dateStyle: "long", timeStyle: "short" })}`)],
    [],
    ["Indicador", "Cantidad", "% del total"].map(H),
    kpi("RUT revisados", items.length),
    kpi("Dígito verificador válido", validos),
    kpi("Dígito verificador o formato inválido", items.length - validos),
    kpi("Inscritos en Fonasa", fonasa),
    kpi("No inscritos en Fonasa", items.length - fonasa),
    ...(conCruce ? [
      kpi("Están en la lista de cruce", cruce),
      kpi("No están en la lista de cruce", items.length - cruce),
      [],
      [SUB(`La lista de cruce contiene ${totalCruce.toLocaleString("es-CL")} RUT distintos.`)],
    ] : []),
  ];

  return libro([
    { nombre: "Resultados", filas, fijar: 1, filtro: true, anchos: [7, 20, 16, 20, 14, 15, 10, 46, 10, ...(conCruce ? [16] : [])] },
    { nombre: "Resumen", filas: resumen, anchos: [44, 16, 16] },
  ]);
}
