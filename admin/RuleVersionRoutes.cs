using Microsoft.EntityFrameworkCore;
using OfficeOpenXml;
using RemTool.Shared;
using RemTools;

// Herramientas para pasar reglas a una versión nueva del REM.
public static class RuleVersionRoutes
{
    public static void MapRuleVersionTools(this RouteGroupBuilder api)
    {
        // Copia todas las reglas de una versión a otra (vacía).
        api.MapPost("/rules/clone", async (CloneRulesCommand command, RemToolDataContext db, CancellationToken ct) =>
        {
            if (command.FromVersionId == command.ToVersionId) throw new ArgumentException("La versión de origen y destino deben ser distintas.");
            if (!await db.VersionRem.AnyAsync(v => v.Id == command.ToVersionId, ct)) throw new KeyNotFoundException("Versión de destino no encontrada.");
            if (await db.Regla.AnyAsync(r => r.id_version == command.ToVersionId, ct)) throw new ArgumentException("La versión de destino ya tiene reglas. Elimínalas antes de clonar.");
            var origen = await db.Regla.AsNoTracking().Where(r => r.id_version == command.FromVersionId).OrderBy(r => r.Id).ToListAsync(ct);
            db.Regla.AddRange(origen.Select(r => new Regla { id_version = command.ToVersionId, IdTipoRegla = r.IdTipoRegla, Expresion = r.Expresion, Mensaje = r.Mensaje }));
            await db.SaveChangesAsync(ct);
            return Results.Ok(new { copied = origen.Count });
        });

        // Evalúa las reglas de una versión sobre su plantilla en blanco y, si se adjunta la plantilla anterior,
        // marca las celdas cuya etiqueta de fila cambió (señal de filas desplazadas).
        api.MapPost("/rules/check", async (HttpRequest request, RemToolDataContext db, CancellationToken ct) =>
        {
            var form = await request.ReadFormAsync(ct);
            if (!int.TryParse(form["versionId"], out var versionId)) throw new ArgumentException("La versión es obligatoria.");
            var plantilla = form.Files.GetFile("template") ?? throw new ArgumentException("Adjunta la plantilla de la versión.");
            var anterior = form.Files.GetFile("previous");

            using var nuevo = await Abrir(plantilla, ct);
            using var viejo = anterior is null ? null : await Abrir(anterior, ct);
            var leer = ReglaExpressionService.Lector(h => nuevo.Workbook.Worksheets[h] is { } ws ? c => ws.Cells[c].Value : null);

            var reglas = await db.Regla.AsNoTracking().Include(r => r.TipoRegla).Where(r => r.id_version == versionId).OrderBy(r => r.Id).ToListAsync(ct);
            var resultado = reglas.Select(r =>
            {
                string estado; string? detalle = null;
                try { estado = ReglaExpressionService.Cumple(r.Expresion, leer) ? "ok" : "dispara"; }
                catch (Exception ex) { estado = "error"; detalle = ex.Message; }

                var cambios = new List<string>();
                foreach (var referencia in ReglaExpressionService.ExtractReferences(r.Expresion))
                {
                    var hoja = referencia[..referencia.IndexOf('[')]; var celda = referencia[(hoja.Length + 1)..^1];
                    if (hoja is "NOMBRE" or "Control") continue;
                    var wsNuevo = nuevo.Workbook.Worksheets[hoja];
                    if (wsNuevo is null) { cambios.Add($"{referencia}: la hoja no existe"); continue; }
                    if (wsNuevo.Cells[celda].Value is string s && s.Length > 0 && string.IsNullOrEmpty(wsNuevo.Cells[celda].Formula))
                        cambios.Add($"{referencia}: apunta a un texto ('{Corta(s)}')");
                    if (viejo?.Workbook.Worksheets[hoja] is { } wsViejo)
                    {
                        var fila = wsNuevo.Cells[celda].Start.Row;
                        string antes = Etiqueta(wsViejo, fila), ahora = Etiqueta(wsNuevo, fila);
                        if (!string.Equals(antes, ahora, StringComparison.OrdinalIgnoreCase))
                            cambios.Add($"{referencia}: fila '{Corta(antes)}' → '{Corta(ahora)}'");
                    }
                }
                return new { r.Id, tipo = r.TipoRegla.Nombre, r.Mensaje, estado, detalle, cambios };
            }).ToList();
            return Results.Ok(resultado);
        });
    }

    private static async Task<ExcelPackage> Abrir(IFormFile file, CancellationToken ct)
    {
        var ms = new MemoryStream();
        await file.CopyToAsync(ms, ct);
        ms.Position = 0;
        return new ExcelPackage(ms);
    }

    // Primer texto no vacío en columnas A-C: identifica la fila aunque cambie de número.
    private static string Etiqueta(ExcelWorksheet ws, int fila) =>
        Enumerable.Range(1, 3).Select(c => ws.Cells[fila, c].Text?.Trim()).FirstOrDefault(t => !string.IsNullOrEmpty(t)) ?? "";

    private static string Corta(string s) => s.Length > 50 ? s[..50] + "…" : s;
}

public sealed record CloneRulesCommand(int FromVersionId, int ToVersionId);
