using Microsoft.EntityFrameworkCore;
using OfficeOpenXml;
using RemTool.Application.Admin;
using RemTool.Shared;

// Extracción de la estructura de una versión REM: previsualizar (no escribe) y cargar/reemplazar en la base local.
public static class RemStructureRoutes
{
    public static void MapRemStructure(this RouteGroupBuilder api)
    {
        api.MapPost("/structure/preview", (HttpRequest request, RemStructureService service, LocalPathPolicy paths, CancellationToken ct) =>
            ConArchivos(request, paths, (files, year, month, _) => service.PreviewAsync(files, year, month, ct), ct));
        api.MapPost("/structure/load", (HttpRequest request, RemStructureService service, LocalPathPolicy paths, CancellationToken ct) =>
            ConArchivos(request, paths, (files, year, month, form) =>
            {
                if (!int.TryParse(form["expectedRecords"], out var expected)) throw new ArgumentException("Falta confirmar los registros a reemplazar.");
                return service.LoadAsync(files, year, month, expected, ct);
            }, ct));

        // Plantillas base por versión (las usan CompilarREM / ConstruirREM al exportar). Viajan a prod con la estructura.
        api.MapGet("/plantillas", async (RemToolDataContext db, CancellationToken ct) => Results.Ok(await db.Database.SqlQueryRaw<PlantillaFila>(@"
            SELECT v.id AS ""Id"", s.nombre AS ""Serie"", v.nombre AS ""Version"", to_char(v.fecha, 'YYYY-MM') AS ""Fecha"",
                   p.nombre_archivo AS ""Archivo"", length(p.archivo) AS ""Bytes"", p.actualizado_en AS ""Actualizado""
            FROM ""REMTool"".version_rem v
            JOIN ""REMTool"".serie_rem s ON s.id = v.id_serie
            LEFT JOIN ""REMTool"".plantilla_rem p ON p.id = v.id
            ORDER BY s.nombre, v.fecha DESC, v.id DESC").ToListAsync(ct)));

        api.MapPost("/plantillas/{id:int}", async (int id, HttpRequest request, RemToolDataContext db, CancellationToken ct) =>
        {
            var form = await request.ReadFormAsync(ct);
            var file = form.Files.GetFile("file") ?? throw new ArgumentException("Adjunta la plantilla base.");
            if (!Path.GetExtension(file.FileName).Equals(".xlsm", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("La plantilla base debe ser .xlsm.");
            var version = await db.VersionRem.AsNoTracking().FirstOrDefaultAsync(v => v.Id == id, ct) ?? throw new KeyNotFoundException("La versión no existe.");
            using var buffer = new MemoryStream();
            await file.CopyToAsync(buffer, ct);
            var bytes = buffer.ToArray();
            // Un .xlsm es un zip ("PK"); con contraseña o renombrado no lo es.
            if (bytes.Length < 2 || bytes[0] != 'P' || bytes[1] != 'K') throw new ArgumentException("El archivo no es un .xlsm válido (¿tiene contraseña?).");
            using (var package = new ExcelPackage(new MemoryStream(bytes)))
            {
                var hoja = package.Workbook.Worksheets["NOMBRE"] ?? throw new ArgumentException("La plantilla no contiene la hoja 'NOMBRE'.");
                var a9 = hoja.Cells["A9"].Value?.ToString()?.Trim() ?? string.Empty;
                if (!a9.Equals(version.Nombre.Trim(), StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException($"La plantilla indica la versión «{a9}» en NOMBRE!A9, no «{version.Nombre}».");
            }
            await db.Database.ExecuteSqlInterpolatedAsync($@"
                INSERT INTO ""REMTool"".plantilla_rem (id, nombre_archivo, archivo, actualizado_en) VALUES ({id}, {Path.GetFileName(file.FileName)}, {bytes}, now())
                ON CONFLICT (id) DO UPDATE SET nombre_archivo = EXCLUDED.nombre_archivo, archivo = EXCLUDED.archivo, actualizado_en = now()", ct);
            return Results.Ok(new { version = version.Nombre, bytes = bytes.Length });
        });
    }

    public sealed class PlantillaFila
    {
        public int Id { get; set; }
        public string Serie { get; set; } = "";
        public string Version { get; set; } = "";
        public string Fecha { get; set; } = "";
        public string? Archivo { get; set; }
        public int? Bytes { get; set; }
        public DateTime? Actualizado { get; set; }
    }

    private static async Task<IResult> ConArchivos<T>(HttpRequest request, LocalPathPolicy paths,
        Func<StructureFiles, int, int, IFormCollection, Task<T>> accion, CancellationToken ct)
    {
        var form = await request.ReadFormAsync(ct);
        if (!int.TryParse(form["year"], out var year) || !int.TryParse(form["month"], out var month)) throw new ArgumentException("El año y el mes son obligatorios.");
        var saved = new List<string>();
        async Task<string?> Opcional(string campo, string descripcion, params string[] extensiones) =>
            form.Files.GetFile(campo) is { Length: > 0 } ? await Guardar(campo, descripcion, extensiones) : null;
        async Task<string> Guardar(string campo, string descripcion, params string[] extensiones)
        {
            var file = form.Files.GetFile(campo) ?? throw new ArgumentException($"Adjunta {descripcion}.");
            var extension = Path.GetExtension(file.FileName).ToLowerInvariant();
            if (!extensiones.Contains(extension)) throw new ArgumentException($"Para {descripcion} se admite {string.Join(", ", extensiones)}.");
            var path = paths.CreateWorkingFile(extension);
            saved.Add(path);
            await using var stream = File.Create(path);
            await file.CopyToAsync(stream, ct);
            return path;
        }
        try
        {
            var files = new StructureFiles(
                await Guardar("base", "la plantilla base", ".xlsm"),
                await Guardar("dictionary", "el diccionario", ".xlsm", ".xlsx", ".xls"), // .xls: el importador explica cómo convertirlo
                await Opcional("parameters", "el JSON de parámetros", ".json")); // sin JSON se detectan las secciones
            return Results.Ok(await accion(files, year, month, form));
        }
        finally { foreach (var path in saved) if (File.Exists(path)) File.Delete(path); }
    }
}
