using System.Text.Json;

namespace TabArchiv.Core;

/// <summary>
/// Einstellungen der Desktop-App. Liegen je Benutzer und Rechner unter
/// %APPDATA%\TabArchiv\settings.json, damit jeder Rechner seinen eigenen
/// Datenordner haben kann.
/// </summary>
public sealed class AppSettings
{
    /// <summary>
    /// Ordner mit allen Schnappschuessen. Darf in OneDrive oder auf einem
    /// Netzlaufwerk liegen; jeder Rechner schreibt in seinen Unterordner.
    /// </summary>
    public string DataFolder { get; set; } = DefaultDataFolder();

    /// <summary>Name des Unterordners fuer diesen Rechner.</summary>
    public string MachineName { get; set; } = Environment.MachineName;

    /// <summary>Pfad zu firefox.exe; leer = automatisch suchen.</summary>
    public string FirefoxPath { get; set; } = "";

    // ------ Laden und Speichern

    public static string SettingsFolder()
    {
        var appDataFolder = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);

        if (string.IsNullOrEmpty(appDataFolder))
        {
            appDataFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config");
        }

        return Path.Combine(appDataFolder, "TabArchiv");
    }

    /// <summary>
    /// Ordner fuer Dinge, die nur dieser Rechner braucht (Suchindex,
    /// Firefox-Anmeldedatei). Liegt bewusst nicht im geteilten Datenordner.
    /// </summary>
    public static string LocalFolder()
    {
        var localFolder = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        if (string.IsNullOrEmpty(localFolder))
        {
            localFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local", "share");
        }

        return Path.Combine(localFolder, "TabArchiv");
    }

    public static string DefaultDataFolder()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "TabArchiv");
    }

    /// <summary>
    /// Laedt die Einstellungen; fehlt die Datei, gelten die Vorgaben.
    /// </summary>
    public static AppSettings Load(string? settingsFile = null)
    {
        var filePath = settingsFile ?? Path.Combine(SettingsFolder(), "settings.json");

        if (!File.Exists(filePath))
        {
            return new AppSettings();
        }

        try
        {
            var settings = JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(filePath), JsonDefaults.Options);
            return settings ?? new AppSettings();
        }
        catch (JsonException)
        {
            return new AppSettings();
        }
    }

    public void Save(string? settingsFile = null)
    {
        var filePath = settingsFile ?? Path.Combine(SettingsFolder(), "settings.json");
        Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
        AtomicFile.WriteAllText(filePath, JsonSerializer.Serialize(this, JsonDefaults.Indented));
    }
}

/// <summary>
/// Schreibt Dateien ueber eine Zwischendatei, damit ein Absturz oder ein
/// Sync-Programm nie eine halbe Datei sieht.
/// </summary>
public static class AtomicFile
{
    public static void WriteAllText(string filePath, string content)
    {
        var temporaryPath = filePath + ".tmp";
        File.WriteAllText(temporaryPath, content, new System.Text.UTF8Encoding(false));
        File.Move(temporaryPath, filePath, overwrite: true);
    }
}
