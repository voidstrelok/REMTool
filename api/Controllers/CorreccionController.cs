using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using OfficeOpenXml;
using RemTool.Services;
using RemTool.Shared;
using Cambios = System.Collections.Generic.Dictionary<string, System.Collections.Generic.Dictionary<string, int[]>>;
using Registros = System.Collections.Generic.Dictionary<int, RemTool.Controllers.ConsultaREMController.RegistroConsultaDto>;

namespace RemTool.Controllers;

/// <summary>
/// Correcciones de un REM ya enviado: el sector elige mes, establecimiento y serie, agrega secciones (cargadas con la
/// información actual) y edita sus celdas. Tablas de la migración AddCorreccionesRem; SQL directo, como EntregaController.
/// Información actual = último reporte cargado (Consultar REM); si no hay, la planilla enviada por Enviar REM.
/// cambios = { id_seccion: { celda: [antes, después] } }. Estados y permisos iguales a las entregas.
/// </summary>
[ApiController]
[Route("api/correccion")]
public sealed class CorreccionController(RemToolDataContext db, IRemAnalyzer analyzer) : ControllerBase
{
    static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    public sealed record CorreccionRow(int Id, long IdSector, string Sector, long IdEstablecimiento, string CodDeis, string Establecimiento,
        string Serie, int IdVersion, string Version, int Mes, int Año, string Estado, string? Motivo, string Cambios,
        string CreadoPor, DateTime CreadoEn, DateTime? EnviadaEn, DateTime? AceptadaEn);
    public sealed record EstablecimientoRow(long Id, string CodDeis, string Nombre, string Serie);
    public sealed record ArchivoRow(string Nombre, byte[] Bytes);
    public sealed record NuevaRequest(int Mes, int Año, long IdEstablecimiento, string? Serie);
    public sealed record MotivoRequest(string? Motivo);
    public sealed record ComentarioRequest(string? Comentario);

    string Usuario => User.Identity!.Name!;

    // ── Sector ────────────────────────────────────────────────────────────────

    [HttpGet("mias"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Mias(CancellationToken ct) =>
        Ok((await FilasAsync(ct, """WHERE c.id_sector = {0} ORDER BY c.creado_en DESC""", await SectorAsync(ct))).Select(Resumen));

    /// <summary>Establecimientos del sector con las series que envían.</summary>
    [HttpGet("mias/opciones"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Opciones(CancellationToken ct)
    {
        var sector = await SectorAsync(ct);
        var filas = await db.Database.SqlQuery<EstablecimientoRow>($"""
            SELECT e.id AS "Id", COALESCE(e.cod_deis, '') AS "CodDeis", e.nombre AS "Nombre", s.nombre AS "Serie"
            FROM "REMTool".establecimiento e
            JOIN "REMTool".establecimiento_serie es ON es.id_establecimiento = e.id
            JOIN "REMTool".serie_rem s ON s.id = es.id_serie
            WHERE e.id_sector = {sector} ORDER BY e.nombre, s.nombre
            """).ToListAsync(ct);
        return Ok(filas.GroupBy(f => (f.Id, f.CodDeis, f.Nombre))
            .Select(g => new { id = g.Key.Id, codDeis = g.Key.CodDeis, nombre = g.Key.Nombre, series = g.Select(f => f.Serie) }));
    }

    /// <summary>Crea la corrección, o devuelve la que ya está abierta para esa planilla.</summary>
    [HttpPost("mias"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Crear(NuevaRequest req, CancellationToken ct)
    {
        if (req.Mes is < 1 or > 12 || req.Año is < 2000 or > 2100 || string.IsNullOrWhiteSpace(req.Serie))
            return BadRequest(new { error = "Indique mes, año, establecimiento y serie." });
        var sector = await SectorAsync(ct);
        var serie = req.Serie.Trim().ToUpperInvariant();
        var propio = await db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM "REMTool".establecimiento WHERE id = {req.IdEstablecimiento} AND id_sector = {sector}) AS "Value"
            """).SingleAsync(ct);
        if (!propio) return BadRequest(new { error = "El establecimiento no pertenece a su sector." });

        var version = await VersionConDatosAsync(req.IdEstablecimiento, serie, req.Mes, req.Año, ct);
        if (version is null)
            return BadRequest(new { error = $"No hay datos de la Serie {serie} de {req.Mes:D2}/{req.Año} para este establecimiento. Si no la envió, súbala en Enviar REM." });

        var id = (await db.Database.SqlQuery<int>($"""
            INSERT INTO "REMTool".correccion_rem (id_sector, id_establecimiento, serie, id_version, mes, "año", creado_por)
            VALUES ({sector}, {req.IdEstablecimiento}, {serie}, {version}, {req.Mes}, {req.Año}, {Usuario})
            ON CONFLICT (id_establecimiento, serie, mes, "año") WHERE estado <> 'aceptada' DO NOTHING
            RETURNING id AS "Value"
            """).ToListAsync(ct)).SingleOrDefault(); // RETURNING: no componer.
        if (id != 0)
        {
            await EventoAsync(id, "correccion_creada", null, ct);
            return Ok(new { id, existente = false });
        }
        id = await db.Database.SqlQuery<int>($"""
            SELECT id AS "Value" FROM "REMTool".correccion_rem
            WHERE id_establecimiento = {req.IdEstablecimiento} AND serie = {serie} AND mes = {req.Mes} AND "año" = {req.Año} AND estado <> 'aceptada'
            """).SingleAsync(ct);
        return Ok(new { id, existente = true });
    }

    [HttpGet("mias/{id:int}"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> MiaDetalle(int id, CancellationToken ct) =>
        await MiaAsync(id, ct) is { } c ? Ok(await DetalleAsync(c, ct)) : NoEncontrada();

    /// <summary>Agrega la sección o reemplaza sus cambios. Cuerpo: { celda: valor } de las celdas editadas (vacío = sólo agregar).</summary>
    [HttpPut("mias/{id:int}/secciones/{idSeccion:long}"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> GuardarSeccion(int id, long idSeccion, Dictionary<string, int>? valores, CancellationToken ct)
    {
        var c = await MiaAsync(id, ct);
        if (c is null) return NoEncontrada();
        if (!Editable(c.Estado)) return NoEditable(c.Estado);
        var s = (await CargarSeccionesAsync(c, [idSeccion], ct)).FirstOrDefault();
        if (s is null) return NotFound(new { error = "La sección no corresponde a la versión de esta planilla." });

        var tabla = ConsultaREMController.ConstruirTabla(s, await DatosAsync(c, ct), true);
        var editables = Editables(s, tabla).ToDictionary(x => x, StringComparer.OrdinalIgnoreCase);
        var nuevos = new Dictionary<string, int[]>();
        foreach (var (celda, valor) in valores ?? [])
        {
            if (!editables.TryGetValue(celda, out var canonica)) return BadRequest(new { error = $"La celda {celda} no se puede corregir." });
            if (valor < 0) return BadRequest(new { error = $"La celda {celda} no puede ser negativa." });
            var antes = Entero(tabla.Valores.GetValueOrDefault(canonica));
            if (antes != valor) nuevos[canonica] = [antes, valor];
        }

        var json = JsonSerializer.Serialize(new Cambios { [idSeccion.ToString(CultureInfo.InvariantCulture)] = nuevos });
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".correccion_rem SET cambios = cambios || {json}::jsonb WHERE id = {id} AND estado IN ('preparacion', 'devuelta')
            """, ct);
        return n == 0 ? Conflict(new { error = "La corrección cambió de estado; recargue la página." }) : Ok(Seccion(s, tabla, nuevos));
    }

    /// <summary>
    /// Lee un .xlsm y devuelve sus secciones con datos: { celda: [actual, archivo] }, sin las celdas en 0 en ambos. No guarda:
    /// el sector elige cuáles cargar y si cada una reemplaza o suma, y se guardan con GuardarSeccion.
    /// </summary>
    [HttpPost("mias/{id:int}/planilla"), Authorize(Policy = "Sector"), RequestSizeLimit(EntregaController.MaxArchivo)]
    public async Task<IActionResult> CompararPlanilla(int id, IFormFile? archivo, CancellationToken ct)
    {
        var c = await MiaAsync(id, ct);
        if (c is null) return NoEncontrada();
        if (!Editable(c.Estado)) return NoEditable(c.Estado);
        var (bytes, error) = await EntregaController.LeerXlsmAsync(archivo, ct);
        if (bytes is null) return BadRequest(new { error });

        // Sólo se exige la misma versión (y su serie): el mes y el establecimiento del archivo no se comprueban.
        try
        {
            var analisis = await analyzer.AnalizarAsync(new MemoryStream(bytes),
                new RemAnalysisExpectations { Serie = c.Serie, Version = c.Version, SoloValidarSerieYVersion = true }, ct);
            var distintos = analisis.Validaciones.Where(v => v.Campo is "serie" or "version").Select(v => v.Mensaje).ToList();
            if (distintos.Count > 0) return BadRequest(new { error = string.Join(" ", distintos) });
        }
        catch (RemAnalysisException ex) { return BadRequest(new { error = ex.Message }); }

        // Valor actual por sección y celda; mismas coordenadas que ConstruirTabla.
        var datos = await DatosAsync(c, ct);
        var actuales = new Dictionary<(long, string), int>();
        foreach (var p in await db.Prestacion.AsNoTracking().Include(p => p.Coordenadas).Where(p => p.id_version == c.IdVersion && p.IdSeccion != null).ToListAsync(ct))
        {
            var coordenadas = Coordenadas(p);
            for (var i = 0; i < coordenadas.Count; i++)
                actuales[(p.IdSeccion!.Value, coordenadas[i].ToUpperInvariant())] = datos.GetValueOrDefault(p.Id)?.Valores.ElementAtOrDefault(i) ?? 0;
        }
        // Mismo criterio que Editables, sin cargar la estructura completa de la versión.
        var celdas = await db.SeccionRem.AsNoTracking()
            .Where(s => s.VersionHoja != null && s.VersionHoja.IdVersion == c.IdVersion)
            .SelectMany(s => s.Filas.SelectMany(f => f.Celdas)
                .Where(x => x.EsEntradaPrestacion && !x.EsTotal && string.IsNullOrWhiteSpace(x.FormulaOrigen))
                .Select(x => new { s.Id, Hoja = s.VersionHoja!.HojaRem.Nombre, x.CeldaBase }))
            .ToListAsync(ct);

        using var package = new ExcelPackage(new MemoryStream(bytes));
        var avisos = new List<string>();
        var secciones = new List<object>();
        foreach (var hoja in celdas.GroupBy(x => x.Hoja))
        {
            if (package.Workbook.Worksheets[hoja.Key] is not { } ws) { avisos.Add($"El archivo no tiene la hoja {hoja.Key}."); continue; }
            foreach (var seccion in hoja.GroupBy(x => x.Id))
            {
                var valores = new Dictionary<string, int[]>();
                foreach (var celda in seccion.Select(x => x.CeldaBase).Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    if (!actuales.TryGetValue((seccion.Key, celda.ToUpperInvariant()), out var actual)) continue;
                    var valor = LeerCelda(ws.Cells[celda].Value);
                    if (valor is null) avisos.Add($"{hoja.Key} {celda}: «{ws.Cells[celda].Text}» no es un número entero; no se carga.");
                    if (valor is { } v && (v != 0 || actual != 0)) valores[celda] = [actual, v];
                }
                // Una sección en cero en el archivo no se ofrece: para dejarla en 0 se agrega a mano.
                if (valores.Values.Any(v => v[1] != 0)) secciones.Add(new { idSeccion = seccion.Key, valores });
            }
        }
        return Ok(new { secciones, avisos });
    }

    [HttpDelete("mias/{id:int}/secciones/{idSeccion:long}"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> QuitarSeccion(int id, long idSeccion, CancellationToken ct)
    {
        var c = await MiaAsync(id, ct);
        if (c is null) return NoEncontrada();
        if (!Editable(c.Estado)) return NoEditable(c.Estado);
        await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".correccion_rem SET cambios = cambios - {idSeccion.ToString(CultureInfo.InvariantCulture)}
            WHERE id = {id} AND estado IN ('preparacion', 'devuelta')
            """, ct);
        return NoContent();
    }

    /// <summary>Guarda el motivo como borrador, antes de enviar.</summary>
    [HttpPut("mias/{id:int}/motivo"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> GuardarMotivo(int id, MotivoRequest req, CancellationToken ct)
    {
        var c = await MiaAsync(id, ct);
        if (c is null) return NoEncontrada();
        if (!Editable(c.Estado)) return NoEditable(c.Estado);
        await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".correccion_rem SET motivo = {EntregaController.Recortar(req.Motivo)} WHERE id = {id} AND estado IN ('preparacion', 'devuelta')
            """, ct);
        return NoContent();
    }

    [HttpPost("mias/{id:int}/enviar"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Enviar(int id, MotivoRequest req, CancellationToken ct)
    {
        var c = await MiaAsync(id, ct);
        if (c is null) return NoEncontrada();
        if (!Editable(c.Estado)) return NoEditable(c.Estado);
        var motivo = EntregaController.Recortar(req.Motivo);
        if (motivo is null) return BadRequest(new { error = "Explique qué se corrige y por qué." });
        // Las secciones agregadas sin cambios no se envían.
        var cambios = Leer(c.Cambios).Where(kv => kv.Value.Count > 0).ToDictionary();
        if (cambios.Count == 0) return BadRequest(new { error = "No hay celdas modificadas para enviar." });

        var json = JsonSerializer.Serialize(cambios);
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".correccion_rem SET estado = 'enviada', enviada_en = now(), motivo = {motivo}, cambios = {json}::jsonb
            WHERE id = {id} AND estado IN ('preparacion', 'devuelta')
            """, ct);
        if (n == 0) return Conflict(new { error = "La corrección cambió de estado; recargue la página." });
        await EventoAsync(id, "correccion_enviada", motivo, ct);
        return Ok(await DetalleAsync((await MiaAsync(id, ct))!, ct));
    }

    [HttpDelete("mias/{id:int}"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Borrar(int id, CancellationToken ct)
    {
        var c = await MiaAsync(id, ct);
        if (c is null) return NoEncontrada();
        if (!Editable(c.Estado)) return NoEditable(c.Estado);
        await db.Database.ExecuteSqlAsync($"""DELETE FROM "REMTool".correccion_rem WHERE id = {id} AND estado IN ('preparacion', 'devuelta')""", ct);
        return NoContent();
    }

    // ── Departamento ─────────────────────────────────────────────────────────

    /// <summary>Enviadas primero; los borradores de los sectores no se muestran.</summary>
    [HttpGet, Authorize]
    public async Task<IActionResult> Lista(CancellationToken ct) => Ok((await FilasAsync(ct, """
        WHERE c.estado <> 'preparacion' ORDER BY c.estado = 'enviada' DESC, COALESCE(c.enviada_en, c.creado_en) DESC LIMIT 200
        """)).Select(Resumen));

    /// <summary>Correcciones aceptadas desde una fecha, una fila por planilla y hoja, para el reporte que se copia a Excel o al correo.</summary>
    [HttpGet("reporte"), Authorize]
    public async Task<IActionResult> Reporte(DateTime desde, CancellationToken ct)
    {
        var aceptadas = await FilasAsync(ct, "WHERE c.estado = 'aceptada' AND c.aceptada_en >= {0} ORDER BY c.aceptada_en, c.id", desde.ToUniversalTime());
        var cambios = aceptadas.ToDictionary(c => c.Id, c => Leer(c.Cambios));
        var ids = cambios.Values.SelectMany(x => x.Keys).Select(long.Parse).Distinct().ToList();
        var secciones = await db.SeccionRem.AsNoTracking().Where(s => ids.Contains(s.Id))
            .OrderBy(s => s.VersionHoja!.Orden).ThenBy(s => s.Orden)
            .Select(s => new { s.Id, Hoja = s.VersionHoja!.HojaRem.Nombre }).ToListAsync(ct);
        return Ok(aceptadas.SelectMany(c => secciones
            .Select(s => new { s.Hoja, Celdas = cambios[c.Id].GetValueOrDefault(s.Id.ToString(CultureInfo.InvariantCulture))?.Keys.ToList() ?? [] })
            .Where(s => s.Celdas.Count > 0)
            .GroupBy(s => s.Hoja)
            .Select(g => new
            {
                c.Mes, archivo = $"{c.CodDeis}{c.Serie}{c.Mes:D2}corr", c.Version, hoja = g.Key,
                celda = string.Join(",", g.SelectMany(s => s.Celdas)), comentario = c.Motivo ?? "",
            })));
    }

    [HttpGet("{id:int}"), Authorize]
    public async Task<IActionResult> Detalle(int id, CancellationToken ct) =>
        await FilaAsync(id, ct) is { } c ? Ok(await DetalleAsync(c, ct)) : NoEncontrada();

    [HttpPost("{id:int}/aceptar"), Authorize]
    public async Task<IActionResult> Aceptar(int id, ComentarioRequest req, CancellationToken ct)
    {
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".correccion_rem SET estado = 'aceptada', aceptada_en = now() WHERE id = {id} AND estado = 'enviada'
            """, ct);
        if (n == 0) return Conflict(new { error = "Sólo se puede aceptar una corrección enviada." });
        await EventoAsync(id, "correccion_aceptada", EntregaController.Recortar(req.Comentario), ct);
        return Ok(await DetalleAsync((await FilaAsync(id, ct))!, ct));
    }

    [HttpPost("{id:int}/devolver"), Authorize]
    public async Task<IActionResult> Devolver(int id, ComentarioRequest req, CancellationToken ct)
    {
        var comentario = EntregaController.Recortar(req.Comentario);
        if (comentario is null) return BadRequest(new { error = "Indique qué debe revisar el sector." });
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".correccion_rem SET estado = 'devuelta' WHERE id = {id} AND estado = 'enviada'
            """, ct);
        if (n == 0) return Conflict(new { error = "Sólo se puede devolver una corrección enviada." });
        await EventoAsync(id, "correccion_devuelta", comentario, ct);
        return Ok(await DetalleAsync((await FilaAsync(id, ct))!, ct));
    }

    /// <summary>El .xlsm que subió el sector por Enviar REM, con los cambios escritos: el mismo archivo que antes llegaba por correo.</summary>
    [HttpGet("{id:int}/archivo"), Authorize]
    public async Task<IActionResult> Archivo(int id, CancellationToken ct)
    {
        var c = await FilaAsync(id, ct);
        if (c is null) return NoEncontrada();
        var original = (await Planilla<ArchivoRow>(c, """SELECT p.nombre_archivo AS "Nombre", p.archivo AS "Bytes" """,
            "AND p.archivo IS NOT NULL ORDER BY p.subido_en DESC LIMIT 1").ToListAsync(ct)).FirstOrDefault();
        if (original is null)
            return NotFound(new { error = "No está el archivo original de esta planilla (no se envió por Enviar REM o ya se eliminó). Aplique los cambios sobre su copia." });

        var cambios = Leer(c.Cambios);
        var ids = cambios.Keys.Select(long.Parse).ToList();
        var hojas = await db.SeccionRem.AsNoTracking().Where(s => ids.Contains(s.Id))
            .Select(s => new { s.Id, Hoja = s.VersionHoja!.HojaRem.Nombre }).ToDictionaryAsync(s => s.Id.ToString(CultureInfo.InvariantCulture), s => s.Hoja, ct);
        using var package = new ExcelPackage(new MemoryStream(original.Bytes));
        foreach (var (seccion, celdas) in cambios)
        {
            var hoja = hojas.TryGetValue(seccion, out var nombre) ? package.Workbook.Worksheets[nombre] : null;
            if (hoja is null) return BadRequest(new { error = $"El archivo original no tiene la hoja {nombre ?? seccion} de la corrección." });
            foreach (var (celda, valor) in celdas) hoja.Cells[celda].Value = valor[1];
        }
        Completar(package, c, await db.Establecimiento.AsNoTracking().FirstAsync(e => e.Id == c.IdEstablecimiento, ct),
            await db.Prestacion.AsNoTracking().Include(p => p.HojaRem).Include(p => p.Coordenadas).Where(p => p.id_version == c.IdVersion).ToListAsync(ct));
        return File(package.GetAsByteArray(), "application/vnd.ms-excel.sheet.macroEnabled.12", $"{Path.GetFileNameWithoutExtension(original.Nombre)}-corregido.xlsm");
    }

    /// <summary>
    /// La plantilla base de la versión de la planilla, con los datos del mes del establecimiento (reporte cargado o planilla
    /// enviada con sus complementarias) y la corrección escrita encima. soloSecciones: sólo las secciones corregidas.
    /// </summary>
    [HttpGet("{id:int}/plantilla"), Authorize]
    public async Task<IActionResult> Plantilla(int id, bool soloSecciones, CancellationToken ct)
    {
        var c = await FilaAsync(id, ct);
        if (c is null) return NoEncontrada();
        var plantilla = await PlantillaRem.ObtenerAsync(db, c.Serie, c.IdVersion, ct);
        if (plantilla is null) return NotFound(new { error = $"No hay plantilla base para la versión {c.Version}. Súbala en el panel admin (Estructura)." });

        var cambios = Leer(c.Cambios);
        var ids = cambios.Keys.Select(long.Parse).ToList();
        var datos = await DatosAsync(c, ct);
        var prestaciones = await db.Prestacion.AsNoTracking().Include(p => p.HojaRem).Include(p => p.Coordenadas)
            .Where(p => p.id_version == c.IdVersion && (!soloSecciones || (p.IdSeccion != null && ids.Contains(p.IdSeccion.Value))))
            .ToListAsync(ct);
        var hojas = await db.SeccionRem.AsNoTracking().Where(s => ids.Contains(s.Id))
            .Select(s => new { s.Id, Hoja = s.VersionHoja!.HojaRem.Nombre }).ToDictionaryAsync(s => s.Id.ToString(CultureInfo.InvariantCulture), s => s.Hoja, ct);
        var establecimiento = await db.Establecimiento.AsNoTracking().FirstAsync(e => e.Id == c.IdEstablecimiento, ct);

        using var package = new ExcelPackage(new MemoryStream(plantilla));
        // Mismas coordenadas que ConstruirTabla; fórmulas y celdas bloqueadas de la plantilla no se tocan.
        foreach (var p in prestaciones)
        {
            if (!datos.TryGetValue(p.Id, out var registro) || package.Workbook.Worksheets[p.HojaRem.Nombre] is not { } hoja) continue;
            var coordenadas = Coordenadas(p);
            for (var i = 0; i < coordenadas.Count && i < registro.Valores.Count; i++)
            {
                var celda = hoja.Cells[coordenadas[i]];
                if (string.IsNullOrWhiteSpace(celda.Formula) && !celda.Style.Locked) celda.Value = registro.Valores[i];
            }
        }
        foreach (var (seccion, celdas) in cambios)
        {
            var hoja = hojas.TryGetValue(seccion, out var nombreHoja) ? package.Workbook.Worksheets[nombreHoja] : null;
            if (hoja is null) return BadRequest(new { error = $"La plantilla base no tiene la hoja {nombreHoja ?? seccion} de la corrección." });
            foreach (var (celda, valor) in celdas) hoja.Cells[celda].Value = valor[1];
        }
        Completar(package, c, establecimiento, prestaciones);
        return File(package.GetAsByteArray(), "application/vnd.ms-excel.sheet.macroEnabled.12",
            $"{c.CodDeis}{c.Serie}{c.Mes:D2}-{(soloSecciones ? "secciones-corregidas" : "corregido")}.xlsm");
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    static List<string> Coordenadas(Prestacion p) =>
        p.Coordenadas.Count > 0 ? p.Coordenadas.OrderBy(x => x.Orden).Select(x => x.CeldaBase).ToList() : p.Coordenada;

    /// <summary>
    /// Deja la planilla lista para enviar: hoja NOMBRE, ceros en las celdas vacías de cada fila con datos (la hoja Control
    /// marca error si quedan en blanco) y fórmulas recalculadas. Cada prestación es una fila; las filas sin datos quedan igual.
    /// </summary>
    static void Completar(ExcelPackage package, CorreccionRow c, Establecimiento establecimiento, List<Prestacion> prestaciones)
    {
        if (package.Workbook.Worksheets["NOMBRE"] is { } nombre && c.CodDeis.Length == 6)
            ConstruirRemService.CompletarEncabezado(nombre, establecimiento, c.CodDeis, c.Mes);
        foreach (var p in prestaciones)
        {
            if (package.Workbook.Worksheets[p.HojaRem.Nombre] is not { } hoja) continue;
            var celdas = Coordenadas(p).Select(x => hoja.Cells[x]).Where(x => string.IsNullOrWhiteSpace(x.Formula) && !x.Style.Locked).ToList();
            if (celdas.All(x => x.Value?.ToString()?.Trim() is null or "" or "0")) continue;
            foreach (var celda in celdas.Where(x => string.IsNullOrWhiteSpace(x.Value?.ToString()))) celda.Value = 0;
        }
        package.Workbook.Calculate();
    }

    Task<long> SectorAsync(CancellationToken ct) => db.Database.SqlQuery<long>($"""
        SELECT id_sector AS "Value" FROM "REMTool".usuario_interno WHERE usuario = {Usuario} AND id_sector IS NOT NULL
        """).SingleAsync(ct);

    const string Select = """
        SELECT c.id AS "Id", c.id_sector AS "IdSector", s.nombre AS "Sector", c.id_establecimiento AS "IdEstablecimiento",
               COALESCE(e.cod_deis, '') AS "CodDeis", e.nombre AS "Establecimiento", c.serie AS "Serie", c.id_version AS "IdVersion",
               COALESCE(v.nombre, '') AS "Version", c.mes AS "Mes", c."año" AS "Año", c.estado AS "Estado", c.motivo AS "Motivo",
               c.cambios::text AS "Cambios", c.creado_por AS "CreadoPor", c.creado_en AS "CreadoEn", c.enviada_en AS "EnviadaEn", c.aceptada_en AS "AceptadaEn"
        FROM "REMTool".correccion_rem c
        JOIN "REMTool".sector s ON s.id = c.id_sector
        JOIN "REMTool".establecimiento e ON e.id = c.id_establecimiento
        LEFT JOIN "REMTool".version_rem v ON v.id = c.id_version
        """;

    Task<List<CorreccionRow>> FilasAsync(CancellationToken ct, string resto, params object[] args) =>
        db.Database.SqlQueryRaw<CorreccionRow>(Select + " " + resto, args).ToListAsync(ct);

    async Task<CorreccionRow?> FilaAsync(int id, CancellationToken ct) => (await FilasAsync(ct, "WHERE c.id = {0}", id)).FirstOrDefault();

    async Task<CorreccionRow?> MiaAsync(int id, CancellationToken ct) =>
        (await FilasAsync(ct, "WHERE c.id = {0} AND c.id_sector = {1}", id, await SectorAsync(ct))).FirstOrDefault();

    /// <summary>Consulta sobre la planilla base enviada por Enviar REM para la corrección (misma versión). Alias p.</summary>
    IQueryable<T> Planilla<T>(CorreccionRow c, string select, string resto) => db.Database.SqlQueryRaw<T>(select + """

        FROM "REMTool".planilla_rem p JOIN "REMTool".entrega_rem e ON e.id = p.id_entrega
        WHERE p.id_base IS NULL AND p.id_establecimiento = {0} AND upper(p.serie) = {1} AND e.mes = {2} AND e."año" = {3} AND p.version = {4}

        """ + resto, c.IdEstablecimiento, c.Serie, c.Mes, c.Año, c.Version);

    /// <summary>Versión de los datos que existen para esa planilla: la del último reporte cargado o la de la planilla enviada.</summary>
    async Task<int?> VersionConDatosAsync(long establecimiento, string serie, int mes, int año, CancellationToken ct) =>
        await db.Registro.AsNoTracking()
            .Where(g => g.Reporte.id_establecimiento == establecimiento && g.Reporte.Mes == mes && g.Reporte.Año == año && g.Prestacion.VersionRem.SerieRem.Nombre == serie)
            .OrderByDescending(g => g.id_reporte).Select(g => (int?)g.Prestacion.id_version).FirstOrDefaultAsync(ct)
        ?? (await db.Database.SqlQuery<int>($"""
            SELECT v.id AS "Value"
            FROM "REMTool".planilla_rem p JOIN "REMTool".entrega_rem e ON e.id = p.id_entrega
            JOIN "REMTool".version_rem v ON v.nombre = p.version JOIN "REMTool".serie_rem s ON s.id = v.id_serie AND s.nombre = {serie}
            WHERE p.id_base IS NULL AND p.id_establecimiento = {establecimiento} AND upper(p.serie) = {serie} AND e.mes = {mes} AND e."año" = {año}
            ORDER BY p.subido_en DESC LIMIT 1
            """).ToListAsync(ct)).Cast<int?>().FirstOrDefault();

    /// <summary>Valores actuales por prestación. Si se cargó un reporte posterior a una corrección aceptada, ese reporte manda.</summary>
    async Task<Registros> DatosAsync(CorreccionRow c, CancellationToken ct)
    {
        var reporte = await db.Reporte.AsNoTracking()
            .Where(r => r.id_establecimiento == c.IdEstablecimiento && r.Mes == c.Mes && r.Año == c.Año && r.Registros.Any(g => g.Prestacion.id_version == c.IdVersion))
            .OrderByDescending(r => r.Id).Select(r => (int?)r.Id).FirstOrDefaultAsync(ct);
        if (reporte is not null)
            return ConsultaREMController.ConsolidarRegistros(await db.Registro.AsNoTracking()
                .Where(g => g.id_reporte == reporte && g.Prestacion.id_version == c.IdVersion)
                .Select(g => new ConsultaREMController.RegistroConsultaDto { IdPrestacion = g.id_prestacion, Valores = g.Valor })
                .ToListAsync(ct));

        // Sin reporte: la planilla base enviada más sus complementarias (el mes compilado).
        var idBase = (await Planilla<int>(c, """SELECT p.id AS "Value" """, "ORDER BY p.subido_en DESC LIMIT 1").ToListAsync(ct)).Cast<int?>().FirstOrDefault();
        if (idBase is null) return [];
        var jsons = await db.Database.SqlQuery<string>($"""
            SELECT analisis::text AS "Value" FROM "REMTool".planilla_rem WHERE id = {idBase} OR id_base = {idBase}
            """).ToListAsync(ct);
        var ids = (await db.Prestacion.AsNoTracking().Where(p => p.id_version == c.IdVersion).Select(p => new { p.Id, p.CodigoPrestacion }).ToListAsync(ct))
            .DistinctBy(p => p.CodigoPrestacion).ToDictionary(p => p.CodigoPrestacion, p => p.Id);
        return ConsultaREMController.ConsolidarRegistros(jsons.SelectMany(j => JsonSerializer.Deserialize<AnalisisRemDTO>(j, Web)!.Datos)
            .Where(d => ids.ContainsKey(d.Prestacion))
            .Select(d => new ConsultaREMController.RegistroConsultaDto { IdPrestacion = ids[d.Prestacion], Valores = d.Valores.Select(v => Entero(v)).ToList() }));
    }

    Task<List<SeccionRem>> CargarSeccionesAsync(CorreccionRow c, List<long> ids, CancellationToken ct) => db.SeccionRem.AsNoTracking()
        .Where(s => ids.Contains(s.Id) && s.VersionHoja != null && s.VersionHoja.IdVersion == c.IdVersion)
        .Include(s => s.VersionHoja!).ThenInclude(vh => vh.VersionRem)
        .Include(s => s.VersionHoja!).ThenInclude(vh => vh.HojaRem)
        .Include(s => s.Filas).ThenInclude(f => f.Celdas)
        .Include(s => s.Prestacions).ThenInclude(p => p.Coordenadas)
        .AsSplitQuery()
        .OrderBy(s => s.VersionHoja!.Orden).ThenBy(s => s.Orden)
        .ToListAsync(ct);

    async Task<object> DetalleAsync(CorreccionRow c, CancellationToken ct)
    {
        var cambios = Leer(c.Cambios);
        var disponibles = await db.SeccionRem.AsNoTracking()
            .Where(s => s.VersionHoja != null && s.VersionHoja.IdVersion == c.IdVersion)
            .OrderBy(s => s.VersionHoja!.Orden).ThenBy(s => s.Orden)
            .Select(s => new { id = s.Id, hoja = s.VersionHoja!.HojaRem.Titulo == "" ? s.VersionHoja.HojaRem.Nombre : s.VersionHoja.HojaRem.Titulo, nombre = s.Nombre })
            .ToListAsync(ct);
        var secciones = await CargarSeccionesAsync(c, cambios.Keys.Select(long.Parse).ToList(), ct);
        var datos = secciones.Count > 0 ? await DatosAsync(c, ct) : [];
        var eventos = await db.Database.SqlQuery<EntregaController.EventoRow>($"""
            SELECT usuario AS "Usuario", accion AS "Accion", comentario AS "Comentario", fecha AS "Fecha"
            FROM "REMTool".correccion_evento WHERE id_correccion = {c.Id} ORDER BY fecha, id
            """).ToListAsync(ct);
        var tieneOriginal = (await Planilla<int>(c, """SELECT 1 AS "Value" """, "AND p.archivo IS NOT NULL LIMIT 1").ToListAsync(ct)).Count > 0;
        var tienePlantilla = await db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM "REMTool".plantilla_rem WHERE id = {c.IdVersion}) AS "Value"
            """).SingleAsync(ct);
        return new
        {
            c.Id, c.IdSector, c.Sector, c.IdEstablecimiento, c.CodDeis, c.Establecimiento, c.Serie, c.Version, c.Mes, c.Año, c.Estado,
            c.Motivo, c.CreadoPor, c.CreadoEn, c.EnviadaEn, c.AceptadaEn, tieneOriginal, tienePlantilla, disponibles, eventos,
            secciones = secciones.Select(s => Seccion(s, ConsultaREMController.ConstruirTabla(s, datos, true), cambios[s.Id.ToString(CultureInfo.InvariantCulture)])),
        };
    }

    static object Seccion(SeccionRem s, ConsultaREMController.TablaConsultaDto tabla, Dictionary<string, int[]> cambios)
    {
        var etiquetas = Etiquetas(s);
        return new
        {
            idSeccion = s.Id, hoja = tabla.Hoja, nombre = s.Nombre, html = tabla.Html, valores = tabla.Valores,
            editables = Editables(s, tabla),
            // Sumas que el navegador recalcula al editar.
            totales = s.Filas.SelectMany(f => f.Celdas)
                .Where(x => x.EsTotal && x.OperacionTotal.Equals("SUMA", StringComparison.OrdinalIgnoreCase))
                .DistinctBy(x => x.CeldaBase, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(x => x.CeldaBase, x => x.DependenciasTotal.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)),
            cambios,
            etiquetas = cambios.Keys.ToDictionary(k => k, k => etiquetas.GetValueOrDefault(k) ?? k),
        };
    }

    /// <summary>Celdas de dato de una prestación que no son fórmula: las únicas que el sector puede corregir.</summary>
    static List<string> Editables(SeccionRem s, ConsultaREMController.TablaConsultaDto tabla) => s.Filas.SelectMany(f => f.Celdas)
        .Where(x => x.EsEntradaPrestacion && !x.EsTotal && string.IsNullOrWhiteSpace(x.FormulaOrigen) && tabla.Valores.ContainsKey(x.CeldaBase))
        .Select(x => x.CeldaBase).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    /// <summary>"Prestación · Col01" por celda, para que el departamento lea qué cambió.</summary>
    static Dictionary<string, string> Etiquetas(SeccionRem s)
    {
        var r = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in s.Prestacions)
        {
            var nombre = string.IsNullOrWhiteSpace(p.Nombre) ? p.CodigoPrestacion : p.Nombre.Trim();
            var coordenadas = p.Coordenadas.OrderBy(x => x.Orden).ToList();
            if (coordenadas.Count > 0)
                foreach (var x in coordenadas) r.TryAdd(x.CeldaBase, $"{nombre} · {x.CodigoColumna}");
            else
                for (var i = 0; i < p.Coordenada.Count; i++) r.TryAdd(p.Coordenada[i], $"{nombre} · Col{i + 1:D2}");
        }
        return r;
    }

    static object Resumen(CorreccionRow c)
    {
        var cambios = Leer(c.Cambios);
        return new
        {
            c.Id, c.Sector, c.CodDeis, c.Establecimiento, c.Serie, c.Mes, c.Año, c.Estado, c.CreadoEn, c.EnviadaEn, c.AceptadaEn,
            secciones = cambios.Count(kv => kv.Value.Count > 0), celdas = cambios.Sum(kv => kv.Value.Count),
        };
    }

    Task EventoAsync(int id, string accion, string? comentario, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO "REMTool".correccion_evento (id_correccion, usuario, accion, comentario) VALUES ({id}, {Usuario}, {accion}, {comentario})
        """, ct);

    static Cambios Leer(string json) => JsonSerializer.Deserialize<Cambios>(json)!;

    static int Entero(string? s) =>
        decimal.TryParse(s, NumberStyles.Any, CultureInfo.InvariantCulture, out var d) ? (int)Math.Round(d) : 0;

    /// <summary>Valor de una celda del .xlsm: vacía = 0; null si no es un entero sin signo (texto, decimal, error de fórmula).</summary>
    internal static int? LeerCelda(object? valor) => valor switch
    {
        null => 0,
        string t when string.IsNullOrWhiteSpace(t) => 0,
        string t => int.TryParse(t, NumberStyles.AllowLeadingWhite | NumberStyles.AllowTrailingWhite, CultureInfo.InvariantCulture, out var n) ? n : null,
        double d => d is >= 0 and <= int.MaxValue && d == Math.Floor(d) ? (int)d : null,
        _ => null,
    };

    static bool Editable(string estado) => estado is "preparacion" or "devuelta";

    IActionResult NoEditable(string estado) => Conflict(new
    {
        error = estado == "enviada" ? "La corrección está en revisión; no se puede modificar." : "La corrección ya fue aceptada; inicie una nueva."
    });

    IActionResult NoEncontrada() => NotFound(new { error = "Corrección no encontrada." });
}
