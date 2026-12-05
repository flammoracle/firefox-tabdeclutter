using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace TabArchiv.Core;

/// <summary>
/// Firefox-Native-Messaging: jede Nachricht ist ein 32-Bit-Laengenfeld
/// (Byte-Reihenfolge des Rechners, unter Windows little endian) gefolgt
/// von UTF-8-JSON. Firefox -> App bis 4 GB, App -> Firefox hoechstens 1 MB.
/// </summary>
public sealed class NativeMessageChannel
{
    public const int MaxOutgoingBytes = 1024 * 1024;

    // Schutz gegen kaputte Laengenangaben (Seitentexte sind viel kleiner).
    public const int MaxIncomingBytes = 64 * 1024 * 1024;

    private readonly Stream _input;
    private readonly Stream _output;
    private readonly object _writeLock = new();

    public NativeMessageChannel(Stream input, Stream output)
    {
        _input = input;
        _output = output;
    }

    /// <summary>
    /// Liest die naechste Nachricht. Gibt null zurueck, wenn Firefox die
    /// Verbindung geschlossen hat.
    /// </summary>
    public JsonObject? ReadMessage()
    {
        var lengthBuffer = new byte[4];

        if (!ReadExactly(lengthBuffer))
        {
            return null;
        }

        var length = BinaryPrimitives.ReadInt32LittleEndian(lengthBuffer);

        if (length < 0 || length > MaxIncomingBytes)
        {
            throw new InvalidDataException("Ungueltige Nachrichtenlaenge " + length);
        }

        var messageBuffer = new byte[length];

        if (!ReadExactly(messageBuffer))
        {
            return null;
        }

        return JsonNode.Parse(messageBuffer) as JsonObject;
    }

    private bool ReadExactly(byte[] buffer)
    {
        var offset = 0;

        while (offset < buffer.Length)
        {
            var readCount = _input.Read(buffer, offset, buffer.Length - offset);

            if (readCount == 0)
            {
                return false;
            }

            offset += readCount;
        }

        return true;
    }

    /// <summary>
    /// Schickt eine Nachricht an Firefox. Darf aus mehreren Threads
    /// aufgerufen werden (Hauptschleife und Wiederherstellungs-Pipe).
    /// </summary>
    public void WriteMessage(JsonNode message)
    {
        var messageBytes = Encoding.UTF8.GetBytes(message.ToJsonString(JsonDefaults.Options));

        if (messageBytes.Length > MaxOutgoingBytes)
        {
            throw new InvalidOperationException("Nachricht an Firefox ist groesser als 1 MB.");
        }

        var lengthBuffer = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(lengthBuffer, messageBytes.Length);

        lock (_writeLock)
        {
            _output.Write(lengthBuffer, 0, 4);
            _output.Write(messageBytes, 0, messageBytes.Length);
            _output.Flush();
        }
    }
}
