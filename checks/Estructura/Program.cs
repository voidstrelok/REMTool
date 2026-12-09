using Microsoft.EntityFrameworkCore;
using Npgsql;
using OfficeOpenXml;
using RemTool.Application.Admin;
using RemTool.Shared;

static void Check(bool ok, string what) { if (!ok) throw new Exception("FALLA: " + what); }

var conexion = args.ElementAtOrDefault(0) ?? throw new ArgumentException("Falta la cadena de conexión.");
if (new NpgsqlConnectionStringBuilder(conexion).Database?.EndsWith("_check") != true) throw new ArgumentException("Sólo corre sobre una base desechable cuyo nombre termine en _check.");
ExcelPackage.License.SetNonCommercialOrganization("DESAM Monte Patria");

var fabrica = new Fabrica(new DbContextOptionsBuilder<RemToolDataContext>().UseNpgsql(conexion).Options);
var servicio = new RemStructureService(fabrica, Microsoft.Extensions.Logging.Abstractions.NullLogger<RemStructureService>.Instance);
var carpeta = Directory.CreateTempSubdirectory("estructura_check").FullName;
var version = $"Versión check {Guid.NewGuid():N}";
try
{
    // Planilla mínima: dos secciones en A01, una prestación en cada una con dos celdas de captura.
    var rutaBase = Path.Combine(carpeta, "base.xlsm");
    using (var p = new ExcelPackage())
    {
        var nombre = p.Workbook.Worksheets.Add("NOMBRE"); nombre.Cells["A9"].Value = version; nombre.Cells["B17"].Value = "SERIE A";
        var hoja = p.Workbook.Worksheets.Add("A01");
        hoja.Cells["A1"].Value = "SECCIÓN A"; hoja.Cells["A2"].Value = "Uno"; hoja.Cells["A4"].Value = "SECCIÓN B"; hoja.Cells["A5"].Value = "Dos";
        foreach (var celda in new[] { "B2", "C2", "B5", "C5" }) hoja.Cells[celda].Style.Locked = false;
        p.SaveAs(new FileInfo(rutaBase));
    }
    string Glosa(string serie)
    {
        var ruta = Path.Combine(carpeta, $"glosa{serie}.xlsx");
        using var p = new ExcelPackage(); var h = p.Workbook.Worksheets.Add("G");
        h.Cells["A1"].LoadFromArrays([["codigo", "descripcion", "serie", "year", "hoja", "linea", "inicio", "fin"],
            ["90000001", "Uno", serie, 2027, "A01", 2, 1, 2], ["90000002", "Dos", serie, 2027, "A01", 5, 1, 2]]);
        p.SaveAs(new FileInfo(ruta));
        return ruta;
    }
    string Parametros(params string[] rangos)
    {
        var ruta = Path.Combine(carpeta, $"p{rangos.Length}.json");
        File.WriteAllText(ruta, $"{{\"{version}\":{{\"Tablas\":[{string.Join(',', rangos.Select(r => $"{{\"hoja\":\"A01\",\"rango\":\"{r}\"}}"))}]}}}}");
        return ruta;
    }
    var completo = new StructureFiles(rutaBase, Glosa("A"), Parametros("A1:C2", "A4:C5"));
    async Task Falla(Func<Task> accion, string what) { try { await accion(); } catch (InvalidOperationException) { return; } throw new Exception("FALLA: " + what); }

    // Previsualización
    var previa = await servicio.PreviewAsync(completo, 2027, 1, default);
    Check(previa is { Formato: "Glosa", Serie: "A", Existente: null } && previa.Advertencias.Count == 0, "previa limpia");
    Check(previa.Mapa.Count == 2 && previa.Mapa[0].Cols.SequenceEqual(["B2", "C2"]), "mapa de coordenadas");
    Check((await servicio.PreviewAsync(completo, 2026, 1, default)).Advertencias.Count == 1, "advierte año distinto");
    await Falla(() => servicio.PreviewAsync(completo with { Dictionary = Glosa("P") }, 2027, 1, default), "rechaza glosa de otra serie");
    var detectada = await servicio.PreviewAsync(completo with { Parameters = null }, 2027, 1, default);
    Check(detectada.Secciones.Select(s => s.Codigo).SequenceEqual(["A01:A1:C2", "A01:A4:C5"]) && detectada.Mapa.Count == 2, "detecta secciones sin JSON");

    // Carga nueva
    var nueva = await servicio.LoadAsync(completo, 2027, 1, 0, default);
    Check(nueva is { Reemplazada: false, Secciones: 2, Prestaciones: 2 }, "carga nueva");

    int informeId; int reporteId;
    await using (var db = fabrica.CreateDbContext())
    {
        var v = await db.VersionRem.SingleAsync(x => x.Nombre == version);
        var secciones = await db.SeccionRem.Where(s => s.VersionHoja!.IdVersion == v.Id).OrderBy(s => s.Orden).Select(s => s.Id).ToListAsync();
        var informe = new InformeRem { Nombre = version, IdSerieRem = v.id_serie, SeccionIds = [-1, .. secciones] }; db.Add(informe);
        var reporte = new Reporte { id_comuna = await db.Comuna.Select(c => c.Id).FirstAsync(), id_establecimiento = await db.Establecimiento.Select(e => e.Id).FirstAsync(), Año = 2099, Mes = 1 }; db.Add(reporte);
        await db.SaveChangesAsync();
        db.Add(new Registro { id_reporte = reporte.Id, id_prestacion = await db.Prestacion.Where(x => x.id_version == v.Id).Select(x => x.Id).FirstAsync(), Valor = [1, 2] });
        await db.SaveChangesAsync();
        informeId = informe.Id; reporteId = reporte.Id;
    }

    // Reemplazo: exige el número exacto de registros y, si no calza, no toca nada.
    Check((await servicio.PreviewAsync(completo, 2027, 1, default)).Existente is { Registros: 1, Reportes: 1, Prestaciones: 2 }, "previa de existente");
    await Falla(() => servicio.LoadAsync(completo, 2027, 1, 0, default), "rechaza reemplazo no confirmado");
    await using (var db = fabrica.CreateDbContext()) Check(await db.Registro.AnyAsync(r => r.id_reporte == reporteId), "registro intacto tras rechazo");

    var reemplazo = await servicio.LoadAsync(completo, 2027, 1, 1, default);
    Check(reemplazo is { Reemplazada: true, RegistrosEliminados: 1, ReportesEliminados: 1, Prestaciones: 2 } && reemplazo.Avisos.Count == 0, "reemplazo");
    await using (var db = fabrica.CreateDbContext())
    {
        var actuales = await db.SeccionRem.Where(s => s.VersionHoja!.VersionRem.Nombre == version).OrderBy(s => s.Orden).Select(s => s.Id).ToListAsync();
        Check((await db.InformeRem.SingleAsync(i => i.Id == informeId)).SeccionIds.SequenceEqual([-1, .. actuales]), "informe reapuntado");
    }

    // Reemplazo que elimina una sección: se quita del informe y se avisa.
    var parcial = await servicio.LoadAsync(completo with { Parameters = Parametros("A1:C2") }, 2027, 1, 0, default);
    Check(parcial.Avisos.Count == 1 && parcial.Prestaciones == 1, "avisa sección perdida");

    // Importación: guarda los registros y un REM sin datos no borra lo ya importado.
    string deis, comuna;
    await using (var db = fabrica.CreateDbContext())
    {
        deis = await db.Establecimiento.Where(e => e.CodDeis != null && e.CodDeis.Length == 6).Select(e => e.CodDeis!).FirstAsync();
        comuna = await db.Comuna.Where(c => c.CodDeis != null && c.CodDeis.Length == 5).Select(c => c.CodDeis!).FirstAsync();
    }
    string Rem(int? valor)
    {
        var ruta = Path.Combine(carpeta, $"{deis}A02.xlsm");
        using var p = new ExcelPackage(new FileInfo(rutaBase)); var n = p.Workbook.Worksheets["NOMBRE"];
        for (var i = 0; i < 6; i++) n.Cells[3, 3 + i].Value = deis[i].ToString();
        for (var i = 0; i < 5; i++) n.Cells[2, 3 + i].Value = comuna[i].ToString();
        n.Cells["C6"].Value = "0"; n.Cells["D6"].Value = "2"; p.Workbook.Worksheets["A01"].Cells["B2"].Value = valor;
        p.SaveAs(new FileInfo(ruta));
        return ruta;
    }
    async Task<RemImportFileResult> Importar(int? valor) => (await new RemImportService(fabrica, Microsoft.Extensions.Logging.Abstractions.NullLogger<RemImportService>.Instance).ImportAsync([Rem(valor)], "A", 2099, default)).Files.Single();
    var importado = await Importar(7);
    Check(importado is { Imported: true, Records: 1 }, "importa: " + importado.Message);
    var vacio = await Importar(null);
    Check(!vacio.Imported && vacio.Message.Contains("no se modificó"), "REM vacío no se importa: " + vacio.Message);
    await using (var db = fabrica.CreateDbContext())
        Check((await db.Registro.SingleAsync(r => r.Reporte.Año == 2099)).Valor[0] == 7, "REM vacío conserva lo importado");

    Console.WriteLine("Estructura e importación OK");
}
finally
{
    Directory.Delete(carpeta, true);
    await using var db = fabrica.CreateDbContext();
    await db.InformeRem.Where(i => i.Nombre == version).ExecuteDeleteAsync();
    await db.Registro.Where(r => r.Prestacion.VersionRem.Nombre == version).ExecuteDeleteAsync();
    await db.Reporte.Where(r => r.Año == 2099).ExecuteDeleteAsync();
    await db.Prestacion.Where(p => p.VersionRem.Nombre == version).ExecuteDeleteAsync();
    await db.VersionRem.Where(v => v.Nombre == version).ExecuteDeleteAsync();
}

sealed class Fabrica(DbContextOptions<RemToolDataContext> options) : IDbContextFactory<RemToolDataContext>
{
    public RemToolDataContext CreateDbContext() => new(options);
}
