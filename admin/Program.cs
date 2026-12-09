using System.Diagnostics;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.EntityFrameworkCore;
using OfficeOpenXml;
using RemTool.Application.Admin;
using RemTool.Shared;
using RemTools;
using RemTools.Consolidados;

var localConfig = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "REMTool", "adminsettings.json");
var builder = WebApplication.CreateBuilder(args);
builder.Configuration.AddJsonFile(localConfig, optional: true, reloadOnChange: false);
// Puerto fijo: con :0 cada reinicio cambiaba de puerto y las pestañas abiertas quedaban en NS_ERROR_CONNECTION_REFUSED.
// No usar config "Urls": launchSettings la llena con https+http y rompe app.Urls.Single().
builder.WebHost.UseUrls("http://127.0.0.1:55515");
// Sólo escucha en este equipo: un año de serie A supera los 30 MB que Kestrel admite por defecto.
const long maxUpload = 1_000_000_000;
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = maxUpload);
builder.Services.Configure<Microsoft.AspNetCore.Http.Features.FormOptions>(options => options.MultipartBodyLengthLimit = maxUpload);
builder.Logging.ClearProviders();
builder.Logging.AddSimpleConsole(options => options.SingleLine = true);
builder.Logging.SetMinimumLevel(LogLevel.Information);
var opLog = new OpLog();
builder.Logging.AddProvider(opLog);
builder.Services.AddSingleton(opLog);
builder.Logging.AddFilter("Microsoft.EntityFrameworkCore", LogLevel.Warning);
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);

var connection = builder.Configuration.GetConnectionString("PostgreSQL")
    ?? throw new InvalidOperationException($"Configure ConnectionStrings:PostgreSQL in {localConfig}.");
builder.Services.AddDbContextFactory<RemToolDataContext>(options => options.UseNpgsql(connection));
// Minimal API handlers use a scoped context, while long-running application services
// create and dispose their own contexts through the factory.
builder.Services.AddScoped(sp => sp.GetRequiredService<IDbContextFactory<RemToolDataContext>>().CreateDbContext());
builder.Services.Configure<LocalPathsOptions>(builder.Configuration.GetSection("Paths"));
builder.Services.AddSingleton(sp => new LocalPathPolicy(sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<LocalPathsOptions>>().Value));
builder.Services.AddScoped<InformativoService>();
builder.Services.AddSingleton<RemImportService>();
builder.Services.AddSingleton<ProductionPublisher>();
builder.Services.AddSingleton<IndicatorCalculationService>();
builder.Services.AddSingleton<RemIntegrityService>();
builder.Services.AddSingleton<RemStructureService>();
ExcelPackage.License.SetNonCommercialOrganization("DESAM Monte Patria");

var app = builder.Build();
// Inicio/fin de cada operación (no GET) para el modal de progreso; va antes del handler de errores para ver el 400.
app.Use(async (context, next) =>
{
    var request = context.Request;
    if (HttpMethods.IsGet(request.Method) || !request.Path.StartsWithSegments("/admin-api")) { await next(); return; }
    var mb = request.ContentLength is > 1_000_000 ? $" ({request.ContentLength / 1_048_576.0:0.0} MB)" : "";
    app.Logger.LogInformation("Inicio {Method} {Path}{Mb}", request.Method, request.Path, mb);
    var watch = Stopwatch.StartNew();
    await next();
    app.Logger.LogInformation("Fin {Path}: HTTP {Status} en {Seconds:0.0} s", request.Path, context.Response.StatusCode, watch.Elapsed.TotalSeconds);
});
app.UseExceptionHandler(errors => errors.Run(async context =>
{
    var exception = context.Features.Get<IExceptionHandlerFeature>()?.Error;
    context.Response.StatusCode = exception is KeyNotFoundException ? StatusCodes.Status404NotFound : StatusCodes.Status400BadRequest;
    await context.Response.WriteAsJsonAsync(new { error = exception?.Message ?? "Error inesperado." });
}));
app.UseDefaultFiles();
app.UseStaticFiles();

var api = app.MapGroup("/admin-api");
api.MapCrud();
api.MapFonasa();
api.MapUsuariosInternos();
api.MapEstablecimientos();
api.MapEstablecimientoSeries();
api.MapRuleVersionTools();
api.MapRemStructure();
api.MapGet("/progress", (long? after, OpLog log) => Results.Ok(log.After(after ?? 0)));
api.MapGet("/status", (LocalPathPolicy paths) => Results.Ok(new { localOnly = true, publicationsDirectory = paths.PublicationsDirectory }));

api.MapPost("/rules/validate", (ExpressionRequest request) => Results.Ok(ReglaExpressionService.Validate(request.Expression ?? string.Empty)));
api.MapPost("/rem/import", async (HttpRequest request, RemImportService service, LocalPathPolicy paths, CancellationToken ct) =>
{
    var form = await request.ReadFormAsync(ct);
    if (!int.TryParse(form["year"], out var year)) throw new ArgumentException("El año es obligatorio.");
    var series = form["series"].ToString();
    return await ConArchivosRem(form, paths, async saved => Results.Ok(await service.ImportAsync(saved, series, year, ct)), ct);
});
api.MapPost("/indicators/calculate/{year:int}", async (int year, IndicatorCalculationService service, CancellationToken ct) => Results.Ok(await service.CalculateAsync(year, ct)));
// Configuración siempre; ?structure=true&year=2026&registros=true&percapita=true&fonasa=true agrega lo pesado.
api.MapPost("/publish", async (bool? structure, int? year, bool? registros, bool? percapita, bool? fonasa, ProductionPublisher publisher, IConfiguration config, CancellationToken ct) =>
    Results.Ok(await publisher.PublishAsync(new PublishOptions(structure == true, year, registros == true, percapita == true, fonasa == true),
        config["Production:BaseUrl"] ?? string.Empty, config["Production:IngestApiKey"] ?? string.Empty, ct)));
api.MapPost("/rem/integrity", async (HttpRequest request, RemIntegrityService service, LocalPathPolicy paths, CancellationToken ct) =>
    await ConArchivosRem(await request.ReadFormAsync(ct), paths, async saved => Results.Ok(await service.CheckAsync(saved, ct)), ct));
// Diferencias celda a celda entre dos .xlsm: "files" = [A (antes), B (después)].
api.MapPost("/rem/compare", async (HttpRequest request, LocalPathPolicy paths, CancellationToken ct) =>
    await ConArchivosRem(await request.ReadFormAsync(ct), paths, saved =>
    {
        if (saved.Count != 2) throw new ArgumentException("Adjunta exactamente dos archivos REM.");
        return Task.FromResult(Results.Ok(CompararRem(saved[0], saved[1])));
    }, ct));

api.MapGet("/informativos", async (InformativoService service, CancellationToken ct) => Results.Ok(await service.ListAsync(ct)));
api.MapPost("/informativos", async (InformativoCommand request, InformativoService service, CancellationToken ct) =>
    Results.Ok(await service.SaveAsync(null, request, ct)));
api.MapPut("/informativos/{id:int}", async (int id, InformativoCommand request, InformativoService service, CancellationToken ct) =>
    Results.Ok(await service.SaveAsync(id, request, ct)));
api.MapDelete("/informativos/{id:int}", async (int id, InformativoService service, CancellationToken ct) => { await service.DeleteAsync(id, ct); return Results.NoContent(); });

api.MapGet("/consolidados/versions", async (IDbContextFactory<RemToolDataContext> factory, CancellationToken ct) =>
{
    var reader = new ConsolidadoDataReader(() => factory.CreateDbContext());
    return Results.Ok(await reader.GetVersionsAsync(ct));
});
api.MapPost("/consolidados/generate", async (HttpRequest request, IDbContextFactory<RemToolDataContext> factory,
    LocalPathPolicy paths, CancellationToken ct) =>
{
    var form = await request.ReadFormAsync(ct);
    var template = form.Files.GetFile("template") ?? throw new ArgumentException("Debe adjuntar la plantilla Excel.");
    if (!Path.GetExtension(template.FileName).Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
        throw new ArgumentException("La plantilla debe ser un archivo .xlsx.");
    if (!int.TryParse(form["year"], out var year) || !int.TryParse(form["versionId"], out var versionId))
        throw new ArgumentException("Año o versión inválidos.");
    var working = paths.CreateWorkingFile(".xlsx");
    try
    {
        await using (var output = File.Create(working)) await template.CopyToAsync(output, ct);
        var reader = new ConsolidadoDataReader(() => factory.CreateDbContext());
        var generator = new ConsolidadoGenerationService(reader);
        var messages = new List<string>();
        var result = await generator.GenerateAsync(new GenerationRequest(year, versionId, working, paths.PublicationsDirectory),
            new Progress<string>(messages.Add), ct);
        return Results.Ok(new { result.FilePath, result.RowCount, result.Bytes, elapsedSeconds = result.Elapsed.TotalSeconds, result.Warnings, messages });
    }
    finally { if (File.Exists(working)) File.Delete(working); }
});

app.Lifetime.ApplicationStarted.Register(() =>
{
    var url = app.Urls.Single();
    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
});
app.Run();

static async Task<IResult> ConArchivosRem(IFormCollection form, LocalPathPolicy paths, Func<List<string>, Task<IResult>> accion, CancellationToken ct)
{
    var files = form.Files.GetFiles("files");
    if (files.Count == 0) throw new ArgumentException("Debe adjuntar uno o más archivos REM.");
    var saved = new List<string>();
    try
    {
        foreach (var file in files)
        {
            if (!Path.GetExtension(file.FileName).Equals(".xlsm", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Sólo se admiten archivos .xlsm.");
            var path = paths.CreateUploadFile(file.FileName);
            saved.Add(path);
            await using var stream = File.Create(path);
            await file.CopyToAsync(stream, ct);
        }
        return await accion(saved);
    }
    finally { foreach (var path in saved) Directory.Delete(Path.GetDirectoryName(path)!, true); }
}

// Fórmula si la hay (cambia la plantilla), si no el valor (cambia el dato). Los valores calculados de fórmulas iguales no se comparan: son consecuencia.
static object CompararRem(string pathA, string pathB)
{
    const int max = 5000; // ponytail: tope para no colgar el navegador; filtrar por hoja si hace falta ver más
    using var a = new ExcelPackage(new FileInfo(pathA));
    using var b = new ExcelPackage(new FileInfo(pathB));
    static Dictionary<string, string> Celdas(ExcelWorksheet ws)
    {
        var d = new Dictionary<string, string>();
        foreach (var c in ws.Cells)
        {
            var t = string.IsNullOrEmpty(c.Formula) ? Convert.ToString(c.Value, System.Globalization.CultureInfo.InvariantCulture) ?? "" : "=" + c.Formula;
            if (t.Trim().Length > 0) d[c.Address] = t;
        }
        return d;
    }
    var nombresB = b.Workbook.Worksheets.Select(w => w.Name).ToList();
    var hojas = a.Workbook.Worksheets.Select(w => w.Name).Union(nombresB, StringComparer.OrdinalIgnoreCase).ToList();
    var cambios = new List<object>(); var total = 0;
    var resumen = hojas.Select(hoja =>
    {
        var wa = a.Workbook.Worksheets[hoja]; var wb = b.Workbook.Worksheets[hoja];
        if (wa is null || wb is null) return new { hoja, estado = wa is null ? "solo en B" : "solo en A", cambios = 0 };
        var ca = Celdas(wa); var cb = Celdas(wb); var n = 0;
        foreach (var celda in ca.Keys.Union(cb.Keys).OrderBy(k => new ExcelAddress(k).Start.Row).ThenBy(k => new ExcelAddress(k).Start.Column))
        {
            ca.TryGetValue(celda, out var va); cb.TryGetValue(celda, out var vb);
            if (va == vb) continue;
            n++; total++;
            if (cambios.Count < max) cambios.Add(new { hoja, celda, antes = va, despues = vb });
        }
        return new { hoja, estado = n == 0 ? "igual" : "con cambios", cambios = n };
    }).ToList();
    return new { total, truncado = total > max, hojas = resumen, cambios };
}

public sealed record ExpressionRequest(string? Expression);
