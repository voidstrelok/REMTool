using Microsoft.EntityFrameworkCore;
using RemTool.Shared;

namespace RemTool.Services;

/// <summary>
/// Plantilla base .xlsm para exportar REM: la subida en el admin (plantilla_rem) y, si no hay, el archivo de Paths__BaseSA/SP.
/// </summary>
public static class PlantillaRem
{
    /// <summary>idVersion null = la plantilla de la versión más reciente de la serie que tenga una.</summary>
    public static async Task<byte[]?> ObtenerAsync(RemToolDataContext db, string serie, int? idVersion, CancellationToken ct)
    {
        var archivo = idVersion is int id
            ? await db.Database.SqlQuery<byte[]>($@"SELECT archivo AS ""Value"" FROM ""REMTool"".plantilla_rem WHERE id = {id}").FirstOrDefaultAsync(ct)
            : await db.Database.SqlQuery<byte[]>($@"
                SELECT p.archivo AS ""Value"" FROM ""REMTool"".plantilla_rem p
                JOIN ""REMTool"".version_rem v ON v.id = p.id
                JOIN ""REMTool"".serie_rem s ON s.id = v.id_serie
                WHERE s.nombre = {serie} ORDER BY v.fecha DESC, v.id DESC LIMIT 1").FirstOrDefaultAsync(ct);
        if (archivo is not null) return archivo;

        var ruta = Environment.GetEnvironmentVariable(serie == "P" ? "Paths__BaseSP" : "Paths__BaseSA");
        return !string.IsNullOrWhiteSpace(ruta) && File.Exists(ruta) ? await File.ReadAllBytesAsync(ruta, ct) : null;
    }
}
