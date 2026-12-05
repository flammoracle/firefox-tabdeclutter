using TabArchiv.Core;

namespace TabArchiv;

/// <summary>
/// Einstieg. TabArchiv.exe hat zwei Rollen:
///   1. Firefox startet sie als Native-Messaging-Programm (Argumente:
///      Pfad zur Anmeldedatei und Id der Erweiterung) - dann ohne Fenster.
///   2. Der Benutzer startet sie - dann erscheint das Suchfenster.
/// </summary>
internal static class Program
{
    public const string ExtensionId = "tab-archiv@flammoracle";

    [STAThread]
    private static int Main(string[] args)
    {
        if (IsStartedByFirefox(args))
        {
            return RunNativeHost();
        }

        if (args.Contains("--anmelden"))
        {
            FirefoxRegistration.Register();
            return 0;
        }

        if (args.Contains("--abmelden"))
        {
            FirefoxRegistration.Unregister();
            return 0;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm());
        return 0;
    }

    private static bool IsStartedByFirefox(string[] args)
    {
        return args.Any(argument => argument.Equals(ExtensionId, StringComparison.OrdinalIgnoreCase)
            || argument.EndsWith(".json", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// Native-Messaging-Betrieb ueber stdin/stdout, bis Firefox trennt.
    /// </summary>
    private static int RunNativeHost()
    {
        var settings = AppSettings.Load();
        var store = new ArchiveStore(settings.DataFolder, settings.MachineName);
        var logFile = Path.Combine(AppSettings.LocalFolder(), "host.log");

        using var input = Console.OpenStandardInput();
        using var output = Console.OpenStandardOutput();

        var host = new NativeHost(new NativeMessageChannel(input, output), store, logFile);
        host.Run();

        return 0;
    }
}
