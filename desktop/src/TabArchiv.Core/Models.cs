using System.Text.Json;
using System.Text.Json.Serialization;

namespace TabArchiv.Core;

// ------ Datenmodell, genau wie die Firefox-Erweiterung es schickt

/// <summary>
/// Ein Schnappschuss: alle Fenster mit ihren Tabs zu einem Zeitpunkt.
/// Zeiten sind Millisekunden seit 1970 (UTC), wie in JavaScript.
/// </summary>
public sealed class SnapshotRecord
{
    /// <summary>Id in der Datenbank der Erweiterung (nur fuer Quittungen).</summary>
    public long Id { get; set; }

    public long Time { get; set; }

    /// <summary>Bis zu diesem Zeitpunkt war der Stand unveraendert.</summary>
    public long LastSeen { get; set; }

    public int WindowCount { get; set; }

    public int TabCount { get; set; }

    public List<WindowRecord> Windows { get; set; } = new();

    public string Fingerprint { get; set; } = "";

    public string Label { get; set; } = "";

    public string Note { get; set; } = "";

    public bool PinnedByUser { get; set; }

    public string Reason { get; set; } = "";

    public int AddedCount { get; set; }

    public int RemovedCount { get; set; }

    /// <summary>Rechnername, wird beim Ablegen von der App gesetzt.</summary>
    public string Machine { get; set; } = "";

    [JsonIgnore]
    public DateTime LocalTime => DateTimeOffset.FromUnixTimeMilliseconds(Time).LocalDateTime;

    [JsonIgnore]
    public DateTime LocalLastSeen => DateTimeOffset.FromUnixTimeMilliseconds(LastSeen == 0 ? Time : LastSeen).LocalDateTime;
}

/// <summary>
/// Ein Browserfenster innerhalb eines Schnappschusses.
/// </summary>
public sealed class WindowRecord
{
    public bool Focused { get; set; }

    public bool Incognito { get; set; }

    public List<TabRecord> Tabs { get; set; } = new();
}

/// <summary>
/// Ein einzelner Tab.
/// </summary>
public sealed class TabRecord
{
    public string Url { get; set; } = "";

    public string Title { get; set; } = "";

    public bool Pinned { get; set; }

    public string FavIconUrl { get; set; } = "";

    public long LastAccessed { get; set; }
}

/// <summary>
/// Gelesener Text einer Seite.
/// </summary>
public sealed class PageRecord
{
    public string Url { get; set; } = "";

    public string Title { get; set; } = "";

    public string Text { get; set; } = "";

    public long CapturedAt { get; set; }
}

/// <summary>
/// Gemeinsame JSON-Einstellungen (camelCase wie in JavaScript).
/// </summary>
public static class JsonDefaults
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        NumberHandling = JsonNumberHandling.AllowReadingFromString,
        WriteIndented = false
    };

    public static readonly JsonSerializerOptions Indented = new(Options)
    {
        WriteIndented = true
    };
}
