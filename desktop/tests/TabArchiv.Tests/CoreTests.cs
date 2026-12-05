using System.Buffers.Binary;
using System.Text;
using System.Text.Json.Nodes;
using TabArchiv.Core;
using Xunit;

namespace TabArchiv.Tests;

/// <summary>
/// Tests fuer Ablage, Native Messaging und Suche.
/// </summary>
public sealed class CoreTests : IDisposable
{
    private readonly string _testFolder;

    public CoreTests()
    {
        _testFolder = Path.Combine(Path.GetTempPath(), "tabarchiv-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_testFolder);
    }

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        Directory.Delete(_testFolder, recursive: true);
    }

    // ------ Testdaten

    private static SnapshotRecord MakeSnapshot(long time, params string[] urls)
    {
        var tabs = urls.Select(url => new TabRecord { Url = url, Title = "Titel " + url }).ToList();

        return new SnapshotRecord
        {
            Id = time,
            Time = time,
            LastSeen = time,
            WindowCount = 1,
            TabCount = tabs.Count,
            Fingerprint = "fp" + time,
            Windows = new List<WindowRecord> { new() { Tabs = tabs } }
        };
    }

    private static byte[] Frame(string json)
    {
        var body = Encoding.UTF8.GetBytes(json);
        var frame = new byte[body.Length + 4];
        BinaryPrimitives.WriteInt32LittleEndian(frame, body.Length);
        body.CopyTo(frame, 4);
        return frame;
    }

    private static List<JsonObject> ReadFrames(byte[] output)
    {
        var messages = new List<JsonObject>();
        var channel = new NativeMessageChannel(new MemoryStream(output), Stream.Null);

        while (channel.ReadMessage() is { } message)
        {
            messages.Add(message);
        }

        return messages;
    }

    // ------ Tests

    [Fact]
    public void NativeHost_StoresSnapshotAndPage_AndAcknowledges()
    {
        var input = new MemoryStream();
        input.Write(Frame("{\"type\":\"hello\",\"extensionVersion\":\"0.1.0\"}"));
        input.Write(Frame("{\"type\":\"snapshot\",\"snapshot\":{\"id\":7,\"time\":1764950000000,\"lastSeen\":1764950000000,\"windowCount\":1,\"tabCount\":2,\"fingerprint\":\"abc\",\"label\":\"\",\"note\":\"\",\"reason\":\"manuell\",\"imported\":true,\"windows\":[{\"focused\":true,\"incognito\":false,\"tabs\":[{\"url\":\"https://www.chefkoch.de/sauerteig\",\"title\":\"Sauerteig Brötchen\",\"pinned\":false,\"favIconUrl\":\"\",\"lastAccessed\":1764949999123}]}]}}"));
        input.Write(Frame("{\"type\":\"page\",\"page\":{\"url\":\"https://www.chefkoch.de/sauerteig\",\"title\":\"Sauerteig\",\"text\":\"Rezept mit Roggenmehl\",\"capturedAt\":1764950000001}}"));
        input.Write(Frame("{\"type\":\"snapshot\"}"));
        input.Position = 0;

        var output = new MemoryStream();
        var store = new ArchiveStore(Path.Combine(_testFolder, "daten"), "PC-1");
        var host = new NativeHost(new NativeMessageChannel(input, output), store, Path.Combine(_testFolder, "log.txt"));

        host.Run(startRestorePipe: false);

        var answers = ReadFrames(output.ToArray());

        Assert.Equal(4, answers.Count);
        Assert.Equal("hello", answers[0]["type"]!.GetValue<string>());
        Assert.Equal("PC-1", answers[0]["machine"]!.GetValue<string>());
        Assert.Equal("stored", answers[1]["type"]!.GetValue<string>());
        Assert.Equal(7, answers[1]["snapshotId"]!.GetValue<long>());
        Assert.Equal("page", answers[2]["kind"]!.GetValue<string>());
        Assert.Equal("error", answers[3]["type"]!.GetValue<string>());

        var snapshotFile = Assert.Single(store.EnumerateSnapshotFiles());
        Assert.Contains("2025-12-05_15-53-20Z_abc.json", snapshotFile);
        Assert.Single(store.EnumeratePageFiles());
    }

    [Fact]
    public void SearchIndex_FindsByTitleUrlAndPageText_AcrossMachines()
    {
        var dataFolder = Path.Combine(_testFolder, "daten");
        var mainPc = new ArchiveStore(dataFolder, "PC");
        var surface = new ArchiveStore(dataFolder, "SURFACE");

        mainPc.SaveSnapshot(MakeSnapshot(1000, "https://www.chefkoch.de/rezepte/sauerteig", "https://www.youtube.com/watch?v=1"));
        mainPc.SaveSnapshot(MakeSnapshot(2000, "https://www.chefkoch.de/rezepte/sauerteig", "https://de.wikipedia.org/wiki/Brötchen"));
        surface.SaveSnapshot(MakeSnapshot(3000, "https://github.com/flammoracle", "https://www.youtube.com/watch?v=1"));
        mainPc.SavePage(new PageRecord { Url = "https://www.youtube.com/watch?v=1", Title = "Video", Text = "Ein Video über Brötchen backen mit Sauerteig", CapturedAt = 1500 });

        using var index = new SearchIndex(Path.Combine(_testFolder, "index.db"));
        Assert.Equal(4, index.Refresh(mainPc));
        Assert.Equal(0, index.Refresh(mainPc));

        Assert.Equal(new[] { "PC", "SURFACE" }, index.ListMachines());
        Assert.Equal(3, index.ListSnapshots().Count);
        Assert.Single(index.ListSnapshots("SURFACE"));

        var sourdough = index.Search("sauerteig");
        Assert.Equal(2, sourdough.Count);
        Assert.Equal("https://www.chefkoch.de/rezepte/sauerteig", sourdough[0].Url);
        Assert.Equal(2, sourdough[0].SnapshotCount);

        var rolls = index.Search("broetchen");
        Assert.Equal(2, rolls.Count);
        var videoHit = rolls.Single(hit => hit.Url.Contains("youtube"));
        Assert.Contains("Brötchen", videoHit.Snippet);
        Assert.Equal("PC,SURFACE", string.Join(",", videoHit.Machines.Split(',').OrderBy(name => name)));

        Assert.Single(index.Search("site:github.com"));
        Assert.Single(index.Search("sauerteig -chefkoch"));
        Assert.Single(index.Search("\"brötchen backen\""));
        Assert.Single(index.Search("sauerteig", "SURFACE"));
        Assert.Empty(index.Search("gibtsnicht"));

        // Kurzes Wort (unter 3 Zeichen) geht ueber den Textvergleich.
        Assert.NotEmpty(index.Search("v=1"));
    }

    [Fact]
    public void SearchIndex_UpdatesWhenSnapshotFileIsRewrittenOrDeleted()
    {
        var store = new ArchiveStore(Path.Combine(_testFolder, "daten"), "PC");
        var snapshot = MakeSnapshot(1000, "https://a.example/eins", "https://b.example/zwei");
        var snapshotPath = store.SaveSnapshot(snapshot);

        using var index = new SearchIndex(Path.Combine(_testFolder, "index.db"));
        index.Refresh(store);

        snapshot.Label = "Urlaubsplanung";
        snapshot.LastSeen = 5000;
        snapshot.Windows[0].Tabs.RemoveAt(1);
        store.SaveSnapshot(snapshot);
        File.SetLastWriteTimeUtc(snapshotPath, DateTime.UtcNow.AddSeconds(5));

        Assert.Equal(1, index.Refresh(store));

        var summary = Assert.Single(index.ListSnapshots());
        Assert.Equal("Urlaubsplanung", summary.Label);
        Assert.Equal(5000, summary.LastSeen);
        Assert.Empty(index.Search("zwei"));
        Assert.Single(index.Search("eins"));

        File.Delete(snapshotPath);
        index.Refresh(store);

        Assert.Empty(index.ListSnapshots());
        Assert.Empty(index.Search("eins"));
    }

    [Fact]
    public void SearchIndex_FindsTabsByTag_AndSkipsTagSnapshotsWhenComparing()
    {
        var store = new ArchiveStore(Path.Combine(_testFolder, "daten"), "PC");
        store.SaveSnapshot(MakeSnapshot(1000, "https://a.example/eins"));

        var tagSnapshot = MakeSnapshot(2000, "https://www.youtube.com/watch?v=x");
        tagSnapshot.Reason = "tag";
        tagSnapshot.Label = "Elektronik";
        store.SaveSnapshot(tagSnapshot);

        store.SaveSnapshot(MakeSnapshot(3000, "https://a.example/zwei"));

        using var index = new SearchIndex(Path.Combine(_testFolder, "index.db"));
        index.Refresh(store);

        Assert.Equal("https://www.youtube.com/watch?v=x", Assert.Single(index.Search("elektronik")).Url);
        Assert.Equal(("Elektronik", 1), Assert.Single(index.ListTags()));
        Assert.Single(index.ListSnapshots(tag: "*"));
        Assert.Single(index.ListSnapshots(tag: "Elektronik"));
        Assert.Empty(index.ListSnapshots(tag: "Urlaub"));
        Assert.Equal(3, index.ListSnapshots().Count);

        var newest = index.ListSnapshots()[0];
        Assert.EndsWith("fp1000.json", index.FindPreviousSnapshotPath(newest));
    }

    [Fact]
    public void SnapshotCompare_FindsAddedAndRemoved()
    {
        var older = MakeSnapshot(1, "https://a", "https://b");
        var newer = MakeSnapshot(2, "https://b", "https://c");

        var (added, removed) = SnapshotCompare.Compare(older, newer);

        Assert.Equal("https://c", Assert.Single(added).Url);
        Assert.Equal("https://a", Assert.Single(removed).Url);
    }

    [Fact]
    public void ArchiveStore_KeepsNewerPageText()
    {
        var store = new ArchiveStore(Path.Combine(_testFolder, "daten"), "PC");
        store.SavePage(new PageRecord { Url = "https://x", Text = "neu", CapturedAt = 20 });
        var pagePath = store.SavePage(new PageRecord { Url = "https://x", Text = "alt", CapturedAt = 10 });

        Assert.Equal("neu", ArchiveStore.ReadPage(pagePath)!.Text);
    }

    [Fact]
    public void RestorePipe_ForwardsRequestToFirefox()
    {
        var output = new MemoryStream();
        var store = new ArchiveStore(Path.Combine(_testFolder, "daten"), "PC");
        var host = new NativeHost(new NativeMessageChannel(Stream.Null, output), store, Path.Combine(_testFolder, "log.txt"));

        var answer = host.ForwardRestoreRequest("{\"windows\":[{\"tabs\":[{\"url\":\"https://a\"}]},{\"tabs\":[{\"url\":\"https://b\"}]}]}");

        Assert.Equal("ok", answer);
        var messages = ReadFrames(output.ToArray());
        Assert.Equal(2, messages.Count);
        Assert.Equal("restore", messages[0]["type"]!.GetValue<string>());
        Assert.Equal("https://b", messages[1]["windows"]![0]!["tabs"]![0]!["url"]!.GetValue<string>());
    }

    [Fact]
    public void TextNormalizer_TreatsUmlautsLikeExtension()
    {
        Assert.Equal("broetchen strasse cafe", TextNormalizer.Normalize("Brötchen Straße Café"));
    }
}
