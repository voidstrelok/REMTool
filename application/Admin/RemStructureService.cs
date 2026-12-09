using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using OfficeOpenXml;
using RemTool.Shared;
using RemTools;

namespace RemTool.Application.Admin;

/// <param name="Parameters">JSON de parámetros; null para detectar las secciones desde las planillas.</param>
public sealed record StructureFiles(string Base, string Dictionary, string? Parameters);
public sealed record StructureSection(string Hoja, string Codigo, string Titulo, int Filas, int Prestaciones, int Celdas);

/// <summary>Mapa de coordenadas descargable (Hoja/Prestacion/Cols).</summary>
public sealed record StructureMapItem(
    [property: JsonPropertyName("Hoja")] string Hoja,
    [property: JsonPropertyName("Prestacion")] string Prestacion,
    [property: JsonPropertyName("Cols")] IReadOnlyList<string> Cols);

public sealed record StructureExisting(int VersionId, DateOnly Fecha, int Prestaciones, int Registros, int Reportes);
public sealed record StructurePreview(string Version, string Serie, string Formato, IReadOnlyList<string> Advertencias,
    StructureExisting? Existente, IReadOnlyList<StructureSection> Secciones, IReadOnlyList<StructureMapItem> Mapa, string Parametros);
public sealed record StructureLoadResult(string Version, string Serie, bool Reemplazada, int Hojas, int Secciones,
    int Prestaciones, int RegistrosEliminados, int ReportesEliminados, IReadOnlyList<string> Avisos);

/// <summary>Extrae la estructura de una versión REM (planilla base + diccionario + parámetros) y la carga en la BDD local.</summary>
public sealed class RemStructureService(IDbContextFactory<RemToolDataContext> factory, ILogger<RemStructureService> log)
{
    public async Task<StructurePreview> PreviewAsync(StructureFiles files, int year, int month, CancellationToken ct)
    {
        log.LogInformation("Extrayendo estructura de las planillas…");
        var (estructura, formato, parametros) = Extraer(files, year, month);
        await using var db = await factory.CreateDbContextAsync(ct);
        var serie = await SerieAsync(db, estructura.Serie, ct);
        var version = await db.VersionRem.AsNoTracking().FirstOrDefaultAsync(v => v.Nombre == estructura.Version && v.id_serie == serie.Id, ct);
        StructureExisting? existente = null;
        if (version is not null)
        {
            var registros = RegistrosDe(db, version.Id);
            existente = new(version.Id, version.Fecha,
                await db.Prestacion.CountAsync(p => p.id_version == version.Id, ct),
                await registros.CountAsync(ct),
                await registros.Select(r => r.id_reporte).Distinct().CountAsync(ct));
        }
        var secciones = estructura.Sections.Select(s => new StructureSection(s.Hoja, s.Codigo, s.Titulo, s.Filas.Count,
            s.Filas.Count(TienePrestacion), s.Filas.Sum(f => f.Coordenadas.Count))).ToList();
        var mapa = estructura.Sections
            .SelectMany(s => s.Filas.Where(TienePrestacion)
                .Select(f => new StructureMapItem(s.Hoja, f.CodigoPrestacion!, f.Coordenadas.Select(c => c.CeldaBase).ToList())))
            .OrderBy(x => x.Prestacion).ToList();
        return new(estructura.Version, estructura.Serie, formato, estructura.Advertencias, existente, secciones, mapa, parametros);
    }

    /// <param name="expectedRecords">Registros que el operador aceptó perder; si ya no coinciden, no se toca nada.</param>
    public async Task<StructureLoadResult> LoadAsync(StructureFiles files, int year, int month, int expectedRecords, CancellationToken ct)
    {
        log.LogInformation("Extrayendo estructura de las planillas…");
        var (estructura, _, _) = Extraer(files, year, month);
        log.LogInformation("Versión {Version} (serie {Serie}): {Secciones} secciones", estructura.Version, estructura.Serie, estructura.Sections.Count);
        await using var db = await factory.CreateDbContextAsync(ct);
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(10)); // reemplazar una versión puede mover muchos registros
        var serie = await SerieAsync(db, estructura.Serie, ct);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        var version = await db.VersionRem.FirstOrDefaultAsync(v => v.Nombre == estructura.Version && v.id_serie == serie.Id, ct);
        var reemplaza = version is not null;
        int registrosEliminados = 0, reportesEliminados = 0;
        var codigoPorSeccion = new Dictionary<long, string>();

        if (version is null)
        {
            if (expectedRecords != 0) throw new InvalidOperationException("La versión ya no existe en la base. Vuelve a extraer antes de cargar.");
            version = new VersionRem { Nombre = estructura.Version, id_serie = serie.Id, Fecha = new DateOnly(year, month, 1) };
            db.VersionRem.Add(version);
            await db.SaveChangesAsync(ct);
        }
        else
        {
            var registros = RegistrosDe(db, version.Id);
            var cantidad = await registros.CountAsync(ct);
            if (cantidad != expectedRecords)
                throw new InvalidOperationException($"La versión tiene {cantidad} registros y se confirmaron {expectedRecords}. Vuelve a extraer antes de cargar.");

            codigoPorSeccion = await db.SeccionRem.Where(s => s.VersionHoja != null && s.VersionHoja.IdVersion == version.Id)
                .Select(s => new { s.Id, s.Codigo }).ToDictionaryAsync(s => s.Id, s => s.Codigo, ct);

            var reportes = await registros.Select(r => r.id_reporte).Distinct().ToListAsync(ct);
            log.LogInformation("Eliminando {Cantidad:N0} registros de la versión anterior…", cantidad);
            registrosEliminados = await registros.ExecuteDeleteAsync(ct);
            // Sólo los reportes que quedaron sin registros de ninguna versión.
            reportesEliminados = await db.Reporte.Where(r => reportes.Contains(r.Id) && !db.Registro.Any(x => x.id_reporte == r.Id)).ExecuteDeleteAsync(ct);
            await db.Prestacion.Where(p => p.id_version == version.Id).ExecuteDeleteAsync(ct);
            await db.VersionHojaRem.Where(v => v.IdVersion == version.Id).ExecuteDeleteAsync(ct);
        }

        var grupos = estructura.Sections.GroupBy(s => Clave(s.Hoja)).OrderBy(g => g.Min(s => s.Orden)).ToList();
        var hojas = (await db.HojaRem.Where(h => h.id_serie_rem == serie.Id).ToListAsync(ct)).ToDictionary(h => Clave(h.Nombre));
        // Sólo en Serie A el título oficial vive en A6; en las demás se edita a mano en la base.
        var usaTitulos = serie.Nombre.Equals("A", StringComparison.OrdinalIgnoreCase);
        foreach (var grupo in grupos)
        {
            var nombre = grupo.First().Hoja;
            var titulo = usaTitulos && estructura.TitulosHojas.TryGetValue(nombre, out var t) ? t.Trim() : string.Empty;
            if (!hojas.TryGetValue(grupo.Key, out var hoja))
                db.HojaRem.Add(hojas[grupo.Key] = new HojaRem { Nombre = nombre, Titulo = titulo, id_serie_rem = serie.Id });
            else if (titulo.Length > 0)
                hoja.Titulo = titulo;
        }
        await db.SaveChangesAsync(ct);

        var idPorCodigo = new Dictionary<string, long>();
        int secciones = 0, prestaciones = 0;
        foreach (var (grupo, i) in grupos.Select((g, i) => (g, i + 1)))
        {
            log.LogInformation("Hoja {I}/{N}: {Hoja}", i, grupos.Count, grupo.First().Hoja);
            var versionHoja = Construir(version.Id, hojas[grupo.Key].Id, grupo.OrderBy(s => s.Orden).ToList());
            db.VersionHojaRem.Add(versionHoja);
            await db.SaveChangesAsync(ct);
            foreach (var s in versionHoja.Secciones) idPorCodigo.TryAdd(s.Codigo, s.Id);
            secciones += versionHoja.Secciones.Count;
            prestaciones += versionHoja.Secciones.Sum(s => s.Prestacions.Count);
            db.ChangeTracker.Clear(); // por hoja: rastrear la serie A completa ocupa más de 1 GB
        }

        log.LogInformation("Reasignando informes REM y confirmando…");
        var avisos = await RemapearInformesAsync(db, codigoPorSeccion, idPorCodigo, ct);
        await transaction.CommitAsync(ct);
        return new(estructura.Version, estructura.Serie, reemplaza, grupos.Count, secciones, prestaciones, registrosEliminados, reportesEliminados, avisos);
    }

    private static (RemStructureDefinition Estructura, string Formato, string Parametros) Extraer(StructureFiles files, int year, int month)
    {
        if (year is < 2000 or > 2100 || month is < 1 or > 12) throw new ArgumentException("El año o mes de la versión no es válido.");
        using var workbook = new ExcelPackage(new FileInfo(files.Base));
        var nombre = workbook.Workbook.Worksheets["NOMBRE"] ?? throw new InvalidOperationException("La plantilla base no contiene la hoja NOMBRE.");
        var version = nombre.Cells["A9"].Value?.ToString() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(version)) throw new InvalidOperationException("La plantilla base no indica la versión en NOMBRE!A9.");
        var serie = ExtraerSerie(nombre.Cells["B17"].Value?.ToString() ?? string.Empty);
        if (serie.Length == 0) throw new InvalidOperationException("No se pudo identificar la serie en NOMBRE!B17 de la plantilla base.");

        using var diccionario = RemDiccionario.Abrir(files.Dictionary);
        // La glosa no trae hoja NOMBRE: se valida por serie.
        if (diccionario.EsGlosa && !diccionario.Serie.Equals(serie, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException($"La glosa es de la serie '{diccionario.Serie}' y la plantilla base de la serie '{serie}'.");
        if (!diccionario.EsGlosa && !diccionario.Version.Equals(version, StringComparison.Ordinal))
            throw new InvalidOperationException($"El diccionario es de la versión '{diccionario.Version}' y la plantilla base de '{version}'.");

        JsonNode parametros;
        var deteccion = new List<string>();
        if (files.Parameters is null)
            parametros = RemStructureImporter.DetectarParametros(workbook, diccionario, version, deteccion);
        else
            try { parametros = JsonNode.Parse(File.ReadAllText(files.Parameters)) as JsonObject ?? throw new InvalidOperationException("El archivo de parámetros debe ser un objeto JSON."); }
            catch (JsonException ex) { throw new InvalidOperationException($"El archivo de parámetros no es un JSON válido (línea {ex.LineNumber + 1})."); }

        var estructura = RemStructureImporter.Build(workbook, diccionario, parametros, version, serie);
        estructura.Advertencias.InsertRange(0, deteccion);
        if (!estructura.Sections.Any(s => s.Filas.Any(TienePrestacion)))
            throw new InvalidOperationException("No se encontró ninguna prestación: revisa los rangos del archivo de parámetros.");
        if (diccionario.EsGlosa && diccionario.Year != year)
            estructura.Advertencias.Insert(0, $"La glosa corresponde al año {diccionario.Year} y se ingresó {year}.");
        return (estructura, diccionario.EsGlosa ? "Glosa" : "Matriz", parametros.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
    }

    // B17: "... SERIE BM ..." (actual) o "REM A ..." (antiguo).
    private static string ExtraerSerie(string texto)
    {
        const RegexOptions opciones = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        var match = Regex.Match(texto, @"\bSERIE\s+([A-Za-z]+)\b", opciones);
        if (!match.Success) match = Regex.Match(texto, @"\bREM\s+([A-Za-z]+)\b", opciones);
        return match.Success ? match.Groups[1].Value.ToUpperInvariant() : string.Empty;
    }

    private static string Clave(string hoja) => hoja.Trim().ToUpperInvariant();
    private static bool TienePrestacion(RemRowDefinition fila) => !string.IsNullOrWhiteSpace(fila.CodigoPrestacion);

    private static async Task<SerieRem> SerieAsync(RemToolDataContext db, string serie, CancellationToken ct) =>
        await db.SerieRem.AsNoTracking().FirstOrDefaultAsync(s => s.Nombre.ToUpper() == serie, ct)
        ?? throw new InvalidOperationException($"La serie '{serie}' no existe en la base de datos.");

    private static IQueryable<Registro> RegistrosDe(RemToolDataContext db, int versionId) =>
        db.Registro.Where(r => db.Prestacion.Any(p => p.Id == r.id_prestacion && p.id_version == versionId));

    private static VersionHojaRem Construir(int idVersion, int idHoja, List<RemSectionDefinition> definiciones)
    {
        var versionHoja = new VersionHojaRem { IdVersion = idVersion, IdHoja = idHoja, Orden = definiciones[0].Orden };
        foreach (var d in definiciones)
        {
            var seccion = new SeccionRem
            {
                IdHojaRem = idHoja, Codigo = d.Codigo, Nombre = d.Titulo, Orden = d.Orden,
                RangoDiccionario = d.RangoDiccionario, RangoBase = d.RangoBase,
                FilaInicio = d.FilaInicio, ColumnaInicio = d.ColumnaInicio, FilaFin = d.FilaFin, ColumnaFin = d.ColumnaFin,
                OffsetPrestacion = d.OffsetPrestacion, OffsetColumna = d.OffsetColumna,
                HtmlEstructura = RemStructureHtmlRenderer.Render(d), VersionHoja = versionHoja
            };
            foreach (var f in d.Filas)
            {
                var fila = new FilaSeccionRem { Orden = f.Orden, FilaOrigen = f.FilaOrigen, TienePrestacion = TienePrestacion(f), TipoFila = f.TipoFila, Seccion = seccion };
                var celdas = new Dictionary<RemCellDefinition, CeldaSeccionRem>();
                foreach (var c in f.Celdas)
                    fila.Celdas.Add(celdas[c] = new CeldaSeccionRem
                    {
                        FilaOrigen = c.FilaOrigen, ColumnaOrigen = c.ColumnaOrigen, Valor = c.Valor,
                        CeldaDiccionario = c.CeldaDiccionario, CeldaBase = c.CeldaBase, RowSpan = c.RowSpan, ColSpan = c.ColSpan,
                        EsCeldaAncla = c.EsCeldaAncla, EsEditable = c.EsEditable, EsEntradaPrestacion = c.EsEntradaPrestacion,
                        EsTotal = c.EsTotal, TipoTotal = c.TipoTotal, FormulaOrigen = c.FormulaOrigen,
                        DependenciasTotal = c.DependenciasTotal, OperacionTotal = c.OperacionTotal,
                        EstiloOrigen = c.EstiloOrigen, ColorFondo = c.ColorFondo, Fila = fila
                    });
                if (TienePrestacion(f))
                {
                    var prestacion = new Prestacion
                    {
                        id_version = idVersion, id_hoja = idHoja, CodigoPrestacion = f.CodigoPrestacion!, Nombre = f.NombrePrestacion, Orden = f.Orden,
                        IsEnabled = true, Seccion = seccion, FilaSeccion = fila, Coordenada = f.Coordenadas.Select(c => c.CeldaBase).ToList()
                    };
                    foreach (var c in f.Coordenadas)
                        prestacion.Coordenadas.Add(new CoordenadaPrestacion
                        {
                            Orden = c.Orden, CodigoColumna = c.CodigoColumna, CeldaDiccionario = c.CeldaDiccionario, CeldaBase = c.CeldaBase,
                            Prestacion = prestacion, Celda = celdas[c.Celda]
                        });
                    fila.Prestacion = prestacion;
                    seccion.Prestacions.Add(prestacion);
                }
                seccion.Filas.Add(fila);
            }
            versionHoja.Secciones.Add(seccion);
        }
        return versionHoja;
    }

    // informe_rem guarda ids de sección sin FK: al reemplazar, se reapuntan por código (hoja:rango).
    private static async Task<IReadOnlyList<string>> RemapearInformesAsync(RemToolDataContext db, Dictionary<long, string> viejas,
        Dictionary<string, long> nuevas, CancellationToken ct)
    {
        var avisos = new List<string>();
        if (viejas.Count == 0) return avisos;
        foreach (var informe in await db.InformeRem.ToListAsync(ct))
        {
            if (!informe.SeccionIds.Any(viejas.ContainsKey)) continue;
            var ids = new List<long>();
            foreach (var id in informe.SeccionIds)
                if (!viejas.TryGetValue(id, out var codigo)) ids.Add(id);
                else if (nuevas.TryGetValue(codigo, out var nuevo)) ids.Add(nuevo);
                else avisos.Add($"Informe '{informe.Nombre}': la sección {codigo} ya no existe y se quitó.");
            informe.SeccionIds = ids;
        }
        await db.SaveChangesAsync(ct);
        return avisos;
    }
}
