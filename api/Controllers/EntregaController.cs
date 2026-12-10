using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using RemTool.Services;
using RemTool.Shared;

namespace RemTool.Controllers;

/// <summary>
/// Entregas mensuales de estadísticas REM por sector. Tablas creadas por la migración AddEntregasRem; SQL directo.
/// Estados: preparacion → enviada → aceptada; el departamento puede devolver una enviada o reabrir una aceptada (→ devuelta).
/// El sector sólo edita en preparacion/devuelta. Las reglas se evalúan al subir (motor actual sobre el .xlsm) y el
/// resultado queda en planilla_rem.analisis; el .xlsm se borra 90 días después de aceptada (PurgaArchivosEntrega).
/// </summary>
[ApiController]
[Route("api/entrega")]
// Sin [Authorize] de clase: se sumaría a Policy = "Sector". Departamento = [Authorize] por método.
public sealed class EntregaController(RemToolDataContext db, IRemAnalyzer analyzer) : ControllerBase
{
    internal const long MaxArchivo = 30_000_000;
    const int MaxTexto = 2_000;
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public sealed record EntregaRow(int Id, long IdSector, string Sector, int Mes, int Año, string Estado, string JustificacionFaltantes, DateTime? EnviadaEn, DateTime? AceptadaEn);
    public sealed record EsperadaRow(long IdEstablecimiento, string CodDeis, string Establecimiento, string Serie);
    public sealed record PlanillaRow(int Id, long IdEstablecimiento, int? IdBase, string Serie, string Version, string NombreArchivo, string Sha256,
        string Analisis, string Justificaciones, string? Observacion, bool RequiereCambio, bool TieneArchivo, string SubidoPor, DateTime SubidoEn);
    public sealed record EventoRow(string Usuario, string Accion, string? Comentario, DateTime Fecha);
    public sealed record ResumenRow(long IdSector, string Sector, int? Id, string Estado, DateTime? EnviadaEn, DateTime? AceptadaEn, int Esperadas, int Recibidas);
    public sealed record ArchivoZipRow(int Id, string Carpeta, string Nombre);
    public sealed record BaseRow(long IdEstablecimiento, string Serie, string Version);

    public sealed record EnviarRequest(int Mes, int Año, Dictionary<string, string>? Faltantes, string? Comentario);
    public sealed record FaltantesRequest(int Mes, int Año, Dictionary<string, string>? Faltantes);
    public sealed record PeriodoRow(int Mes, int Año);
    public sealed record ComentarioRequest(string? Comentario);
    public sealed record ObservacionPlanilla(int Id, string? Observacion);
    public sealed record DevolverRequest(string? Comentario, List<ObservacionPlanilla>? Planillas);

    string Usuario => User.Identity!.Name!;

    // ── Sector ────────────────────────────────────────────────────────────────

    [HttpGet("mia"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Mia(int mes, int año, CancellationToken ct)
    {
        if (Periodo(mes, año) is { } error) return error;
        var sector = await SectorAsync(ct);
        var entrega = await EntregaAsync(sector, mes, año, ct);
        if (entrega is not null) return Ok(await DetalleAsync(entrega, ct));

        // Aún no sube nada: se muestra lo esperado sin crear la entrega.
        var nombre = await db.Database.SqlQuery<string>($"""SELECT nombre AS "Value" FROM "REMTool".sector WHERE id = {sector}""").SingleAsync(ct);
        var esperadas = await EsperadasAsync(sector, mes, ct);
        return Ok(new
        {
            id = (int?)null, idSector = sector, sector = nombre, mes, año, estado = "preparacion",
            esperadas, faltantes = esperadas, justificacionFaltantes = new Dictionary<string, string>(),
            planillas = Array.Empty<object>(), eventos = Array.Empty<object>(),
        });
    }

    /// <summary>Períodos que el departamento devolvió y esperan corrección.</summary>
    [HttpGet("mia/devueltas"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Devueltas(CancellationToken ct)
    {
        var sector = await SectorAsync(ct);
        return Ok(await db.Database.SqlQuery<PeriodoRow>($"""
            SELECT mes AS "Mes", "año" AS "Año" FROM "REMTool".entrega_rem
            WHERE id_sector = {sector} AND estado = 'devuelta' ORDER BY "año", mes
            """).ToListAsync(ct));
    }

    /// <summary>Guarda el borrador de justificaciones de faltantes ("codDeis|serie" → texto).</summary>
    [HttpPut("mia/faltantes"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> JustificarFaltantes(FaltantesRequest req, CancellationToken ct)
    {
        if (Periodo(req.Mes, req.Año) is { } error) return error;
        var json = JsonSerializer.Serialize(Limpiar(req.Faltantes));
        var sector = await SectorAsync(ct);
        var n = await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "REMTool".entrega_rem (id_sector, mes, "año", justificacion_faltantes) VALUES ({sector}, {req.Mes}, {req.Año}, {json}::jsonb)
            ON CONFLICT (id_sector, mes, "año") DO UPDATE SET justificacion_faltantes = EXCLUDED.justificacion_faltantes
            WHERE entrega_rem.estado IN ('preparacion', 'devuelta')
            """, ct);
        return n == 0 ? Conflict(new { error = "La entrega ya no se puede modificar; recargue la página." }) : NoContent();
    }

    [HttpPost("mia/planillas"), Authorize(Policy = "Sector"), RequestSizeLimit(MaxArchivo)]
    public async Task<IActionResult> Subir([FromForm] int mes, [FromForm(Name = "año")] int año, IFormFile? archivo, [FromForm] int? idBase, CancellationToken ct)
    {
        if (Periodo(mes, año) is { } error) return error;
        var (bytes, errorArchivo) = await LeerXlsmAsync(archivo, ct);
        if (bytes is null) return BadRequest(new { error = errorArchivo });

        var sector = await SectorAsync(ct);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "REMTool".entrega_rem (id_sector, mes, "año") VALUES ({sector}, {mes}, {año}) ON CONFLICT (id_sector, mes, "año") DO NOTHING
            """, ct);
        var entrega = (await EntregaAsync(sector, mes, año, ct))!;
        if (!Editable(entrega.Estado)) return NoEditable(entrega.Estado);

        BaseRow? planillaBase = null;
        if (idBase is not null)
        {
            planillaBase = await db.Database.SqlQuery<BaseRow>($"""
                SELECT id_establecimiento AS "IdEstablecimiento", serie AS "Serie", version AS "Version"
                FROM "REMTool".planilla_rem WHERE id = {idBase} AND id_entrega = {entrega.Id} AND id_base IS NULL
                """).FirstOrDefaultAsync(ct);
            if (planillaBase is null) return NotFound(new { error = "No se encontró la planilla base." });
        }

        AnalisisRemDTO analisis;
        try
        {
            analisis = await analyzer.AnalizarAsync(new MemoryStream(bytes), planillaBase is null
                ? new RemAnalysisExpectations { Mes = mes, Año = año }
                : new RemAnalysisExpectations { Serie = planillaBase.Serie, Version = planillaBase.Version, SoloValidarSerieYVersion = true }, ct);
        }
        catch (RemAnalysisException ex) { return BadRequest(new { error = ex.Message }); }

        // Período (base) o serie/versión (complementaria) distintos: no se guarda. El resto son errores justificables.
        var bloqueantes = analisis.Validaciones.Where(v => v.Campo is "mes" or "año" or "serie" or "version").Select(v => v.Mensaje).ToList();
        if (bloqueantes.Count > 0) return BadRequest(new { error = string.Join(" ", bloqueantes) });

        var json = JsonSerializer.Serialize(analisis, Json);
        var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var nombreArchivo = Path.GetFileName(archivo!.FileName);
        if (nombreArchivo.Length > 260) nombreArchivo = nombreArchivo[^260..];
        int id;
        if (planillaBase is null)
        {
            if (analisis.IdSector != sector)
                return BadRequest(new { error = $"El establecimiento {analisis.CodDeis} - {analisis.NombreEstablecimiento} no pertenece a su sector." });
            var idEstablecimiento = await db.Database.SqlQuery<long>($"""
                SELECT id AS "Value" FROM "REMTool".establecimiento WHERE cod_deis = {analisis.CodDeis}
                """).FirstAsync(ct);
            var mensajes = analisis.Errores.Concat(analisis.Advertencias).ToArray();
            // Reemplazar conserva el id (y sus complementarias) y las justificaciones de los mensajes que siguen apareciendo.
            id = (await db.Database.SqlQuery<int>($"""
                INSERT INTO "REMTool".planilla_rem (id_entrega, id_establecimiento, serie, version, nombre_archivo, sha256, analisis, archivo, subido_por)
                VALUES ({entrega.Id}, {idEstablecimiento}, {analisis.Serie}, {analisis.Version}, {nombreArchivo}, {sha}, {json}::jsonb, {bytes}, {Usuario})
                ON CONFLICT (id_entrega, id_establecimiento, serie) WHERE id_base IS NULL DO UPDATE SET
                    version = EXCLUDED.version, nombre_archivo = EXCLUDED.nombre_archivo, sha256 = EXCLUDED.sha256,
                    analisis = EXCLUDED.analisis, archivo = EXCLUDED.archivo, subido_por = EXCLUDED.subido_por, subido_en = now(),
                    requiere_cambio = false, observacion = NULL,
                    justificaciones = COALESCE((SELECT jsonb_object_agg(j.key, j.value) FROM jsonb_each(planilla_rem.justificaciones) j
                                                WHERE j.key = ANY({mensajes})), jsonb_build_object())
                RETURNING id AS "Value"
                """).ToListAsync(ct)).Single(); // RETURNING: no componer (Single/First envolvería el INSERT en un subselect).
            await EventoAsync(entrega.Id, "subida", $"{analisis.CodDeis} {analisis.NombreEstablecimiento} · Serie {analisis.Serie} · {nombreArchivo}", ct);
        }
        else
        {
            id = (await db.Database.SqlQuery<int>($"""
                INSERT INTO "REMTool".planilla_rem (id_entrega, id_establecimiento, id_base, serie, version, nombre_archivo, sha256, analisis, archivo, subido_por)
                VALUES ({entrega.Id}, {planillaBase.IdEstablecimiento}, {idBase}, {analisis.Serie}, {analisis.Version}, {nombreArchivo}, {sha}, {json}::jsonb, {bytes}, {Usuario})
                RETURNING id AS "Value"
                """).ToListAsync(ct)).Single(); // RETURNING: no componer (Single/First envolvería el INSERT en un subselect).
            await EventoAsync(entrega.Id, "complementaria", $"Serie {analisis.Serie} · {nombreArchivo}", ct);
        }

        return Ok(new { id, analisis });
    }

    [HttpDelete("mia/planillas/{id:int}"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Borrar(int id, CancellationToken ct)
    {
        var (entrega, resultado) = await PlanillaEditableAsync(id, ct);
        if (resultado is not null) return resultado;
        var nombre = await db.Database.SqlQuery<string>($"""SELECT nombre_archivo AS "Value" FROM "REMTool".planilla_rem WHERE id = {id}""").SingleAsync(ct);
        await db.Database.ExecuteSqlAsync($"""DELETE FROM "REMTool".planilla_rem WHERE id = {id}""", ct);
        await EventoAsync(entrega, "borrada", nombre, ct);
        return NoContent();
    }

    /// <summary>Reemplaza las justificaciones de la planilla: { "mensaje de error": "justificación" }.</summary>
    [HttpPut("mia/planillas/{id:int}/justificaciones"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Justificar(int id, Dictionary<string, string>? justificaciones, CancellationToken ct)
    {
        var (_, resultado) = await PlanillaEditableAsync(id, ct);
        if (resultado is not null) return resultado;
        var json = JsonSerializer.Serialize(Limpiar(justificaciones));
        await db.Database.ExecuteSqlAsync($"""UPDATE "REMTool".planilla_rem SET justificaciones = {json}::jsonb WHERE id = {id}""", ct);
        return NoContent();
    }

    /// <summary>Envía la entrega. Exige justificar cada error y cada planilla esperada que falte; las advertencias son opcionales.</summary>
    [HttpPost("mia/enviar"), Authorize(Policy = "Sector")]
    public async Task<IActionResult> Enviar(EnviarRequest req, CancellationToken ct)
    {
        if (Periodo(req.Mes, req.Año) is { } error) return error;
        var entrega = await EntregaAsync(await SectorAsync(ct), req.Mes, req.Año, ct);
        if (entrega is null) return BadRequest(new { error = "Suba al menos una planilla antes de enviar." });
        if (!Editable(entrega.Estado)) return NoEditable(entrega.Estado);

        var faltantesJust = Limpiar(req.Faltantes);
        var planillas = await PlanillasAsync(entrega.Id, ct);
        if (!planillas.Any(p => p.IdBase is null)) return BadRequest(new { error = "Suba al menos una planilla antes de enviar." });

        var pendientes = new List<string>();
        foreach (var p in planillas)
        {
            var a = JsonSerializer.Deserialize<AnalisisRemDTO>(p.Analisis, Json)!;
            var just = JsonSerializer.Deserialize<Dictionary<string, string>>(p.Justificaciones)!;
            pendientes.AddRange(a.Errores.Distinct().Where(e => !just.ContainsKey(e)).Select(e => $"{a.CodDeis} Serie {a.Serie} ({p.NombreArchivo}): {e}"));
        }
        pendientes.AddRange(Faltantes(await EsperadasAsync(entrega.IdSector, entrega.Mes, ct), planillas)
            .Where(f => !faltantesJust.ContainsKey(ClaveFaltante(f)))
            .Select(f => $"Falta {f.CodDeis} {f.Establecimiento} Serie {f.Serie}."));
        if (pendientes.Count > 0) return BadRequest(new { error = "Hay errores o planillas faltantes sin justificar.", pendientes });

        var json = JsonSerializer.Serialize(faltantesJust);
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".entrega_rem SET estado = 'enviada', enviada_en = now(), justificacion_faltantes = {json}::jsonb
            WHERE id = {entrega.Id} AND estado IN ('preparacion', 'devuelta')
            """, ct);
        if (n == 0) return Conflict(new { error = "La entrega cambió de estado; recargue la página." });
        await EventoAsync(entrega.Id, "enviada", Recortar(req.Comentario), ct);
        return Ok(await DetalleAsync((await EntregaAsync(entrega.IdSector, entrega.Mes, entrega.Año, ct))!, ct));
    }

    // ── Departamento ─────────────────────────────────────────────────────────

    [HttpGet, Authorize]
    public async Task<IActionResult> Resumen(int mes, int año, CancellationToken ct)
    {
        if (Periodo(mes, año) is { } error) return error;
        return Ok(await db.Database.SqlQuery<ResumenRow>($"""
            SELECT s.id AS "IdSector", s.nombre AS "Sector", e.id AS "Id", COALESCE(e.estado, 'sin iniciar') AS "Estado",
                   e.enviada_en AS "EnviadaEn", e.aceptada_en AS "AceptadaEn",
                   (SELECT count(*) FROM "REMTool".establecimiento x
                      JOIN "REMTool".establecimiento_serie es ON es.id_establecimiento = x.id
                      JOIN "REMTool".serie_rem sr ON sr.id = es.id_serie
                     WHERE x.id_sector = s.id AND (sr.meses_envio IS NULL OR {mes} = ANY(sr.meses_envio)))::int AS "Esperadas",
                   (SELECT count(*) FROM "REMTool".planilla_rem p WHERE p.id_entrega = e.id AND p.id_base IS NULL)::int AS "Recibidas"
            FROM "REMTool".sector s
            LEFT JOIN "REMTool".entrega_rem e ON e.id_sector = s.id AND e.mes = {mes} AND e."año" = {año}
            ORDER BY s.nombre
            """).ToListAsync(ct));
    }

    [HttpGet("{id:int}"), Authorize]
    public async Task<IActionResult> Detalle(int id, CancellationToken ct) =>
        await EntregaPorIdAsync(id, ct) is { } e ? Ok(await DetalleAsync(e, ct)) : NotFound(new { error = "Entrega no encontrada." });

    [HttpPost("{id:int}/aceptar"), Authorize]
    public async Task<IActionResult> Aceptar(int id, ComentarioRequest req, CancellationToken ct)
    {
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".entrega_rem SET estado = 'aceptada', aceptada_en = now() WHERE id = {id} AND estado = 'enviada'
            """, ct);
        if (n == 0) return Conflict(new { error = "Sólo se puede aceptar una entrega enviada." });
        await db.Database.ExecuteSqlAsync($"""UPDATE "REMTool".planilla_rem SET requiere_cambio = false WHERE id_entrega = {id}""", ct);
        await EventoAsync(id, "aceptada", Recortar(req.Comentario), ct);
        return Ok(await DetalleAsync((await EntregaPorIdAsync(id, ct))!, ct));
    }

    /// <summary>Devuelve una entrega enviada o reabre una aceptada. Las planillas indicadas quedan marcadas con su observación.</summary>
    [HttpPost("{id:int}/devolver"), Authorize]
    public async Task<IActionResult> Devolver(int id, DevolverRequest req, CancellationToken ct)
    {
        var comentario = Recortar(req.Comentario);
        var obs = (req.Planillas ?? []).Where(p => !string.IsNullOrWhiteSpace(p.Observacion)).ToList();
        if (comentario is null && obs.Count == 0) return BadRequest(new { error = "Indique un comentario o una observación por planilla." });
        var previo = (await EntregaPorIdAsync(id, ct))?.Estado;
        if (previo is not ("enviada" or "aceptada")) return Conflict(new { error = "Sólo se puede devolver una entrega enviada o aceptada." });

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var n = await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".entrega_rem SET estado = 'devuelta' WHERE id = {id} AND estado = {previo}
            """, ct);
        if (n == 0) return Conflict(new { error = "La entrega cambió de estado; recargue la página." });
        await db.Database.ExecuteSqlAsync($"""
            UPDATE "REMTool".planilla_rem SET requiere_cambio = false, observacion = NULL WHERE id_entrega = {id}
            """, ct);
        foreach (var p in obs)
            await db.Database.ExecuteSqlAsync($"""
                UPDATE "REMTool".planilla_rem SET requiere_cambio = true, observacion = {Recortar(p.Observacion)}
                WHERE id = {p.Id} AND id_entrega = {id}
                """, ct);
        await EventoAsync(id, previo == "aceptada" ? "reabierta" : "devuelta", comentario, ct);
        await tx.CommitAsync(ct);
        return Ok(await DetalleAsync((await EntregaPorIdAsync(id, ct))!, ct));
    }

    [HttpGet("planillas/{id:int}/archivo"), Authorize]
    public async Task<IActionResult> Archivo(int id, CancellationToken ct)
    {
        var nombre = await db.Database.SqlQuery<string>($"""
            SELECT nombre_archivo AS "Value" FROM "REMTool".planilla_rem WHERE id = {id} AND archivo IS NOT NULL
            """).FirstOrDefaultAsync(ct);
        if (nombre is null) return NotFound(new { error = "El archivo original ya no está disponible (se elimina 90 días después de aceptada la entrega)." });
        var bytes = await db.Database.SqlQuery<byte[]>($"""SELECT archivo AS "Value" FROM "REMTool".planilla_rem WHERE id = {id}""").SingleAsync(ct);
        return File(bytes, "application/vnd.ms-excel.sheet.macroEnabled.12", nombre);
    }

    /// <summary>ZIP con los originales que quedan de la entrega (bases y complementarias), una carpeta por establecimiento.</summary>
    [HttpGet("{id:int}/archivos"), Authorize]
    public async Task<IActionResult> Archivos(int id, CancellationToken ct)
    {
        var filas = await db.Database.SqlQuery<ArchivoZipRow>($"""
            SELECT p.id AS "Id", concat_ws(' ', e.cod_deis, e.nombre) AS "Carpeta", p.nombre_archivo AS "Nombre"
            FROM "REMTool".planilla_rem p JOIN "REMTool".establecimiento e ON e.id = p.id_establecimiento
            WHERE p.id_entrega = {id} AND p.archivo IS NOT NULL ORDER BY e.nombre, p.serie, p.id
            """).ToListAsync(ct);
        if (filas.Count == 0) return NotFound(new { error = "Esta entrega no tiene archivos originales disponibles (se eliminan 90 días después de aceptada)." });

        // En disco y de a una planilla: una entrega puede sumar cientos de MB. El temporal se borra al cerrar la respuesta.
        var zip = new FileStream(Path.Combine(Path.GetTempPath(), Path.GetRandomFileName()), FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920,
            FileOptions.DeleteOnClose | FileOptions.Asynchronous);
        try
        {
            using (var archivo = new ZipArchive(zip, ZipArchiveMode.Create, leaveOpen: true))
            {
                var usados = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var f in filas)
                {
                    var bytes = await db.Database.SqlQuery<byte[]>($"""
                        SELECT archivo AS "Value" FROM "REMTool".planilla_rem WHERE id = {f.Id} AND archivo IS NOT NULL
                        """).FirstOrDefaultAsync(ct);
                    if (bytes is null) continue; // El sector la borró entremedio.
                    // Un .xlsm ya viene comprimido.
                    await using var entrada = archivo.CreateEntry(RutaZip(f.Carpeta, f.Nombre, usados), CompressionLevel.NoCompression).Open();
                    await entrada.WriteAsync(bytes, ct);
                }
            }
            zip.Position = 0;
            return File(zip, "application/zip", $"entrega-{id}.zip");
        }
        catch { await zip.DisposeAsync(); throw; }
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    /// <summary>Contenido del .xlsm subido, o el motivo por el que no sirve.</summary>
    internal static async Task<(byte[]? Bytes, string? Error)> LeerXlsmAsync(IFormFile? archivo, CancellationToken ct)
    {
        if (archivo is null || archivo.Length == 0) return (null, "No se ha enviado ningún archivo.");
        if (!string.Equals(Path.GetExtension(archivo.FileName), ".xlsm", StringComparison.OrdinalIgnoreCase))
            return (null, "Sólo se permiten archivos con extensión .xlsm.");
        using var ms = new MemoryStream();
        await archivo.CopyToAsync(ms, ct);
        var bytes = ms.ToArray();
        // Un .xlsm es un zip ("PK"); con contraseña o renombrado desde .xls no lo es y EPPlus responde en inglés.
        return bytes is [(byte)'P', (byte)'K', ..] ? (bytes, null)
            : (null, "El archivo no es una planilla .xlsm válida. Si tiene contraseña, quítela en Excel, guárdelo y súbalo otra vez.");
    }

    /// <summary>Ruta única dentro del ZIP. Los nombres los pone quien sube: sin separadores ni caracteres que Windows no acepta.</summary>
    static string RutaZip(string carpeta, string nombre, HashSet<string> usados)
    {
        static string Seguro(string s) => string.Concat(s.Select(c => char.IsControl(c) || "\\/:*?\"<>|".Contains(c) ? '_' : c)).Trim(' ', '.');
        carpeta = Seguro(carpeta);
        nombre = Seguro(nombre);
        var ruta = $"{carpeta}/{nombre}";
        for (var n = 2; !usados.Add(ruta); n++)
            ruta = $"{carpeta}/{Path.GetFileNameWithoutExtension(nombre)} ({n}){Path.GetExtension(nombre)}";
        return ruta;
    }

    Task<long> SectorAsync(CancellationToken ct) => db.Database.SqlQuery<long>($"""
        SELECT id_sector AS "Value" FROM "REMTool".usuario_interno WHERE usuario = {Usuario} AND id_sector IS NOT NULL
        """).SingleAsync(ct);

    const string EntregaSelect = """
        SELECT e.id AS "Id", e.id_sector AS "IdSector", s.nombre AS "Sector", e.mes AS "Mes", e."año" AS "Año", e.estado AS "Estado",
               e.justificacion_faltantes::text AS "JustificacionFaltantes", e.enviada_en AS "EnviadaEn", e.aceptada_en AS "AceptadaEn"
        FROM "REMTool".entrega_rem e JOIN "REMTool".sector s ON s.id = e.id_sector
        """;

    Task<EntregaRow?> EntregaAsync(long sector, int mes, int año, CancellationToken ct) =>
        db.Database.SqlQueryRaw<EntregaRow>(EntregaSelect + """ WHERE e.id_sector = {0} AND e.mes = {1} AND e."año" = {2}""", sector, mes, año).FirstOrDefaultAsync(ct);

    Task<EntregaRow?> EntregaPorIdAsync(int id, CancellationToken ct) =>
        db.Database.SqlQueryRaw<EntregaRow>(EntregaSelect + " WHERE e.id = {0}", id).FirstOrDefaultAsync(ct);

    Task<List<EsperadaRow>> EsperadasAsync(long sector, int mes, CancellationToken ct) => db.Database.SqlQuery<EsperadaRow>($"""
        SELECT e.id AS "IdEstablecimiento", COALESCE(e.cod_deis, '') AS "CodDeis", e.nombre AS "Establecimiento", s.nombre AS "Serie"
        FROM "REMTool".establecimiento e
        JOIN "REMTool".establecimiento_serie es ON es.id_establecimiento = e.id
        JOIN "REMTool".serie_rem s ON s.id = es.id_serie
        WHERE e.id_sector = {sector} AND (s.meses_envio IS NULL OR {mes} = ANY(s.meses_envio))
        ORDER BY e.nombre, s.nombre
        """).ToListAsync(ct);

    Task<List<PlanillaRow>> PlanillasAsync(int entrega, CancellationToken ct) => db.Database.SqlQuery<PlanillaRow>($"""
        SELECT id AS "Id", id_establecimiento AS "IdEstablecimiento", id_base AS "IdBase", serie AS "Serie", version AS "Version",
               nombre_archivo AS "NombreArchivo", sha256 AS "Sha256", analisis::text AS "Analisis", justificaciones::text AS "Justificaciones",
               observacion AS "Observacion", requiere_cambio AS "RequiereCambio", archivo IS NOT NULL AS "TieneArchivo",
               subido_por AS "SubidoPor", subido_en AS "SubidoEn"
        FROM "REMTool".planilla_rem WHERE id_entrega = {entrega} ORDER BY id
        """).ToListAsync(ct);

    async Task<object> DetalleAsync(EntregaRow e, CancellationToken ct)
    {
        var esperadas = await EsperadasAsync(e.IdSector, e.Mes, ct);
        var planillas = await PlanillasAsync(e.Id, ct);
        var eventos = await db.Database.SqlQuery<EventoRow>($"""
            SELECT usuario AS "Usuario", accion AS "Accion", comentario AS "Comentario", fecha AS "Fecha"
            FROM "REMTool".entrega_evento WHERE id_entrega = {e.Id} ORDER BY fecha, id
            """).ToListAsync(ct);
        return new
        {
            id = (int?)e.Id, idSector = e.IdSector, sector = e.Sector, mes = e.Mes, año = e.Año, estado = e.Estado,
            enviadaEn = e.EnviadaEn, aceptadaEn = e.AceptadaEn,
            esperadas, faltantes = Faltantes(esperadas, planillas),
            justificacionFaltantes = JsonSerializer.Deserialize<Dictionary<string, string>>(e.JustificacionFaltantes),
            planillas = planillas.Select(p => new
            {
                p.Id, p.IdEstablecimiento, p.IdBase, p.Serie, p.Version, p.NombreArchivo, p.Sha256,
                analisis = JsonSerializer.Deserialize<JsonElement>(p.Analisis),
                justificaciones = JsonSerializer.Deserialize<Dictionary<string, string>>(p.Justificaciones),
                p.Observacion, p.RequiereCambio, p.TieneArchivo, p.SubidoPor, p.SubidoEn,
            }),
            eventos,
        };
    }

    static List<EsperadaRow> Faltantes(List<EsperadaRow> esperadas, List<PlanillaRow> planillas) => esperadas
        .Where(x => !planillas.Any(p => p.IdBase is null && p.IdEstablecimiento == x.IdEstablecimiento && string.Equals(p.Serie, x.Serie, StringComparison.OrdinalIgnoreCase)))
        .ToList();

    /// <summary>Clave de justificacion_faltantes; el frontend la arma igual.</summary>
    static string ClaveFaltante(EsperadaRow f) => $"{f.CodDeis}|{f.Serie}";

    /// <summary>Entrega de la planilla, si es del sector del usuario y está editable; si no, el resultado de error.</summary>
    async Task<(int Entrega, IActionResult? Error)> PlanillaEditableAsync(int id, CancellationToken ct)
    {
        var sector = await SectorAsync(ct);
        var e = await db.Database.SqlQueryRaw<EntregaRow>(EntregaSelect + """
             WHERE e.id_sector = {0} AND e.id = (SELECT id_entrega FROM "REMTool".planilla_rem WHERE id = {1})
            """, sector, id).FirstOrDefaultAsync(ct);
        if (e is null) return (0, NotFound(new { error = "Planilla no encontrada." }));
        return Editable(e.Estado) ? (e.Id, null) : (e.Id, NoEditable(e.Estado));
    }

    Task EventoAsync(int entrega, string accion, string? comentario, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO "REMTool".entrega_evento (id_entrega, usuario, accion, comentario) VALUES ({entrega}, {Usuario}, {accion}, {comentario})
        """, ct);

    static bool Editable(string estado) => estado is "preparacion" or "devuelta";

    IActionResult NoEditable(string estado) => Conflict(new
    {
        error = estado == "enviada"
            ? "La entrega ya fue enviada y está en revisión; no se puede modificar."
            : "La entrega fue aceptada; solicite al departamento que la reabra."
    });

    IActionResult? Periodo(int mes, int año) =>
        mes is < 1 or > 12 || año is < 2000 or > 2100 ? BadRequest(new { error = "Período inválido." }) : null;

    static Dictionary<string, string> Limpiar(Dictionary<string, string>? d) => (d ?? [])
        .Where(kv => !string.IsNullOrWhiteSpace(kv.Value))
        .ToDictionary(kv => kv.Key, kv => Recortar(kv.Value)!);

    internal static string? Recortar(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim() is var t && t.Length > MaxTexto ? t[..MaxTexto] : s.Trim();
}

/// <summary>Una vez al día borra el .xlsm de las entregas aceptadas hace más de 90 días; el análisis (JSON) queda.</summary>
public sealed class PurgaArchivosEntrega(IServiceScopeFactory scopes, ILogger<PurgaArchivosEntrega> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromDays(1));
        do
        {
            try
            {
                using var scope = scopes.CreateScope();
                var n = await scope.ServiceProvider.GetRequiredService<RemToolDataContext>().Database.ExecuteSqlRawAsync("""
                    UPDATE "REMTool".planilla_rem p SET archivo = NULL FROM "REMTool".entrega_rem e
                    WHERE p.id_entrega = e.id AND p.archivo IS NOT NULL AND e.estado = 'aceptada' AND e.aceptada_en < now() - interval '90 days'
                    """, ct);
                if (n > 0) logger.LogInformation("Purga de entregas: {Count} archivo/s .xlsm eliminados.", n);
            }
            catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "Falló la purga de archivos de entregas."); }
        } while (await timer.WaitForNextTickAsync(ct));
    }
}
