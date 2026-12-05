using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace TabArchiv.Core;

/// <summary>
/// Laeuft, wenn Firefox TabArchiv.exe als Native-Messaging-Programm
/// startet. Nimmt Schnappschuesse und Seitentexte entgegen, legt sie im
/// Datenordner ab und quittiert jede Datei.
///
/// Zusaetzlich lauscht eine benannte Pipe: darueber kann das Fenster von
/// TabArchiv.exe die Erweiterung bitten, Tabs wiederherzustellen.
/// </summary>
public sealed class NativeHost
{
    public static readonly string HostVersion = typeof(NativeHost).Assembly.GetName().Version?.ToString(3) ?? "0";

    private readonly NativeMessageChannel _channel;
    private readonly ArchiveStore _store;
    private readonly string _logFile;
    private readonly CancellationTokenSource _stopSource = new();

    public NativeHost(NativeMessageChannel channel, ArchiveStore store, string logFile)
    {
        _channel = channel;
        _store = store;
        _logFile = logFile;
    }

    /// <summary>
    /// Name der Pipe je Windows-Benutzer.
    /// </summary>
    public static string PipeName()
    {
        return "TabArchiv-Restore-" + ArchiveStore.SanitizeFolderName(Environment.UserName);
    }

    // ------ Hauptschleife

    /// <summary>
    /// Verarbeitet Nachrichten, bis Firefox die Verbindung schliesst.
    /// </summary>
    /// <param name="startRestorePipe">Pipe fuer das Fenster starten (in Tests aus).</param>
    public void Run(bool startRestorePipe = true)
    {
        if (startRestorePipe)
        {
            _ = Task.Run(() => RunRestorePipeAsync(_stopSource.Token));
        }

        try
        {
            while (true)
            {
                var message = _channel.ReadMessage();

                if (message == null)
                {
                    break;
                }

                HandleMessage(message);
            }
        }
        finally
        {
            _stopSource.Cancel();
        }
    }

    /// <summary>
    /// Eine Nachricht der Erweiterung verarbeiten.
    /// </summary>
    public void HandleMessage(JsonObject message)
    {
        var messageType = message["type"]?.GetValue<string>() ?? "";

        try
        {
            switch (messageType)
            {
                case "hello":
                {
                    _channel.WriteMessage(new JsonObject
                    {
                        ["type"] = "hello",
                        ["hostVersion"] = HostVersion,
                        ["dataFolder"] = _store.DataFolder,
                        ["machine"] = _store.MachineName
                    });
                    break;
                }

                case "snapshot":
                {
                    var snapshot = message["snapshot"].Deserialize<SnapshotRecord>(JsonDefaults.Options);

                    if (snapshot == null)
                    {
                        throw new InvalidDataException("Schnappschuss fehlt.");
                    }

                    _store.SaveSnapshot(snapshot);

                    _channel.WriteMessage(new JsonObject
                    {
                        ["type"] = "stored",
                        ["kind"] = "snapshot",
                        ["snapshotId"] = snapshot.Id
                    });
                    break;
                }

                case "page":
                {
                    var page = message["page"].Deserialize<PageRecord>(JsonDefaults.Options);

                    if (page == null || string.IsNullOrEmpty(page.Url))
                    {
                        throw new InvalidDataException("Seitentext fehlt.");
                    }

                    _store.SavePage(page);

                    _channel.WriteMessage(new JsonObject
                    {
                        ["type"] = "stored",
                        ["kind"] = "page",
                        ["url"] = page.Url,
                        ["capturedAt"] = page.CapturedAt
                    });
                    break;
                }

                case "restored":
                {
                    WriteLog("Firefox hat " + message["opened"] + " Tabs wiederhergestellt.");
                    break;
                }

                default:
                {
                    WriteLog("Unbekannte Nachricht: " + messageType);
                    break;
                }
            }
        }
        catch (Exception ex)
        {
            WriteLog("Fehler bei " + messageType + ": " + ex);

            _channel.WriteMessage(new JsonObject
            {
                ["type"] = "error",
                ["message"] = ex.Message
            });
        }
    }

    // ------ Wiederherstellen ueber die Pipe

    /// <summary>
    /// Nimmt Auftraege vom Fenster entgegen: eine Zeile JSON
    /// { "windows": [ { "tabs": [ ... ] } ] }, Antwort "ok".
    /// </summary>
    private async Task RunRestorePipeAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                using var pipeServer = new NamedPipeServerStream(PipeName(), PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                await pipeServer.WaitForConnectionAsync(ct);

                using var reader = new StreamReader(pipeServer, Encoding.UTF8, leaveOpen: true);
                using var writer = new StreamWriter(pipeServer, new UTF8Encoding(false), leaveOpen: true) { AutoFlush = true };

                var requestLine = await reader.ReadLineAsync(ct);
                var answer = ForwardRestoreRequest(requestLine);

                await writer.WriteLineAsync(answer);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch (Exception ex)
            {
                WriteLog("Pipe-Fehler: " + ex.Message);
                await Task.Delay(1000, ct).ContinueWith(_ => { });
            }
        }
    }

    /// <summary>
    /// Leitet einen Wiederherstellungs-Auftrag an Firefox weiter. Jedes
    /// Fenster geht als eigene Nachricht, damit die 1-MB-Grenze haelt.
    /// </summary>
    public string ForwardRestoreRequest(string? requestLine)
    {
        if (string.IsNullOrWhiteSpace(requestLine))
        {
            return "fehler: leerer Auftrag";
        }

        var request = JsonNode.Parse(requestLine) as JsonObject;
        var windows = request?["windows"] as JsonArray;

        if (windows == null || windows.Count == 0)
        {
            return "fehler: keine Fenster";
        }

        var requestId = Guid.NewGuid().ToString("N");

        foreach (var windowNode in windows)
        {
            _channel.WriteMessage(new JsonObject
            {
                ["type"] = "restore",
                ["requestId"] = requestId,
                ["windows"] = new JsonArray(windowNode!.DeepClone())
            });
        }

        return "ok";
    }

    // ------ Protokoll

    private void WriteLog(string text)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_logFile)!);
            File.AppendAllText(_logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + text + Environment.NewLine);
        }
        catch (IOException)
        {
            // Protokoll ist nur Hilfe, darf nie den Betrieb stoeren.
        }
    }
}

/// <summary>
/// Gegenstueck fuer das Fenster: schickt einen Auftrag an das laufende
/// Native-Messaging-Programm.
/// </summary>
public static class RestoreClient
{
    /// <summary>
    /// Versucht, die Tabs ueber die Erweiterung zu oeffnen.
    /// </summary>
    /// <returns>true, wenn Firefox mit Erweiterung erreichbar war</returns>
    public static bool TryRestoreViaExtension(IEnumerable<IReadOnlyList<TabRecord>> windows, int timeoutMilliseconds = 1500)
    {
        try
        {
            using var pipeClient = new NamedPipeClientStream(".", NativeHost.PipeName(), PipeDirection.InOut);
            pipeClient.Connect(timeoutMilliseconds);

            var request = new JsonObject
            {
                ["windows"] = new JsonArray(windows
                    .Select(tabs => (JsonNode)new JsonObject
                    {
                        ["tabs"] = JsonSerializer.SerializeToNode(tabs, JsonDefaults.Options)
                    })
                    .ToArray())
            };

            using var writer = new StreamWriter(pipeClient, new UTF8Encoding(false), leaveOpen: true) { AutoFlush = true };
            using var reader = new StreamReader(pipeClient, Encoding.UTF8, leaveOpen: true);

            writer.WriteLine(request.ToJsonString(JsonDefaults.Options));
            var answer = reader.ReadLine();

            return answer == "ok";
        }
        catch (Exception ex) when (ex is TimeoutException || ex is IOException || ex is UnauthorizedAccessException)
        {
            return false;
        }
    }
}
