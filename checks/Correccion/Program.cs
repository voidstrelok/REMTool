using System.IO.Compression;
using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations.Operations;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using OfficeOpenXml;
using RemTool.Controllers;
using RemTool.Dal.Migrations;
using RemTool.Services;
using RemTool.Shared;

static void Check(bool ok, string what) { if (!ok) throw new Exception("FALLA: " + what); }

// Equivalencia de secciones entre versiones (no usa la BDD). Nombres reales de A09, A04, A32 y A26.
{
    static List<SeccionRem> Hoja(int desde, params string[] nombres) => nombres.Select((n, i) => new SeccionRem { Id = desde + i, Nombre = n, Codigo = $"{desde + i}" }).ToList();
    var v26 = Hoja(100, "SECCIÓN G: ESTRATEGIAS DE SALUD BUCAL Y PROGRAMA GES (Actividades incluidas en Sección B)", "SECCIÓN G.1: PROGRAMA SEMBRANDO SONRISAS",
        "SECCION N: EXÁMENES BACTERIOLOGICOS PROCESADOS", "SECCION O: ATENCIONES (MADIS) EN APS", "SECCIÓN E: TALLERES PROGRAMA ELIGE VIDA SANA");
    var v27 = Hoja(200, "SECCIÓN G: ESTRATEGIAS DE SALUD BUCAL Y PROGRAMA GES", "SECCIÓN G.1: PROGRAMA SEMBRANDO SONRISAS",
        "SECCION N: ATENCIONES (MADIS) EN APS", "SECCIÓN E: TALLERES PROGRAMA  MÁS SALUD EN COMUNIDAD");
    long? A26(int i) => ConsultaREMController.Equivalente(v27[i], v27, v26)?.Id;
    Check(A26(0) == 100 && A26(1) == 101, "equivalente: G y G.1");
    Check(A26(2) == 103, "equivalente: la letra se corrió, manda el título");
    Check(A26(3) == 104, "equivalente: título redactado de nuevo, misma letra");
    Check(ConsultaREMController.Equivalente(v26[2], v26, v27) is null, "equivalente: sección eliminada");
    Console.WriteLine("Equivalencia de secciones OK");
}

var conexion = args.ElementAtOrDefault(0) ?? throw new ArgumentException("Falta la cadena de conexión.");
if (new NpgsqlConnectionStringBuilder(conexion).Database?.EndsWith("_check") != true) throw new ArgumentException("Sólo corre sobre una base desechable cuyo nombre termine en _check.");
ExcelPackage.License.SetNonCommercialOrganization("DESAM Monte Patria");

await using var db = new RemToolDataContext(new DbContextOptionsBuilder<RemToolDataContext>().UseNpgsql(conexion).Options);
Task Sql(string sql) => db.Database.ExecuteSqlRawAsync(sql.Replace("{", "{{").Replace("}", "}}"));
await db.Database.EnsureDeletedAsync();
await db.GetService<IRelationalDatabaseCreator>().CreateAsync();
// El modelo usa secuencias que no declara: se crean antes que las tablas.
var ddl = db.Database.GenerateCreateScript();
await Sql("""CREATE SCHEMA IF NOT EXISTS "REMTool"; """ + string.Concat(Regex.Matches(ddl, @"nextval\('(.+?)'").Select(m => m.Groups[1].Value).Distinct().Select(n => $"CREATE SEQUENCE IF NOT EXISTS {n};")));
await Sql(ddl);
foreach (var m in new Microsoft.EntityFrameworkCore.Migrations.Migration[] { new AddUsuarioInterno(), new AddEntregasRem(), new AddCorreccionesRem(), new AddPlantillaRem() })
    foreach (var op in m.UpOperations.OfType<SqlOperation>()) await Sql(op.Sql);

// Tres secciones en A01 (filas 1 a 3, celdas B y C) y una en A02; actual: 1 2 / 3 4 / 5 6 / 7 8.
const string Version = "Versión check";
var est = new Establecimiento { Nombre = "CESFAM", CodDeis = "105307", Sector = new Sector { Nombre = "S1" } };
var otro = new Establecimiento { Nombre = "Otro", CodDeis = "105308", Sector = est.Sector };
var version = new VersionRem { Nombre = Version, Fecha = new DateOnly(2026, 1, 1), SerieRem = new SerieRem { Nombre = "A" } };
var reporte = new Reporte { Establecimiento = est, Comuna = new Comuna { Nombre = "MP", CodDeis = "04303" }, Mes = 2, Año = 2026 };
db.AddRange(est, otro, version, reporte);
var secciones = new List<SeccionRem>();
foreach (var (nombreHoja, filas) in new[] { ("A01", 3), ("A02", 1) })
{
    var hoja = new HojaRem { Nombre = nombreHoja, SerieRem = version.SerieRem };
    var vh = new VersionHojaRem { VersionRem = version, HojaRem = hoja, Orden = secciones.Count };
    for (var f = 1; f <= filas; f++)
    {
        var s = new SeccionRem { VersionHoja = vh, Codigo = $"{nombreHoja}:{f}", Nombre = $"Sección {f}", Orden = f };
        var fila = new FilaSeccionRem { Seccion = s, Orden = 1, FilaOrigen = f, TipoFila = "DATO" };
        var p = new Prestacion { VersionRem = version, HojaRem = hoja, Seccion = s, FilaSeccion = fila, CodigoPrestacion = $"{nombreHoja}{f}", Nombre = "P", IsEnabled = true, Coordenada = [$"B{f}", $"C{f}"] };
        foreach (var (col, i) in new[] { ("B", 0), ("C", 1) })
        {
            var celda = new CeldaSeccionRem { Fila = fila, FilaOrigen = f, ColumnaOrigen = i + 2, CeldaBase = $"{col}{f}", CeldaDiccionario = $"{col}{f}", EsEntradaPrestacion = true };
            p.Coordenadas.Add(new CoordenadaPrestacion { Celda = celda, Orden = i, CodigoColumna = $"Col0{i + 1}", CeldaBase = celda.CeldaBase, CeldaDiccionario = celda.CeldaBase });
        }
        var n = secciones.Count * 2;
        db.Add(p);
        db.Add(new Registro { Prestacion = p, Reporte = reporte, Valor = [n + 1, n + 2] });
        secciones.Add(s);
    }
}
await db.SaveChangesAsync();
await db.Database.ExecuteSqlAsync($"""INSERT INTO "REMTool".usuario_interno (usuario, nombre, password_hash, id_sector) VALUES ('u', 'U', 'x', {est.id_sector})""");

IFormFile Planilla(Action<ExcelWorksheet>? a01 = null, string deis = "105307", string mes = "02", string nombreVersion = Version, bool conA02 = true, string archivo = "rem.xlsm")
{
    using var x = new ExcelPackage();
    var n = x.Workbook.Worksheets.Add("NOMBRE");
    for (var i = 0; i < 6; i++) n.Cells[3, 3 + i].Value = deis[i].ToString();
    n.Cells["C6"].Value = mes[..1]; n.Cells["D6"].Value = mes[1..]; n.Cells["A9"].Value = nombreVersion; n.Cells["B17"].Value = "SERIE A";
    var h = x.Workbook.Worksheets.Add("A01");
    for (var i = 0; i < 6; i++) h.Cells[i / 2 + 1, i % 2 + 2].Value = i + 1;
    if (conA02) { var h2 = x.Workbook.Worksheets.Add("A02"); h2.Cells["B1"].Value = 7; h2.Cells["C1"].Value = 8; }
    a01?.Invoke(h);
    var bytes = x.GetAsByteArray();
    return new FormFile(new MemoryStream(bytes), 0, bytes.Length, "archivo", archivo);
}
var api = new CorreccionController(db, new RemAnalyzerService(db, NullLogger<RemAnalyzerService>.Instance))
{
    ControllerContext = new() { HttpContext = new DefaultHttpContext { User = new(new ClaimsIdentity([new(ClaimTypes.Name, "u")], "check")) } },
};
static (int, JsonElement) Leer(IActionResult r) => r is ObjectResult o ? (o.StatusCode ?? 200, JsonSerializer.SerializeToElement(o.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web))) : throw new Exception("FALLA: respuesta " + r);
var (creada, cuerpo) = Leer(await api.Crear(new(2, 2026, est.Id, "A"), default));
Check(creada == 200, "crea: " + cuerpo);
var id = cuerpo.GetProperty("id").GetInt32();
async Task<(int Codigo, JsonElement Cuerpo)> Comparar(IFormFile f) => Leer(await api.CompararPlanilla(id, f, default));

var igual = await Comparar(Planilla());
Check(igual.Codigo == 200 && igual.Cuerpo.GetProperty("secciones").GetArrayLength() == 4 && igual.Cuerpo.GetProperty("avisos").GetArrayLength() == 0, "lista también las iguales (se pueden sumar): " + igual.Cuerpo);

// Sección 1: un cambio. Sección 2: en cero (no se ofrece). Sección 3: un cambio y un texto (se avisa, no pasa a 0). A02: falta la hoja.
var (codigo, r) = await Comparar(Planilla(h => { h.Cells["B1"].Value = 10; h.Cells["B2:C2"].Value = null; h.Cells["B3"].Value = 2.5; h.Cells["C3"].Value = "9"; }, conA02: false));
Check(codigo == 200, "compara: " + r);
var difieren = r.GetProperty("secciones").EnumerateArray().ToDictionary(s => s.GetProperty("idSeccion").GetInt64());
Dictionary<string, int[]> Valores(int i) => difieren[secciones[i].Id].GetProperty("valores").Deserialize<Dictionary<string, int[]>>()!;
Check(difieren.Count == 2 && Valores(0) is { Count: 2 } v0 && v0["B1"].SequenceEqual([1, 10]) && v0["C1"].SequenceEqual([2, 2]), "sección con cambio: " + r);
Check(!difieren.ContainsKey(secciones[1].Id), "sección en cero no se lista");
Check(Valores(2) is { Count: 1 } v2 && v2["C3"].SequenceEqual([6, 9]), "valor ilegible no se carga");
Check(r.GetProperty("avisos").GetArrayLength() == 2, "avisos: " + r);

// Lo que se compara se puede guardar, y enviar la corrección queda con esos cambios.
var guardada = Leer(await api.GuardarSeccion(id, secciones[0].Id, Valores(0).ToDictionary(v => v.Key, v => v.Value[1]), default));
Check(guardada.Item1 == 200 && guardada.Item2.GetProperty("cambios").GetProperty("B1").Deserialize<int[]>()!.SequenceEqual([1, 10]), "guarda: " + guardada.Item2);

// El mes y el establecimiento del archivo no se comprueban, aunque no existan.
foreach (var f in new[] { Planilla(deis: "105308"), Planilla(mes: "03"), Planilla(deis: "999999", mes: "00") })
    Check((await Comparar(f)).Codigo == 200, "acepta otro mes o establecimiento");

// Otra versión (existente o no) u otro archivo: se rechaza.
db.Add(new VersionRem { Nombre = "Versión anterior", Fecha = new DateOnly(2025, 1, 1), SerieRem = version.SerieRem });
await db.SaveChangesAsync();
foreach (var (f, que) in new[] { (Planilla(nombreVersion: "Versión anterior"), "versión anterior"), (Planilla(nombreVersion: "otra"), "versión"), (Planilla(archivo: "rem.xlsx"), "extensión"),
    ((IFormFile)new FormFile(new MemoryStream([1, 2, 3]), 0, 3, "archivo", "rem.xlsm"), "no es zip") })
{
    var x = await Comparar(f);
    Check(x.Codigo == 400, $"rechaza {que}: {x.Cuerpo}");
    Console.WriteLine($"  {que}: {x.Cuerpo.GetProperty("error")}");
}
Check(Leer(await api.Enviar(id, new("m"), default)).Item1 == 200 && (await Comparar(Planilla())).Codigo == 409, "enviada no se compara");

Console.WriteLine("Corrección desde .xlsm OK");

// Reporte: sólo aceptadas desde la fecha; una fila por hoja, con las celdas de todas sus secciones.
async Task<JsonElement> Reporte(DateTime desde) => Leer(await api.Reporte(desde, default)).Item2;
var ayer = DateTime.UtcNow.AddDays(-1);
Check((await Reporte(ayer)).GetArrayLength() == 0, "sin aceptar no va al reporte");
var variasSecciones = JsonSerializer.Serialize(new Dictionary<string, Dictionary<string, int[]>>
{
    [$"{secciones[3].Id}"] = new() { ["B1"] = [7, 9] }, [$"{secciones[2].Id}"] = new() { ["C3"] = [6, 9] }, [$"{secciones[0].Id}"] = new() { ["B1"] = [1, 10], ["C1"] = [2, 3] },
});
await db.Database.ExecuteSqlAsync($"""UPDATE "REMTool".correccion_rem SET cambios = {variasSecciones}::jsonb WHERE id = {id}""");
Check(Leer(await api.Aceptar(id, new(null), default)).Item1 == 200, "acepta");
var reporteFilas = (await Reporte(ayer)).EnumerateArray().Select(f => string.Join("|", f.EnumerateObject().Select(p => p.Value.ToString()))).ToList();
Check(reporteFilas.SequenceEqual([$"2|105307A02corr|{Version}|A01|B1,C1,C3|m", $"2|105307A02corr|{Version}|A02|B1|m"]), "reporte: " + string.Join(" / ", reporteFilas));
Check((await Reporte(DateTime.UtcNow.AddDays(1))).GetArrayLength() == 0, "respeta la fecha");
Console.WriteLine("Reporte de correcciones OK");

// Descargas: NOMBRE completa y ceros sólo en las celdas vacías y editables de las filas con datos.
byte[] Libro()
{
    using var x = new ExcelPackage();
    x.Workbook.Worksheets.Add("NOMBRE");
    var h = x.Workbook.Worksheets.Add("A01");
    h.Cells["B1:C3"].Style.Locked = false;
    h.Cells["C3"].Style.Locked = true;
    x.Workbook.Worksheets.Add("A02").Cells["B1:C1"].Style.Locked = false;
    return x.GetAsByteArray();
}
await db.Database.ExecuteSqlAsync($"""INSERT INTO "REMTool".plantilla_rem (id, nombre_archivo, archivo) VALUES ({version.Id}, 'base.xlsm', {Libro()})""");
await db.Database.ExecuteSqlAsync($"""
    INSERT INTO "REMTool".entrega_rem (id, id_sector, mes, "año") VALUES (800, {est.id_sector}, 2, 2026);
    INSERT INTO "REMTool".planilla_rem (id, id_entrega, id_establecimiento, serie, version, nombre_archivo, sha256, analisis, archivo, subido_por)
    VALUES (800, 800, {est.Id}, 'A', {Version}, 'rem.xlsm', 'x', jsonb_build_object(), {Libro()}, 'u')
    """);
// Sólo B1 de A01 y B3: C1 vacía pasa a 0, C3 está bloqueada, la fila 2 y A02 no tienen datos en el original.
var unaCelda = JsonSerializer.Serialize(new Dictionary<string, Dictionary<string, int[]>> { [$"{secciones[0].Id}"] = new() { ["B1"] = [1, 10] }, [$"{secciones[2].Id}"] = new() { ["B3"] = [5, 9] } });
await db.Database.ExecuteSqlAsync($"""UPDATE "REMTool".correccion_rem SET cambios = {unaCelda}::jsonb WHERE id = {id}""");
await db.Database.ExecuteSqlAsync($"""UPDATE "REMTool".registro SET valor = ARRAY[3] WHERE valor = ARRAY[3, 4]""");
foreach (var (respuesta, esperado, que) in new[]
{
    (await api.Archivo(id, default), "10|0||||9||||", "original"),
    (await api.Plantilla(id, false, default), "10|2|3|0||9||7|8", "mes completo"),
    (await api.Plantilla(id, true, default), "10|2||||9||||", "sólo secciones"),
})
{
    using var x = new ExcelPackage(new MemoryStream(((FileContentResult)respuesta).FileContents));
    string V(string hoja, string celda) => x.Workbook.Worksheets[hoja].Cells[celda].Value?.ToString() ?? "";
    var v = string.Join("|", new[] { "B1", "C1", "B2", "C2", "", "B3", "C3" }.Select(c => c == "" ? "" : V("A01", c)).Concat([V("A02", "B1"), V("A02", "C1")]));
    if (que != "mes completo") v += "|";
    Check(v == esperado, $"{que}: {v}");
    Check(V("NOMBRE", "B2") == "MONTE PATRIA" && string.Concat("CDEFG".Select(c => V("NOMBRE", $"{c}2"))) == "04303" && V("NOMBRE", "B12") == "RICARDO CONTRERAS CORTES", $"{que}: hoja NOMBRE");
}
Console.WriteLine("Descargas de corrección OK");

// ZIP de una entrega: nombres repetidos o con rutas no se pisan ni salen de su carpeta; las purgadas no van.
await db.Database.ExecuteSqlAsync($"""
    INSERT INTO "REMTool".entrega_rem (id, id_sector, mes, "año") VALUES (900, {est.id_sector}, 5, 2026), (901, {est.id_sector}, 6, 2026);
    INSERT INTO "REMTool".planilla_rem (id, id_entrega, id_establecimiento, id_base, serie, version, nombre_archivo, sha256, analisis, archivo, subido_por) VALUES
      (900, 900, {est.Id}, NULL, 'A', 'v', 'rem.xlsm', 'x', jsonb_build_object(), '\x01'::bytea, 'u'),
      (901, 900, {est.Id}, 900, 'A', 'v', 'REM.xlsm', 'x', jsonb_build_object(), '\x02'::bytea, 'u'),
      (902, 900, {otro.Id}, NULL, 'A', 'v', {@"..\..\rem.xlsm"}, 'x', jsonb_build_object(), '\x03'::bytea, 'u'),
      (903, 900, {otro.Id}, NULL, 'P', 'v', 'purgada.xlsm', 'x', jsonb_build_object(), NULL, 'u')
    """);
var entregas = new EntregaController(db, new RemAnalyzerService(db, NullLogger<RemAnalyzerService>.Instance));
var descarga = (FileStreamResult)await entregas.Archivos(900, default);
var temporal = ((FileStream)descarga.FileStream).Name;
using (var zip = new ZipArchive(descarga.FileStream))
{
    var contenido = zip.Entries.ToDictionary(x => x.FullName, x => { using var s = x.Open(); return s.ReadByte(); });
    Check(contenido.Count == 3 && contenido["105307 CESFAM/rem.xlsm"] == 1 && contenido["105307 CESFAM/REM (2).xlsm"] == 2 && contenido["105308 Otro/_.._rem.xlsm"] == 3,
        "zip: " + string.Join(", ", contenido));
}
Check(!File.Exists(temporal), "el temporal se borra");
Check(await entregas.Archivos(901, default) is NotFoundObjectResult, "entrega sin archivos");
Console.WriteLine("ZIP de entrega OK");
