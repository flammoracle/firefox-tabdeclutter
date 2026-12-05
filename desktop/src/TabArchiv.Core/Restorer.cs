using System.Diagnostics;

namespace TabArchiv.Core;

/// <summary>
/// Vergleich zweier Schnappschuesse.
/// </summary>
public static class SnapshotCompare
{
    public static (List<TabRecord> Added, List<TabRecord> Removed) Compare(SnapshotRecord? olderSnapshot, SnapshotRecord newerSnapshot)
    {
        var olderUrls = CollectUrls(olderSnapshot);
        var newerUrls = CollectUrls(newerSnapshot);

        var addedTabs = newerUrls.Where(pair => !olderUrls.ContainsKey(pair.Key)).Select(pair => pair.Value).ToList();
        var removedTabs = olderUrls.Where(pair => !newerUrls.ContainsKey(pair.Key)).Select(pair => pair.Value).ToList();

        return (addedTabs, removedTabs);
    }

    private static Dictionary<string, TabRecord> CollectUrls(SnapshotRecord? snapshot)
    {
        var urlMap = new Dictionary<string, TabRecord>(StringComparer.Ordinal);

        if (snapshot == null)
        {
            return urlMap;
        }

        foreach (var tab in snapshot.Windows.SelectMany(windowEntry => windowEntry.Tabs))
        {
            urlMap.TryAdd(tab.Url, tab);
        }

        return urlMap;
    }
}

/// <summary>
/// Oeffnet Tabs wieder in Firefox. Bevorzugt ueber die Erweiterung (dann
/// "schlafend", Firefox laedt nicht alles auf einmal); laeuft Firefox nicht,
/// wird firefox.exe direkt mit den Adressen gestartet.
/// </summary>
public static class Restorer
{
    private static readonly string[] BlockedPrefixes = { "about:", "chrome:", "file:", "javascript:", "data:", "view-source:", "resource:", "moz-extension:" };

    public enum RestoreWay
    {
        Extension,
        FirefoxCommandLine,
        Failed
    }

    public static bool CanBeOpened(string url)
    {
        return !BlockedPrefixes.Any(prefix => url.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// Stellt die Fenster wieder her.
    /// </summary>
    public static RestoreWay Restore(IReadOnlyList<IReadOnlyList<TabRecord>> windows, string configuredFirefoxPath)
    {
        var openableWindows = windows
            .Select(tabs => (IReadOnlyList<TabRecord>)tabs.Where(tab => CanBeOpened(tab.Url)).ToList())
            .Where(tabs => tabs.Count > 0)
            .ToList();

        if (openableWindows.Count == 0)
        {
            return RestoreWay.Failed;
        }

        if (RestoreClient.TryRestoreViaExtension(openableWindows))
        {
            return RestoreWay.Extension;
        }

        var firefoxPath = FindFirefox(configuredFirefoxPath);

        if (firefoxPath == null)
        {
            return RestoreWay.Failed;
        }

        foreach (var tabs in openableWindows)
        {
            var startInfo = new ProcessStartInfo(firefoxPath) { UseShellExecute = false };
            startInfo.ArgumentList.Add("-new-window");
            startInfo.ArgumentList.Add(tabs[0].Url);

            foreach (var tab in tabs.Skip(1))
            {
                startInfo.ArgumentList.Add("-new-tab");
                startInfo.ArgumentList.Add(tab.Url);
            }

            Process.Start(startInfo);

            // Firefox braucht einen Moment, sonst landen Fenster ineinander.
            Thread.Sleep(800);
        }

        return RestoreWay.FirefoxCommandLine;
    }

    /// <summary>
    /// Sucht firefox.exe an den ueblichen Stellen.
    /// </summary>
    public static string? FindFirefox(string configuredPath)
    {
        if (!string.IsNullOrWhiteSpace(configuredPath) && File.Exists(configuredPath))
        {
            return configuredPath;
        }

        var candidates = new List<string>();

        foreach (var programFolder in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 })
        {
            var folder = Environment.GetFolderPath(programFolder);

            if (!string.IsNullOrEmpty(folder))
            {
                candidates.Add(Path.Combine(folder, "Mozilla Firefox", "firefox.exe"));
            }
        }

        var localPrograms = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        if (!string.IsNullOrEmpty(localPrograms))
        {
            candidates.Add(Path.Combine(localPrograms, "Mozilla Firefox", "firefox.exe"));
        }

        candidates.Add("/usr/bin/firefox");

        return candidates.FirstOrDefault(File.Exists);
    }
}
