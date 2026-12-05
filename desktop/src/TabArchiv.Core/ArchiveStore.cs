using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace TabArchiv.Core;

/// <summary>
/// Ablage im Datenordner. Aufbau:
/// <code>
///   Datenordner\
///     RECHNER-1\
///       schnappschuesse\2026-12\2026-12-05_17-30-00Z_abc123.json
///       seiten\4f\4f3a...json
///     SURFACE\
///       ...
/// </code>
/// Jeder Rechner schreibt nur in seinen eigenen Unterordner, gelesen
/// werden alle. So gibt es mit OneDrive/Netzlaufwerk keine Konflikte.
/// </summary>
public sealed class ArchiveStore
{
    public const string SnapshotFolderName = "schnappschuesse";
    public const string PageFolderName = "seiten";

    private readonly string _dataFolder;
    private readonly string _machineName;

    public ArchiveStore(string dataFolder, string machineName)
    {
        _dataFolder = dataFolder;
        _machineName = SanitizeFolderName(machineName);
    }

    public string DataFolder => _dataFolder;

    public string MachineName => _machineName;

    public string MachineFolder => Path.Combine(_dataFolder, _machineName);

    // ------ Schreiben

    /// <summary>
    /// Legt einen Schnappschuss ab. Derselbe Schnappschuss (gleiche Zeit,
    /// gleicher Fingerabdruck) ueberschreibt seine Datei, z. B. wenn sich
    /// Notiz oder "unveraendert bis" geaendert haben.
    /// </summary>
    /// <returns>Pfad der geschriebenen Datei</returns>
    public string SaveSnapshot(SnapshotRecord snapshot)
    {
        snapshot.Machine = _machineName;

        var utcTime = DateTimeOffset.FromUnixTimeMilliseconds(snapshot.Time).UtcDateTime;
        var monthFolder = Path.Combine(MachineFolder, SnapshotFolderName, utcTime.ToString("yyyy-MM"));
        var fileName = utcTime.ToString("yyyy-MM-dd_HH-mm-ss") + "Z_" + SanitizeFolderName(snapshot.Fingerprint) + ".json";
        var filePath = Path.Combine(monthFolder, fileName);

        Directory.CreateDirectory(monthFolder);
        AtomicFile.WriteAllText(filePath, JsonSerializer.Serialize(snapshot, JsonDefaults.Indented));

        return filePath;
    }

    /// <summary>
    /// Legt einen Seitentext ab (eine Datei je Adresse, die neueste gewinnt).
    /// </summary>
    public string SavePage(PageRecord page)
    {
        var filePath = PagePath(page.Url);
        Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);

        if (File.Exists(filePath))
        {
            var existingPage = ReadPage(filePath);

            if (existingPage != null && existingPage.CapturedAt > page.CapturedAt)
            {
                return filePath;
            }
        }

        AtomicFile.WriteAllText(filePath, JsonSerializer.Serialize(page, JsonDefaults.Options));
        return filePath;
    }

    private string PagePath(string url)
    {
        var hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(url))).ToLowerInvariant();
        return Path.Combine(MachineFolder, PageFolderName, hash.Substring(0, 2), hash + ".json");
    }

    // ------ Lesen (alle Rechner)

    /// <summary>
    /// Alle Rechner-Unterordner im Datenordner.
    /// </summary>
    public IReadOnlyList<string> ListMachines()
    {
        if (!Directory.Exists(_dataFolder))
        {
            return Array.Empty<string>();
        }

        return Directory.GetDirectories(_dataFolder)
            .Where(folder => Directory.Exists(Path.Combine(folder, SnapshotFolderName)) || Directory.Exists(Path.Combine(folder, PageFolderName)))
            .Select(folder => Path.GetFileName(folder))
            .OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public IEnumerable<string> EnumerateSnapshotFiles()
    {
        foreach (var machine in ListMachines())
        {
            var snapshotFolder = Path.Combine(_dataFolder, machine, SnapshotFolderName);

            if (!Directory.Exists(snapshotFolder))
            {
                continue;
            }

            foreach (var filePath in Directory.EnumerateFiles(snapshotFolder, "*.json", SearchOption.AllDirectories))
            {
                yield return filePath;
            }
        }
    }

    public IEnumerable<string> EnumeratePageFiles()
    {
        foreach (var machine in ListMachines())
        {
            var pageFolder = Path.Combine(_dataFolder, machine, PageFolderName);

            if (!Directory.Exists(pageFolder))
            {
                continue;
            }

            foreach (var filePath in Directory.EnumerateFiles(pageFolder, "*.json", SearchOption.AllDirectories))
            {
                yield return filePath;
            }
        }
    }

    /// <summary>
    /// Liest einen Schnappschuss; defekte Dateien ergeben null.
    /// </summary>
    public static SnapshotRecord? ReadSnapshot(string filePath)
    {
        try
        {
            var snapshot = JsonSerializer.Deserialize<SnapshotRecord>(File.ReadAllText(filePath), JsonDefaults.Options);

            if (snapshot != null && string.IsNullOrEmpty(snapshot.Machine))
            {
                snapshot.Machine = MachineFromPath(filePath);
            }

            return snapshot;
        }
        catch (Exception ex) when (ex is JsonException || ex is IOException)
        {
            return null;
        }
    }

    public static PageRecord? ReadPage(string filePath)
    {
        try
        {
            return JsonSerializer.Deserialize<PageRecord>(File.ReadAllText(filePath), JsonDefaults.Options);
        }
        catch (Exception ex) when (ex is JsonException || ex is IOException)
        {
            return null;
        }
    }

    /// <summary>
    /// Ermittelt den Rechnernamen aus ...\RECHNER\schnappschuesse\...
    /// </summary>
    public static string MachineFromPath(string filePath)
    {
        var directory = new DirectoryInfo(Path.GetDirectoryName(filePath)!);

        while (directory != null)
        {
            if (directory.Name == SnapshotFolderName || directory.Name == PageFolderName)
            {
                return directory.Parent?.Name ?? "";
            }

            directory = directory.Parent;
        }

        return "";
    }

    // ------ Helfer

    public static string SanitizeFolderName(string name)
    {
        var builder = new StringBuilder();

        foreach (var character in name)
        {
            if (char.IsLetterOrDigit(character) || character == '-' || character == '_')
            {
                builder.Append(character);
            }
            else
            {
                builder.Append('_');
            }
        }

        return builder.Length == 0 ? "unbekannt" : builder.ToString();
    }
}
