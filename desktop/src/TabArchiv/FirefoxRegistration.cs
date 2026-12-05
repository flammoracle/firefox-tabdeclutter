using System.Text.Json;
using Microsoft.Win32;
using TabArchiv.Core;

namespace TabArchiv;

/// <summary>
/// Meldet TabArchiv.exe bei Firefox als Native-Messaging-Programm an:
/// Anmeldedatei unter %LOCALAPPDATA%\TabArchiv\tab_archiv.json und
/// Registry-Eintrag HKCU\Software\Mozilla\NativeMessagingHosts\tab_archiv.
/// Braucht keine Administratorrechte.
/// </summary>
internal static class FirefoxRegistration
{
    private const string HostName = "tab_archiv";
    private const string RegistryPath = @"Software\Mozilla\NativeMessagingHosts\" + HostName;

    public static string ManifestPath => Path.Combine(AppSettings.LocalFolder(), HostName + ".json");

    /// <summary>
    /// Schreibt Anmeldedatei und Registry-Eintrag (bei jedem Start, damit
    /// der Pfad stimmt, auch wenn die exe verschoben wurde).
    /// </summary>
    public static void Register()
    {
        var exePath = Environment.ProcessPath ?? Application.ExecutablePath;

        var manifest = new Dictionary<string, object>
        {
            ["name"] = HostName,
            ["description"] = "Tab-Archiv Desktop-App",
            ["path"] = exePath,
            ["type"] = "stdio",
            ["allowed_extensions"] = new[] { Program.ExtensionId }
        };

        Directory.CreateDirectory(Path.GetDirectoryName(ManifestPath)!);
        AtomicFile.WriteAllText(ManifestPath, JsonSerializer.Serialize(manifest, new JsonSerializerOptions { WriteIndented = true }));

        using var key = Registry.CurrentUser.CreateSubKey(RegistryPath);
        key.SetValue("", ManifestPath);
    }

    public static void Unregister()
    {
        Registry.CurrentUser.DeleteSubKeyTree(RegistryPath, throwOnMissingSubKey: false);

        if (File.Exists(ManifestPath))
        {
            File.Delete(ManifestPath);
        }
    }

    /// <summary>
    /// Prueft, ob die Anmeldung auf diese exe zeigt.
    /// </summary>
    public static bool IsRegistered()
    {
        using var key = Registry.CurrentUser.OpenSubKey(RegistryPath);
        var manifestPath = key?.GetValue("") as string;

        if (manifestPath == null || !File.Exists(manifestPath))
        {
            return false;
        }

        var manifestText = File.ReadAllText(manifestPath);
        var exePath = Environment.ProcessPath ?? Application.ExecutablePath;

        return manifestText.Contains(JsonSerializer.Serialize(exePath).Trim('"'), StringComparison.OrdinalIgnoreCase);
    }
}
