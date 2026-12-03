using Microsoft.EntityFrameworkCore;
using RemTool.Shared;

// Qué series REM envía cada establecimiento: define lo esperado (y lo faltante) en la carga por sector (/EnviarREM).
// Tabla "REMTool".establecimiento_serie, creada por la migración AddEntregasRem de la API; sin entidad EF.
public static class EstablecimientoSeriesRoutes
{
    public static void MapEstablecimientoSeries(this RouteGroupBuilder api)
    {
        api.MapGet("/sectores", async (RemToolDataContext db, CancellationToken ct) => Results.Ok(await db.Sector.AsNoTracking()
            .OrderBy(s => s.Nombre).Select(s => new { s.Id, s.Nombre }).ToListAsync(ct)));

        api.MapGet("/establecimiento-series", async (RemToolDataContext db, CancellationToken ct) => Results.Ok(new
        {
            series = await db.Database.SqlQuery<SerieEnvio>($"""
                SELECT id AS "Id", nombre AS "Nombre", array_to_string(meses_envio, ',') AS "Meses" FROM "REMTool".serie_rem ORDER BY nombre
                """).ToListAsync(ct),
            establecimientos = await db.Database.SqlQuery<EstablecimientoSector>($"""
                SELECT e.id AS "Id", e.nombre AS "Nombre", s.nombre AS "Sector"
                FROM "REMTool".establecimiento e JOIN "REMTool".sector s ON s.id = e.id_sector ORDER BY s.nombre, e.nombre
                """).ToListAsync(ct),
            pares = await db.Database.SqlQuery<EstablecimientoSerie>($"""
                SELECT id_establecimiento AS "IdEstablecimiento", id_serie AS "IdSerie" FROM "REMTool".establecimiento_serie
                """).ToListAsync(ct),
        }));

        // Reemplaza la matriz completa. El id es determinista (ver migración): local y prod coinciden al publicar.
        api.MapPut("/establecimiento-series", async (List<EstablecimientoSerie> pares, RemToolDataContext db, CancellationToken ct) =>
        {
            if (pares.Count == 0) throw new ArgumentException("La matriz no puede quedar vacía.");
            var ids = pares.Select(p => p.IdEstablecimiento * 100 + p.IdSerie).Distinct().ToArray();
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            await db.Database.ExecuteSqlAsync($"""DELETE FROM "REMTool".establecimiento_serie WHERE id <> ALL({ids})""", ct);
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "REMTool".establecimiento_serie (id, id_establecimiento, id_serie)
                SELECT e.id * 100 + s.id, e.id, s.id FROM "REMTool".establecimiento e CROSS JOIN "REMTool".serie_rem s
                WHERE e.id * 100 + s.id = ANY({ids}) ON CONFLICT (id) DO NOTHING
                """, ct);
            await tx.CommitAsync(ct);
            return Results.Ok(new { total = ids.Length });
        });
    }
}

public sealed record SerieEnvio(long Id, string Nombre, string? Meses);
public sealed record EstablecimientoSector(long Id, string Nombre, string Sector);
public sealed record EstablecimientoSerie(long IdEstablecimiento, long IdSerie);
