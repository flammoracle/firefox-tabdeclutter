using TabArchiv.Core;

namespace TabArchiv;

/// <summary>
/// Einstellungen: Datenordner, Rechnername, Pfad zu Firefox und die
/// Anmeldung bei Firefox.
/// </summary>
internal sealed class SettingsForm : Form
{
    private readonly TextBox _dataFolderBox = new() { Width = 420 };
    private readonly TextBox _machineNameBox = new() { Width = 200 };
    private readonly TextBox _firefoxPathBox = new() { Width = 420 };
    private readonly Label _registrationLabel = new() { AutoSize = true, MaximumSize = new Size(560, 0) };

    public AppSettings Result { get; private set; }

    public SettingsForm(AppSettings settings)
    {
        Result = settings;

        Text = "Einstellungen";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        StartPosition = FormStartPosition.CenterParent;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Font = SystemFonts.MessageBoxFont ?? Font;
        Padding = new Padding(12);

        _dataFolderBox.Text = settings.DataFolder;
        _machineNameBox.Text = settings.MachineName;
        _firefoxPathBox.Text = settings.FirefoxPath;

        var browseButton = new Button { Text = "Auswählen …", AutoSize = true };
        browseButton.Click += (_, _) => BrowseDataFolder();

        var registerButton = new Button { Text = "Bei Firefox anmelden", AutoSize = true };
        registerButton.Click += (_, _) =>
        {
            FirefoxRegistration.Register();
            ShowRegistrationState();
        };

        var okButton = new Button { Text = "Speichern", DialogResult = DialogResult.OK, AutoSize = true };
        var cancelButton = new Button { Text = "Abbrechen", DialogResult = DialogResult.Cancel, AutoSize = true };
        AcceptButton = okButton;
        CancelButton = cancelButton;

        okButton.Click += (_, _) =>
        {
            Result = new AppSettings
            {
                DataFolder = _dataFolderBox.Text.Trim(),
                MachineName = _machineNameBox.Text.Trim() == "" ? Environment.MachineName : _machineNameBox.Text.Trim(),
                FirefoxPath = _firefoxPathBox.Text.Trim()
            };
        };

        var layout = new TableLayoutPanel { ColumnCount = 3, AutoSize = true, Dock = DockStyle.Fill };

        layout.Controls.Add(new Label { Text = "Datenordner:", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 0);
        layout.Controls.Add(_dataFolderBox, 1, 0);
        layout.Controls.Add(browseButton, 2, 0);

        layout.Controls.Add(Hint("Liegt der Ordner in OneDrive oder auf einem gemeinsamen Laufwerk, sehen beide Rechner alle Tabs. Jeder Rechner schreibt nur in seinen eigenen Unterordner."), 1, 1);

        layout.Controls.Add(new Label { Text = "Name dieses Rechners:", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 2);
        layout.Controls.Add(_machineNameBox, 1, 2);

        layout.Controls.Add(new Label { Text = "firefox.exe:", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 3);
        layout.Controls.Add(_firefoxPathBox, 1, 3);
        layout.Controls.Add(Hint("Leer lassen = automatisch suchen."), 1, 4);

        layout.Controls.Add(new Label { Text = "Firefox:", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 5);
        layout.Controls.Add(_registrationLabel, 1, 5);
        layout.Controls.Add(registerButton, 2, 5);

        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
        buttons.Controls.Add(cancelButton);
        buttons.Controls.Add(okButton);
        layout.Controls.Add(buttons, 1, 6);
        layout.SetColumnSpan(buttons, 2);

        Controls.Add(layout);
        ShowRegistrationState();
    }

    private static Label Hint(string text)
    {
        return new Label { Text = text, AutoSize = true, MaximumSize = new Size(420, 0), ForeColor = SystemColors.GrayText, Margin = new Padding(3, 0, 3, 8) };
    }

    private void ShowRegistrationState()
    {
        _registrationLabel.Text = FirefoxRegistration.IsRegistered()
            ? "Angemeldet. Firefox startet dieses Programm selbst, sobald die Erweiterung etwas schickt."
            : "Nicht angemeldet.";
    }

    private void BrowseDataFolder()
    {
        using var dialog = new FolderBrowserDialog
        {
            Description = "Ordner für die Schnappschüsse wählen",
            UseDescriptionForTitle = true,
            SelectedPath = _dataFolderBox.Text
        };

        if (dialog.ShowDialog(this) == DialogResult.OK)
        {
            _dataFolderBox.Text = dialog.SelectedPath;
        }
    }
}
