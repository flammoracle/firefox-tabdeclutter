using Microsoft.Data.Sqlite;

namespace TabArchiv.Core;

/// <summary>
/// Zeile der Zeitleiste (ohne Tab-Liste).
/// </summary>
public sealed record SnapshotSummary(
    string Path,
    string Machine,
    long Time,
    long LastSeen,
    string Label,
    string Note,
    int TabCount,
    int WindowCount,
    int AddedCount,
    int RemovedCount,
    string Reason,
    bool PinnedByUser)
{
    public DateTime LocalTime => DateTimeOffset.FromUnixTimeMilliseconds(Time).LocalDateTime;

    public DateTime LocalLastSeen => DateTimeOffset.FromUnixTimeMilliseconds(LastSeen == 0 ? Time : LastSeen).LocalDateTime;
}

/// <summary>
/// Suchtreffer: eine Adresse mit erstem/letztem Auftreten.
/// </summary>
public sealed record SearchHit(
    string Url,
    string Title,
    long FirstSeen,
    long LastSeen,
    int SnapshotCount,
    string LastSnapshotPath,
    string Machines,
    string Snippet,
    double Score)
{
    public DateTime LocalFirstSeen => DateTimeOffset.FromUnixTimeMilliseconds(FirstSeen).LocalDateTime;

    public DateTime LocalLastSeen => DateTimeOffset.FromUnixTimeMilliseconds(LastSeen).LocalDateTime;
}

/// <summary>
/// Suchindex in SQLite (lokal je Rechner, nicht im geteilten Ordner).
/// Wird aus den Dateien des Datenordners aufgebaut und nur fuer
/// geaenderte Dateien nachgefuehrt. Volltext mit FTS5-Trigrammen, damit
/// wie in der Erweiterung auch Wortteile gefunden werden.
/// </summary>
public sealed class SearchIndex : IDisposable
{
    private const string KindSnapshot = "snapshot";
    private const string KindPage = "page";

    private readonly SqliteConnection _connection;

    // Die Verbindung ist nicht threadsicher: Einlesen laeuft im Hintergrund,
    // Suchen im Fenster - darum jeder oeffentliche Aufruf unter dieser Sperre.
    private readonly object _sync = new();

    public SearchIndex(string databaseFile)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(databaseFile))!);

        _connection = new SqliteConnection("Data Source=" + databaseFile);
        _connection.Open();

        CreateSchema();
    }

    public void Dispose()
    {
        _connection.Dispose();
    }

    // ------ Oeffentliche Aufrufe (gesperrt)

    public int Refresh(ArchiveStore store)
    {
        lock (_sync)
        {
            return RefreshUnlocked(store);
        }
    }

    public int Rebuild(ArchiveStore store)
    {
        lock (_sync)
        {
            return RebuildUnlocked(store);
        }
    }

    public IReadOnlyList<string> ListMachines()
    {
        lock (_sync)
        {
            return ListMachinesUnlocked();
        }
    }

    public IReadOnlyList<SnapshotSummary> ListSnapshots(string? machine = null, bool onlyMarked = false, string? tag = null)
    {
        lock (_sync)
        {
            return ListSnapshotsUnlocked(machine, onlyMarked, tag);
        }
    }

    /// <summary>
    /// Alle Tags mit der Zahl der darunter gespeicherten Tabs, alphabetisch.
    /// </summary>
    public IReadOnlyList<(string Name, int TabCount)> ListTags(string? machine = null)
    {
        lock (_sync)
        {
            using var command = _connection.CreateCommand();
            command.CommandText = @"
                SELECT label, SUM(tab_count) FROM snapshots
                WHERE reason = 'tag' AND label <> '' AND ($machine IS NULL OR machine = $machine)
                GROUP BY label ORDER BY label COLLATE NOCASE";
            command.Parameters.AddWithValue("$machine", (object?)machine ?? DBNull.Value);

            var tags = new List<(string Name, int TabCount)>();
            using var reader = command.ExecuteReader();

            while (reader.Read())
            {
                tags.Add((reader.GetString(0), reader.GetInt32(1)));
            }

            return tags;
        }
    }

    public string? FindPreviousSnapshotPath(SnapshotSummary summary)
    {
        lock (_sync)
        {
            return FindPreviousSnapshotPathUnlocked(summary);
        }
    }

    public IReadOnlyList<SearchHit> Search(string queryText, string? machine = null, int maxResults = 500)
    {
        lock (_sync)
        {
            return SearchUnlocked(queryText, machine, maxResults);
        }
    }

    public (long Snapshots, long Urls, long Pages) Count()
    {
        lock (_sync)
        {
            return CountUnlocked();
        }
    }

    // ------ Aufbau

    private void CreateSchema()
    {
        Execute(@"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS files (
                path TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                modified INTEGER NOT NULL,
                size INTEGER NOT NULL);

            CREATE TABLE IF NOT EXISTS snapshots (
                path TEXT PRIMARY KEY,
                machine TEXT NOT NULL,
                time INTEGER NOT NULL,
                last_seen INTEGER NOT NULL,
                label TEXT NOT NULL,
                note TEXT NOT NULL,
                tab_count INTEGER NOT NULL,
                window_count INTEGER NOT NULL,
                added INTEGER NOT NULL,
                removed INTEGER NOT NULL,
                reason TEXT NOT NULL,
                pinned INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS snapshots_time ON snapshots(time);

            CREATE TABLE IF NOT EXISTS tabs (
                snapshot_path TEXT NOT NULL,
                url TEXT NOT NULL,
                title TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS tabs_url ON tabs(url);
            CREATE INDEX IF NOT EXISTS tabs_snapshot ON tabs(snapshot_path);

            CREATE TABLE IF NOT EXISTS urls (
                id INTEGER PRIMARY KEY,
                url TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                host TEXT NOT NULL,
                first_seen INTEGER NOT NULL,
                last_seen INTEGER NOT NULL,
                snapshot_count INTEGER NOT NULL,
                last_snapshot_path TEXT NOT NULL,
                machines TEXT NOT NULL);

            CREATE TABLE IF NOT EXISTS pages (
                url TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                text TEXT NOT NULL,
                captured_at INTEGER NOT NULL,
                path TEXT NOT NULL);

            CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
                url, title, body,
                tokenize = 'trigram');
        ");
    }

    // ------ Nachfuehren

    /// <summary>
    /// Gleicht den Index mit dem Datenordner ab.
    /// </summary>
    /// <returns>Anzahl neu eingelesener oder entfernter Dateien</returns>
    private int RefreshUnlocked(ArchiveStore store)
    {
        var knownFiles = new Dictionary<string, (long Modified, long Size)>(StringComparer.Ordinal);

        using (var command = _connection.CreateCommand())
        {
            command.CommandText = "SELECT path, modified, size FROM files";

            using var reader = command.ExecuteReader();

            while (reader.Read())
            {
                knownFiles[reader.GetString(0)] = (reader.GetInt64(1), reader.GetInt64(2));
            }
        }

        var changedSnapshotFiles = new List<string>();
        var changedPageFiles = new List<string>();
        var presentFiles = new HashSet<string>(StringComparer.Ordinal);

        CollectChanges(store.EnumerateSnapshotFiles(), knownFiles, presentFiles, changedSnapshotFiles);
        CollectChanges(store.EnumeratePageFiles(), knownFiles, presentFiles, changedPageFiles);

        var removedFiles = knownFiles.Keys.Where(path => !presentFiles.Contains(path)).ToList();

        if (changedSnapshotFiles.Count == 0 && changedPageFiles.Count == 0 && removedFiles.Count == 0)
        {
            return 0;
        }

        var affectedUrls = new HashSet<string>(StringComparer.Ordinal);

        using var transaction = _connection.BeginTransaction();

        foreach (var removedPath in removedFiles)
        {
            affectedUrls.UnionWith(RemoveSnapshotRows(removedPath));
            affectedUrls.UnionWith(RemovePageRows(removedPath));
            Execute("DELETE FROM files WHERE path = $path", ("$path", removedPath));
        }

        foreach (var snapshotPath in changedSnapshotFiles)
        {
            affectedUrls.UnionWith(RemoveSnapshotRows(snapshotPath));

            var snapshot = ArchiveStore.ReadSnapshot(snapshotPath);

            if (snapshot != null)
            {
                affectedUrls.UnionWith(InsertSnapshotRows(snapshotPath, snapshot));
            }

            RememberFile(snapshotPath, KindSnapshot);
        }

        foreach (var pagePath in changedPageFiles)
        {
            var page = ArchiveStore.ReadPage(pagePath);

            if (page != null && UpsertPage(pagePath, page))
            {
                affectedUrls.Add(page.Url);
            }

            RememberFile(pagePath, KindPage);
        }

        foreach (var url in affectedUrls)
        {
            RebuildUrl(url);
        }

        transaction.Commit();

        return changedSnapshotFiles.Count + changedPageFiles.Count + removedFiles.Count;
    }

    private static void CollectChanges(
        IEnumerable<string> filePaths,
        Dictionary<string, (long Modified, long Size)> knownFiles,
        HashSet<string> presentFiles,
        List<string> changedFiles)
    {
        foreach (var filePath in filePaths)
        {
            presentFiles.Add(filePath);

            var fileInfo = new FileInfo(filePath);

            if (knownFiles.TryGetValue(filePath, out var known) && known.Modified == fileInfo.LastWriteTimeUtc.Ticks && known.Size == fileInfo.Length)
            {
                continue;
            }

            changedFiles.Add(filePath);
        }
    }

    private void RememberFile(string filePath, string kind)
    {
        var fileInfo = new FileInfo(filePath);

        Execute(
            "INSERT OR REPLACE INTO files(path, kind, modified, size) VALUES ($path, $kind, $modified, $size)",
            ("$path", filePath),
            ("$kind", kind),
            ("$modified", fileInfo.LastWriteTimeUtc.Ticks),
            ("$size", fileInfo.Length));
    }

    private List<string> RemoveSnapshotRows(string snapshotPath)
    {
        var urls = QueryStrings("SELECT DISTINCT url FROM tabs WHERE snapshot_path = $path", ("$path", snapshotPath));

        Execute("DELETE FROM tabs WHERE snapshot_path = $path", ("$path", snapshotPath));
        Execute("DELETE FROM snapshots WHERE path = $path", ("$path", snapshotPath));

        return urls;
    }

    private List<string> RemovePageRows(string pagePath)
    {
        var urls = QueryStrings("SELECT url FROM pages WHERE path = $path", ("$path", pagePath));
        Execute("DELETE FROM pages WHERE path = $path", ("$path", pagePath));
        return urls;
    }

    private List<string> InsertSnapshotRows(string snapshotPath, SnapshotRecord snapshot)
    {
        Execute(@"
            INSERT OR REPLACE INTO snapshots(path, machine, time, last_seen, label, note, tab_count, window_count, added, removed, reason, pinned)
            VALUES ($path, $machine, $time, $lastSeen, $label, $note, $tabCount, $windowCount, $added, $removed, $reason, $pinned)",
            ("$path", snapshotPath),
            ("$machine", snapshot.Machine),
            ("$time", snapshot.Time),
            ("$lastSeen", snapshot.LastSeen == 0 ? snapshot.Time : snapshot.LastSeen),
            ("$label", snapshot.Label ?? ""),
            ("$note", snapshot.Note ?? ""),
            ("$tabCount", snapshot.TabCount),
            ("$windowCount", snapshot.WindowCount),
            ("$added", snapshot.AddedCount),
            ("$removed", snapshot.RemovedCount),
            ("$reason", snapshot.Reason ?? ""),
            ("$pinned", snapshot.PinnedByUser ? 1 : 0));

        var urls = new List<string>();
        var seenUrls = new HashSet<string>(StringComparer.Ordinal);

        using var command = _connection.CreateCommand();
        command.CommandText = "INSERT INTO tabs(snapshot_path, url, title) VALUES ($path, $url, $title)";
        var pathParameter = command.Parameters.Add("$path", SqliteType.Text);
        var urlParameter = command.Parameters.Add("$url", SqliteType.Text);
        var titleParameter = command.Parameters.Add("$title", SqliteType.Text);
        pathParameter.Value = snapshotPath;

        foreach (var tab in snapshot.Windows.SelectMany(windowEntry => windowEntry.Tabs))
        {
            if (string.IsNullOrEmpty(tab.Url) || !seenUrls.Add(tab.Url))
            {
                continue;
            }

            urlParameter.Value = tab.Url;
            titleParameter.Value = tab.Title ?? "";
            command.ExecuteNonQuery();

            urls.Add(tab.Url);
        }

        return urls;
    }

    /// <summary>
    /// Seitentext uebernehmen, wenn er neuer ist als der vorhandene (die
    /// gleiche Adresse kann von mehreren Rechnern kommen).
    /// </summary>
    private bool UpsertPage(string pagePath, PageRecord page)
    {
        var existingCapturedAt = QueryLong("SELECT captured_at FROM pages WHERE url = $url", ("$url", page.Url));

        if (existingCapturedAt.HasValue && existingCapturedAt.Value > page.CapturedAt)
        {
            return false;
        }

        Execute(
            "INSERT OR REPLACE INTO pages(url, title, text, captured_at, path) VALUES ($url, $title, $text, $capturedAt, $path)",
            ("$url", page.Url),
            ("$title", page.Title ?? ""),
            ("$text", page.Text ?? ""),
            ("$capturedAt", page.CapturedAt),
            ("$path", pagePath));

        return true;
    }

    /// <summary>
    /// Berechnet den Adress-Eintrag und die Volltextzeile neu.
    /// </summary>
    private void RebuildUrl(string url)
    {
        using var aggregateCommand = _connection.CreateCommand();
        aggregateCommand.CommandText = @"
            SELECT MIN(s.time), MAX(s.last_seen), COUNT(*), GROUP_CONCAT(DISTINCT s.machine),
                   (SELECT t2.title FROM tabs t2 JOIN snapshots s2 ON s2.path = t2.snapshot_path WHERE t2.url = $url ORDER BY s2.time DESC LIMIT 1),
                   (SELECT s3.path FROM tabs t3 JOIN snapshots s3 ON s3.path = t3.snapshot_path WHERE t3.url = $url ORDER BY s3.time DESC LIMIT 1)
            FROM tabs t JOIN snapshots s ON s.path = t.snapshot_path
            WHERE t.url = $url";
        aggregateCommand.Parameters.AddWithValue("$url", url);

        long firstSeen = 0;
        long lastSeen = 0;
        var snapshotCount = 0;
        var machines = "";
        var title = "";
        var lastSnapshotPath = "";

        using (var reader = aggregateCommand.ExecuteReader())
        {
            if (reader.Read() && !reader.IsDBNull(0))
            {
                firstSeen = reader.GetInt64(0);
                lastSeen = reader.GetInt64(1);
                snapshotCount = reader.GetInt32(2);
                machines = reader.IsDBNull(3) ? "" : reader.GetString(3);
                title = reader.IsDBNull(4) ? "" : reader.GetString(4);
                lastSnapshotPath = reader.IsDBNull(5) ? "" : reader.GetString(5);
            }
        }

        string pageTitle = "";
        string pageText = "";
        long pageCapturedAt = 0;
        var hasPage = false;

        using (var pageCommand = _connection.CreateCommand())
        {
            pageCommand.CommandText = "SELECT title, text, captured_at FROM pages WHERE url = $url";
            pageCommand.Parameters.AddWithValue("$url", url);

            using var reader = pageCommand.ExecuteReader();

            if (reader.Read())
            {
                hasPage = true;
                pageTitle = reader.GetString(0);
                pageText = reader.GetString(1);
                pageCapturedAt = reader.GetInt64(2);
            }
        }

        var existingId = QueryLong("SELECT id FROM urls WHERE url = $url", ("$url", url));

        if (existingId.HasValue)
        {
            Execute("DELETE FROM search WHERE rowid = $id", ("$id", existingId.Value));
        }

        if (snapshotCount == 0 && !hasPage)
        {
            Execute("DELETE FROM urls WHERE url = $url", ("$url", url));
            return;
        }

        if (snapshotCount == 0)
        {
            // Nur Seitentext bekannt (z. B. Schnappschuss geloescht).
            firstSeen = pageCapturedAt;
            lastSeen = pageCapturedAt;
        }

        if (string.IsNullOrEmpty(title))
        {
            title = pageTitle;
        }

        Execute(@"
            INSERT INTO urls(url, title, host, first_seen, last_seen, snapshot_count, last_snapshot_path, machines)
            VALUES ($url, $title, $host, $firstSeen, $lastSeen, $count, $lastPath, $machines)
            ON CONFLICT(url) DO UPDATE SET
                title = excluded.title, host = excluded.host, first_seen = excluded.first_seen,
                last_seen = excluded.last_seen, snapshot_count = excluded.snapshot_count,
                last_snapshot_path = excluded.last_snapshot_path, machines = excluded.machines",
            ("$url", url),
            ("$title", title),
            ("$host", TextNormalizer.HostOf(url).ToLowerInvariant()),
            ("$firstSeen", firstSeen),
            ("$lastSeen", lastSeen),
            ("$count", snapshotCount),
            ("$lastPath", lastSnapshotPath),
            ("$machines", machines));

        var urlId = QueryLong("SELECT id FROM urls WHERE url = $url", ("$url", url))!.Value;

        // Tags (unter Tag gespeicherte Tabs) sind wie der Titel durchsuchbar.
        var tagNames = QueryStrings(
            "SELECT DISTINCT s.label FROM tabs t JOIN snapshots s ON s.path = t.snapshot_path WHERE t.url = $url AND s.reason = 'tag' AND s.label <> ''",
            ("$url", url));

        Execute(
            "INSERT INTO search(rowid, url, title, body) VALUES ($id, $url, $title, $body)",
            ("$id", urlId),
            ("$url", TextNormalizer.Normalize(url)),
            ("$title", TextNormalizer.Normalize(title + " " + string.Join(" ", tagNames))),
            ("$body", TextNormalizer.Normalize(pageText)));
    }

    /// <summary>
    /// Alles verwerfen und neu einlesen (z. B. nach Wechsel des Datenordners).
    /// </summary>
    private int RebuildUnlocked(ArchiveStore store)
    {
        Execute("DELETE FROM files; DELETE FROM snapshots; DELETE FROM tabs; DELETE FROM urls; DELETE FROM pages; DELETE FROM search;");
        return RefreshUnlocked(store);
    }

    // ------ Abfragen

    private IReadOnlyList<string> ListMachinesUnlocked()
    {
        return QueryStrings("SELECT DISTINCT machine FROM snapshots ORDER BY machine");
    }

    /// <summary>
    /// Zeitleiste, neueste zuerst.
    /// </summary>
    /// <param name="tag">null = alle, "*" = nur Tag-Eintraege, sonst genau dieser Tag</param>
    private IReadOnlyList<SnapshotSummary> ListSnapshotsUnlocked(string? machine = null, bool onlyMarked = false, string? tag = null)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = @"
            SELECT path, machine, time, last_seen, label, note, tab_count, window_count, added, removed, reason, pinned
            FROM snapshots
            WHERE ($machine IS NULL OR machine = $machine)
              AND ($onlyMarked = 0 OR pinned = 1 OR label <> '' OR note <> '')
              AND ($tag IS NULL OR ($tag = '*' AND reason = 'tag') OR (reason = 'tag' AND label = $tag))
            ORDER BY time DESC";
        command.Parameters.AddWithValue("$tag", (object?)tag ?? DBNull.Value);
        command.Parameters.AddWithValue("$machine", (object?)machine ?? DBNull.Value);
        command.Parameters.AddWithValue("$onlyMarked", onlyMarked ? 1 : 0);

        var summaries = new List<SnapshotSummary>();
        using var reader = command.ExecuteReader();

        while (reader.Read())
        {
            summaries.Add(new SnapshotSummary(
                reader.GetString(0),
                reader.GetString(1),
                reader.GetInt64(2),
                reader.GetInt64(3),
                reader.GetString(4),
                reader.GetString(5),
                reader.GetInt32(6),
                reader.GetInt32(7),
                reader.GetInt32(8),
                reader.GetInt32(9),
                reader.GetString(10),
                reader.GetInt32(11) == 1));
        }

        return summaries;
    }

    /// <summary>
    /// Vorheriger Schnappschuss desselben Rechners (fuer den Vergleich).
    /// </summary>
    private string? FindPreviousSnapshotPathUnlocked(SnapshotSummary summary)
    {
        var previous = QueryStrings(
            "SELECT path FROM snapshots WHERE machine = $machine AND time < $time AND reason <> 'tag' ORDER BY time DESC LIMIT 1",
            ("$machine", summary.Machine),
            ("$time", summary.Time));

        return previous.Count == 0 ? null : previous[0];
    }

    /// <summary>
    /// Stichwortsuche ueber alle Adressen aller Rechner.
    /// </summary>
    private IReadOnlyList<SearchHit> SearchUnlocked(string queryText, string? machine = null, int maxResults = 500)
    {
        var query = SearchQuery.Parse(queryText);

        if (query.IsEmpty)
        {
            return Array.Empty<SearchHit>();
        }

        // Trigramme brauchen mindestens 3 Zeichen; kuerzere Woerter werden
        // unten per Textvergleich geprueft.
        var matchTerms = query.IncludeTerms.Where(term => term.Length >= 3).ToList();

        using var command = _connection.CreateCommand();

        if (matchTerms.Count > 0)
        {
            command.CommandText = @"
                SELECT u.url, u.title, u.host, u.first_seen, u.last_seen, u.snapshot_count, u.last_snapshot_path, u.machines,
                       f.url, f.title, f.body
                FROM search f JOIN urls u ON u.id = f.rowid
                WHERE search MATCH $match";
            command.Parameters.AddWithValue("$match", string.Join(" AND ", matchTerms.Select(term => "\"" + term.Replace("\"", "\"\"") + "\"")));
        }
        else
        {
            command.CommandText = @"
                SELECT u.url, u.title, u.host, u.first_seen, u.last_seen, u.snapshot_count, u.last_snapshot_path, u.machines,
                       f.url, f.title, f.body
                FROM search f JOIN urls u ON u.id = f.rowid";
        }

        var candidates = new List<(SearchHit Hit, string NormalizedBody)>();
        long newestTime = 0;

        using (var reader = command.ExecuteReader())
        {
            while (reader.Read())
            {
                var url = reader.GetString(0);
                var title = reader.GetString(1);
                var host = reader.GetString(2);
                var machines = reader.GetString(7);
                var normalizedUrl = reader.GetString(8);
                var normalizedTitle = reader.GetString(9);
                var normalizedBody = reader.GetString(10);

                if (machine != null && !machines.Split(',').Contains(machine))
                {
                    continue;
                }

                if (query.Sites.Count > 0 && !query.Sites.Any(site => host == site || host.EndsWith("." + site, StringComparison.Ordinal)))
                {
                    continue;
                }

                double score = 0;
                var allFound = true;

                foreach (var term in query.IncludeTerms)
                {
                    var inTitle = normalizedTitle.Contains(term, StringComparison.Ordinal);
                    var inUrl = normalizedUrl.Contains(term, StringComparison.Ordinal);
                    var inBody = normalizedBody.Contains(term, StringComparison.Ordinal);

                    if (!inTitle && !inUrl && !inBody)
                    {
                        allFound = false;
                        break;
                    }

                    score += (inTitle ? 10 : 0) + (inUrl ? 5 : 0) + (inBody ? 2 : 0);
                }

                if (!allFound)
                {
                    continue;
                }

                var excluded = query.ExcludeTerms.Any(term =>
                    normalizedTitle.Contains(term, StringComparison.Ordinal)
                    || normalizedUrl.Contains(term, StringComparison.Ordinal)
                    || normalizedBody.Contains(term, StringComparison.Ordinal));

                if (excluded)
                {
                    continue;
                }

                var snapshotCount = reader.GetInt32(5);
                score += Math.Min(3, Math.Log10(1 + snapshotCount));

                var lastSeen = reader.GetInt64(4);
                newestTime = Math.Max(newestTime, lastSeen);

                candidates.Add((new SearchHit(url, title, reader.GetInt64(3), lastSeen, snapshotCount, reader.GetString(6), machines, "", score), normalizedBody));
            }
        }

        // Juengere Treffer etwas nach oben, dann die besten heraussuchen.
        var bestHits = candidates
            .Select(candidate =>
            {
                var ageInDays = (newestTime - candidate.Hit.LastSeen) / (24.0 * 60 * 60 * 1000);
                return candidate.Hit with { Score = candidate.Hit.Score + Math.Max(0, 5 - ageInDays / 7) };
            })
            .OrderByDescending(hit => hit.Score)
            .Take(maxResults)
            .ToList();

        // Ausschnitte nur fuer die angezeigten Treffer aus dem Originaltext.
        for (var i = 0; i < bestHits.Count; i++)
        {
            var pageText = QueryStrings("SELECT text FROM pages WHERE url = $url", ("$url", bestHits[i].Url));

            if (pageText.Count > 0 && query.IncludeTerms.Count > 0)
            {
                bestHits[i] = bestHits[i] with { Snippet = TextNormalizer.BuildSnippet(pageText[0], query.IncludeTerms) };
            }
        }

        return bestHits;
    }

    /// <summary>
    /// Zahlen fuer die Statuszeile.
    /// </summary>
    private (long Snapshots, long Urls, long Pages) CountUnlocked()
    {
        return (
            QueryLong("SELECT COUNT(*) FROM snapshots") ?? 0,
            QueryLong("SELECT COUNT(*) FROM urls") ?? 0,
            QueryLong("SELECT COUNT(*) FROM pages") ?? 0);
    }

    // ------ SQL-Helfer

    private void Execute(string sql, params (string Name, object Value)[] parameters)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = sql;

        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }

        command.ExecuteNonQuery();
    }

    private List<string> QueryStrings(string sql, params (string Name, object Value)[] parameters)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = sql;

        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }

        var values = new List<string>();
        using var reader = command.ExecuteReader();

        while (reader.Read())
        {
            if (!reader.IsDBNull(0))
            {
                values.Add(reader.GetString(0));
            }
        }

        return values;
    }

    private long? QueryLong(string sql, params (string Name, object Value)[] parameters)
    {
        using var command = _connection.CreateCommand();
        command.CommandText = sql;

        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }

        var result = command.ExecuteScalar();

        if (result == null || result is DBNull)
        {
            return null;
        }

        return Convert.ToInt64(result);
    }
}
