namespace RemTool.Application.Admin;

public sealed class LocalPathPolicy(LocalPathsOptions options)
{
    public string PublicationsDirectory => Required(options.PublicationsDirectory, "Paths:PublicationsDirectory");
    public string WorkingDirectory => Required(options.WorkingDirectory, "Paths:WorkingDirectory");

    public string CreateWorkingFile(string extension)
    {
        Directory.CreateDirectory(WorkingDirectory);
        return Path.Combine(WorkingDirectory, $"{Guid.NewGuid():N}{extension}");
    }

    /// <summary>Ruta de trabajo que conserva el nombre original (trae DEIS, serie y mes), en una carpeta propia.</summary>
    public string CreateUploadFile(string fileName)
    {
        var name = Path.GetFileName(fileName);
        if (name.Length == 0 || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) throw new ArgumentException($"Nombre de archivo no válido: '{fileName}'.");
        return Path.Combine(Directory.CreateDirectory(Path.Combine(WorkingDirectory, Guid.NewGuid().ToString("N"))).FullName, name);
    }

    private static string Required(string? path, string setting)
    {
        if (string.IsNullOrWhiteSpace(path))
            throw new InvalidOperationException($"Debe configurar {setting} en la configuración local.");
        return Path.GetFullPath(path);
    }
}
