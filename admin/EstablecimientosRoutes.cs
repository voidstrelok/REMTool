using Microsoft.EntityFrameworkCore;
using Npgsql;
using RemTool.Shared;

public static class EstablecimientosRoutes
{
    public static void MapEstablecimientos(this RouteGroupBuilder api)
    {
        api.MapGet("/establecimientos", async (RemToolDataContext db, CancellationToken ct) => Results.Ok(await db.Establecimiento.AsNoTracking()
            .OrderBy(x => x.Sector.Nombre).ThenBy(x => x.Nombre)
            .Select(x => new { x.Id, x.Nombre, x.CodDeis, x.Director, IdSector = x.id_sector, Sector = x.Sector.Nombre }).ToListAsync(ct)));
        api.MapPost("/establecimientos", async (EstablecimientoCommand c, RemToolDataContext db, CancellationToken ct) => Results.Ok(new { id = await Save(null, c, db, ct) }));
        api.MapPut("/establecimientos/{id:long}", async (long id, EstablecimientoCommand c, RemToolDataContext db, CancellationToken ct) => Results.Ok(new { id = await Save(id, c, db, ct) }));

        // Las FK sin cascada (reportes, per cápita, Fonasa, resultados manuales, planillas) impiden borrar uno con datos.
        // Los resultados calculados no cuentan: el cálculo genera filas para todos los establecimientos.
        api.MapDelete("/establecimientos/{id:long}", async (long id, RemToolDataContext db, CancellationToken ct) =>
        {
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            try
            {
                await db.ResultadoIndicador.Where(x => x.id_establecimiento == id && !x.EsManual).ExecuteDeleteAsync(ct);
                if (await db.Establecimiento.Where(x => x.Id == id).ExecuteDeleteAsync(ct) == 0) throw new KeyNotFoundException("Establecimiento no encontrado.");
            }
            catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.ForeignKeyViolation)
            {
                throw new ArgumentException($"No se puede eliminar: tiene datos asociados en «{e.TableName}».");
            }
            await tx.CommitAsync(ct);
            return Results.NoContent();
        });
    }

    private static async Task<long> Save(long? id, EstablecimientoCommand c, RemToolDataContext db, CancellationToken ct)
    {
        var nombre = c.Nombre?.Trim() ?? "";
        var codDeis = c.CodDeis?.Trim() ?? "";
        if (nombre.Length == 0) throw new ArgumentException("El nombre es obligatorio.");
        if (codDeis.Length != 6 || !codDeis.All(char.IsAsciiDigit)) throw new ArgumentException("El código DEIS debe tener 6 dígitos.");
        if (!await db.Sector.AnyAsync(x => x.Id == c.IdSector, ct)) throw new ArgumentException("El sector no existe.");
        // Las planillas se asocian por código DEIS: no puede repetirse.
        if (await db.Establecimiento.AnyAsync(x => x.Id != id && x.CodDeis == codDeis, ct)) throw new ArgumentException($"Ya existe un establecimiento con el código DEIS {codDeis}.");
        // La columna id no tiene secuencia. ponytail: max+1 sin bloqueo; el panel es local y de un solo operador (si chocara, la PK lo rechaza).
        var x = id is null
            ? new Establecimiento { Id = (await db.Establecimiento.MaxAsync(e => (long?)e.Id, ct) ?? 0) + 1 }
            : await db.Establecimiento.FindAsync([id.Value], ct) ?? throw new KeyNotFoundException("Establecimiento no encontrado.");
        x.Nombre = nombre; x.CodDeis = codDeis; x.id_sector = c.IdSector;
        x.Director = string.IsNullOrWhiteSpace(c.Director) ? null : c.Director.Trim();
        if (id is null) db.Add(x);
        await db.SaveChangesAsync(ct);
        return x.Id;
    }
}

public sealed record EstablecimientoCommand(string? Nombre, string? CodDeis, string? Director, long IdSector);
