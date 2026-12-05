using System.Diagnostics;
using TabArchiv.Core;

namespace TabArchiv;

/// <summary>
/// Hauptfenster: Suche ueber alle Tabs aller Rechner und Verlauf der
/// Schnappschuesse mit Wiederherstellen. Komplett im Code aufgebaut
/// (kein Designer), damit es auch ohne Visual Studio gepflegt werden kann.
/// </summary>
internal sealed class MainForm : Form
{
    private static readonly Dictionary<string, string> ReasonTexts = new()
    {
        ["manuell"] = "per Hand",
        ["takt"] = "automatisch",
        ["aenderung"] = "nach Änderung",
        ["start"] = "beim Start"
    };

    private AppSettings _settings;
    private ArchiveStore _store;
    private SearchIndex _index;

    // ------ Bedienelemente
    private readonly TextBox _searchBox = new() { PlaceholderText = "Stichworte … z. B. rezept \"sauerteig\" -youtube site:chefkoch.de", Dock = DockStyle.Fill };
    private readonly ComboBox _machineBox = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 160 };
    private readonly ComboBox _tagBox = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 200 };
    private readonly CheckBox _onlyMarkedBox = new() { Text = "nur markierte", AutoSize = true };
    private readonly TabControl _pages = new() { Dock = DockStyle.Fill };
    private readonly TabPage _historyPage = new("Verlauf");
    private readonly TabPage _searchPage = new("Suche");

    private readonly ListView _snapshotList = CreateListView(false);
    private readonly ListView _tabList = CreateListView(true);
    private readonly Label _snapshotHeader = new() { Dock = DockStyle.Top, Height = 44, Font = new Font(SystemFonts.MessageBoxFont!.FontFamily, 11f, FontStyle.Bold), Padding = new Padding(4, 4, 0, 0) };
    private readonly Button _showChangesButton = new() { Text = "Änderungen zum vorherigen Stand", AutoSize = true };

    private readonly ListView _resultList = CreateListView(true);
    private readonly TextBox _snippetBox = new() { Multiline = true, ReadOnly = true, Dock = DockStyle.Fill, ScrollBars = ScrollBars.Vertical };
    private readonly ToolStripStatusLabel _statusLabel = new() { Spring = true, TextAlign = ContentAlignment.MiddleLeft };

    private readonly System.Windows.Forms.Timer _refreshTimer = new() { Interval = 60_000 };
    private readonly System.Windows.Forms.Timer _searchDelay = new() { Interval = 250 };

    private SnapshotRecord? _currentSnapshot;
    private SnapshotSummary? _currentSummary;
    private bool _showingChanges;

    public MainForm()
    {
        _settings = AppSettings.Load();
        _store = new ArchiveStore(_settings.DataFolder, _settings.MachineName);
        _index = new SearchIndex(Path.Combine(AppSettings.LocalFolder(), "index.db"));

        Text = "Tab-Archiv";
        Width = 1300;
        Height = 820;
        StartPosition = FormStartPosition.CenterScreen;
        Font = SystemFonts.MessageBoxFont ?? Font;

        try
        {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        }
        catch (Exception)
        {
            // Ohne Symbol geht es auch.
        }

        BuildLayout();
        WireUpEvents();

        try
        {
            FirefoxRegistration.Register();
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, "Anmeldung bei Firefox fehlgeschlagen: " + ex.Message, "Tab-Archiv", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    // ------ Aufbau

    private static ListView CreateListView(bool withCheckBoxes)
    {
        return new ListView
        {
            View = View.Details,
            FullRowSelect = true,
            HideSelection = false,
            CheckBoxes = withCheckBoxes,
            Dock = DockStyle.Fill,
            ShowItemToolTips = true
        };
    }

    private void BuildLayout()
    {
        // ------ Kopfzeile
        var settingsButton = new Button { Text = "Einstellungen", AutoSize = true };
        settingsButton.Click += (_, _) => OpenSettings();

        var refreshButton = new Button { Text = "Neu einlesen", AutoSize = true };
        refreshButton.Click += async (_, _) => await RefreshIndexAsync(showMessage: true);

        var topBar = new TableLayoutPanel { Dock = DockStyle.Top, Height = 38, ColumnCount = 6, Padding = new Padding(6, 6, 6, 0) };
        topBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        topBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        topBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        topBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        topBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        topBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        topBar.Controls.Add(_searchBox, 0, 0);
        topBar.Controls.Add(_machineBox, 1, 0);
        topBar.Controls.Add(_tagBox, 2, 0);
        topBar.Controls.Add(_onlyMarkedBox, 3, 0);
        topBar.Controls.Add(refreshButton, 4, 0);
        topBar.Controls.Add(settingsButton, 5, 0);

        // ------ Verlauf
        _snapshotList.Columns.Add("Zeit", 70);
        _snapshotList.Columns.Add("Rechner", 90);
        _snapshotList.Columns.Add("Tabs", 50, HorizontalAlignment.Right);
        _snapshotList.Columns.Add("Änderung", 75);
        _snapshotList.Columns.Add("Bezeichnung / Anlass", 160);

        _tabList.Columns.Add("Titel", 420);
        _tabList.Columns.Add("Adresse", 420);

        var restoreAllButton = new Button { Text = "Alles wiederherstellen", AutoSize = true };
        restoreAllButton.Click += (_, _) => RestoreCurrentSnapshot();

        var restoreSelectedButton = new Button { Text = "Angekreuzte öffnen", AutoSize = true };
        restoreSelectedButton.Click += (_, _) => RestoreTabs(CheckedTabs(_tabList));

        var copyButton = new Button { Text = "Adressen kopieren", AutoSize = true };
        copyButton.Click += (_, _) => CopyAddresses(_tabList);

        var historyButtons = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 36, Padding = new Padding(2) };
        historyButtons.Controls.AddRange(new Control[] { restoreAllButton, restoreSelectedButton, _showChangesButton, copyButton });

        var detailPanel = new Panel { Dock = DockStyle.Fill };
        detailPanel.Controls.Add(_tabList);
        detailPanel.Controls.Add(historyButtons);
        detailPanel.Controls.Add(_snapshotHeader);

        var historySplit = new SplitContainer { Dock = DockStyle.Fill, SplitterDistance = 460 };
        historySplit.Panel1.Controls.Add(_snapshotList);
        historySplit.Panel2.Controls.Add(detailPanel);
        _historyPage.Controls.Add(historySplit);

        // ------ Suche
        _resultList.Columns.Add("Titel", 360);
        _resultList.Columns.Add("Adresse", 330);
        _resultList.Columns.Add("Zuletzt", 115);
        _resultList.Columns.Add("Zuerst", 85);
        _resultList.Columns.Add("Mal", 45, HorizontalAlignment.Right);
        _resultList.Columns.Add("Rechner", 110);

        var openButton = new Button { Text = "Angekreuzte öffnen", AutoSize = true };
        openButton.Click += (_, _) => RestoreTabs(CheckedTabs(_resultList));

        var showInHistoryButton = new Button { Text = "Im Verlauf zeigen", AutoSize = true };
        showInHistoryButton.Click += (_, _) => ShowSelectedResultInHistory();

        var copyResultButton = new Button { Text = "Adressen kopieren", AutoSize = true };
        copyResultButton.Click += (_, _) => CopyAddresses(_resultList);

        var searchButtons = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 36, Padding = new Padding(2) };
        searchButtons.Controls.AddRange(new Control[] { openButton, showInHistoryButton, copyResultButton });

        var searchSplit = new SplitContainer { Dock = DockStyle.Fill, Orientation = Orientation.Horizontal, SplitterDistance = 520 };
        searchSplit.Panel1.Controls.Add(_resultList);
        searchSplit.Panel2.Controls.Add(_snippetBox);

        _searchPage.Controls.Add(searchSplit);
        _searchPage.Controls.Add(searchButtons);

        _pages.TabPages.Add(_historyPage);
        _pages.TabPages.Add(_searchPage);

        var statusStrip = new StatusStrip();
        statusStrip.Items.Add(_statusLabel);

        Controls.Add(_pages);
        Controls.Add(topBar);
        Controls.Add(statusStrip);
    }

    private void WireUpEvents()
    {
        Load += async (_, _) =>
        {
            await RefreshIndexAsync(showMessage: false);
            _refreshTimer.Start();
        };

        FormClosed += (_, _) =>
        {
            _refreshTimer.Stop();
            _index.Dispose();
        };

        _refreshTimer.Tick += async (_, _) => await RefreshIndexAsync(showMessage: false);

        _searchBox.TextChanged += (_, _) =>
        {
            _searchDelay.Stop();
            _searchDelay.Start();
        };

        _searchDelay.Tick += (_, _) =>
        {
            _searchDelay.Stop();
            RunSearch();
        };

        _machineBox.SelectedIndexChanged += (_, _) =>
        {
            FillTimeline();
            RunSearch();
        };

        _onlyMarkedBox.CheckedChanged += (_, _) => FillTimeline();

        _tagBox.SelectedIndexChanged += (_, _) =>
        {
            _pages.SelectedTab = _historyPage;
            FillTimeline();
        };

        _snapshotList.SelectedIndexChanged += (_, _) =>
        {
            if (_snapshotList.SelectedItems.Count == 1 && _snapshotList.SelectedItems[0].Tag is SnapshotSummary summary)
            {
                ShowSnapshot(summary);
            }
        };

        _showChangesButton.Click += (_, _) =>
        {
            _showingChanges = !_showingChanges;

            if (_currentSummary != null)
            {
                ShowSnapshot(_currentSummary);
            }
        };

        _tabList.ItemActivate += (_, _) => OpenSelectedAddress(_tabList);
        _resultList.ItemActivate += (_, _) => OpenSelectedAddress(_resultList);

        _resultList.SelectedIndexChanged += (_, _) =>
        {
            if (_resultList.SelectedItems.Count == 1 && _resultList.SelectedItems[0].Tag is SearchHit hit)
            {
                _snippetBox.Text = hit.Title + Environment.NewLine + hit.Url + Environment.NewLine + Environment.NewLine
                    + (string.IsNullOrEmpty(hit.Snippet) ? "(kein Seitentext gespeichert)" : hit.Snippet);
            }
        };
    }

    // ------ Index und Zeitleiste

    /// <summary>
    /// Liest neue Dateien aus dem Datenordner ein (im Hintergrund).
    /// </summary>
    private async Task RefreshIndexAsync(bool showMessage)
    {
        _statusLabel.Text = "Lese Datenordner …";

        int changedCount;

        try
        {
            changedCount = await Task.Run(() => _index.Refresh(_store));
        }
        catch (Exception ex)
        {
            _statusLabel.Text = "Fehler beim Einlesen: " + ex.Message;
            return;
        }

        if (changedCount > 0 || showMessage || _machineBox.Items.Count == 0)
        {
            FillMachineBox();
            FillTagBox();
            FillTimeline();
            RunSearch();
        }

        var counts = _index.Count();
        _statusLabel.Text = $"{counts.Snapshots} Schnappschüsse, {counts.Urls} Adressen, {counts.Pages} Seitentexte · Datenordner: {_settings.DataFolder} · dieser Rechner: {_store.MachineName}";
    }

    private void FillMachineBox()
    {
        var previousSelection = _machineBox.SelectedItem as string;

        _machineBox.BeginUpdate();
        _machineBox.Items.Clear();
        _machineBox.Items.Add("Alle Rechner");

        foreach (var machine in _index.ListMachines())
        {
            _machineBox.Items.Add(machine);
        }

        var selectionIndex = previousSelection == null ? 0 : _machineBox.Items.IndexOf(previousSelection);
        _machineBox.SelectedIndex = Math.Max(0, selectionIndex);
        _machineBox.EndUpdate();
    }

    /// <summary>
    /// Eintrag in der Tag-Auswahl; Tag ist null fuer "alle", "*" fuer "nur Tags".
    /// </summary>
    private sealed record TagChoice(string Text, string? Tag)
    {
        public override string ToString()
        {
            return Text;
        }
    }

    private void FillTagBox()
    {
        var previousTag = (_tagBox.SelectedItem as TagChoice)?.Tag;

        _tagBox.BeginUpdate();
        _tagBox.Items.Clear();
        _tagBox.Items.Add(new TagChoice("Alle Einträge", null));
        _tagBox.Items.Add(new TagChoice("Nur Tags", "*"));

        var selectionIndex = previousTag == "*" ? 1 : 0;

        foreach (var (name, tabCount) in _index.ListTags())
        {
            if (name == previousTag)
            {
                selectionIndex = _tagBox.Items.Count;
            }

            _tagBox.Items.Add(new TagChoice("Tag: " + name + " (" + tabCount + ")", name));
        }

        _tagBox.SelectedIndex = selectionIndex;
        _tagBox.EndUpdate();
    }

    private string? SelectedTag()
    {
        return (_tagBox.SelectedItem as TagChoice)?.Tag;
    }

    private string? SelectedMachine()
    {
        return _machineBox.SelectedIndex <= 0 ? null : _machineBox.SelectedItem as string;
    }

    private void FillTimeline()
    {
        var previousPath = _currentSummary?.Path;
        var summaries = _index.ListSnapshots(SelectedMachine(), _onlyMarkedBox.Checked, SelectedTag());

        _snapshotList.BeginUpdate();
        _snapshotList.Items.Clear();
        _snapshotList.Groups.Clear();

        var groupsByDay = new Dictionary<DateTime, ListViewGroup>();
        ListViewItem? itemToSelect = null;

        foreach (var summary in summaries)
        {
            var day = summary.LocalTime.Date;

            if (!groupsByDay.TryGetValue(day, out var group))
            {
                group = new ListViewGroup(day.ToString("dddd, dd.MM.yyyy"));
                groupsByDay[day] = group;
                _snapshotList.Groups.Add(group);
            }

            var changeText = (summary.AddedCount > 0 ? "+" + summary.AddedCount + " " : "") + (summary.RemovedCount > 0 ? "−" + summary.RemovedCount : "");
            var isMarked = summary.PinnedByUser || summary.Label != "" || summary.Note != "";
            var description = summary.Reason == "tag"
                ? "Tag: " + summary.Label
                : summary.Label != "" ? summary.Label : ReasonTexts.GetValueOrDefault(summary.Reason, summary.Reason);

            var item = new ListViewItem(summary.LocalTime.ToString("HH:mm"), group)
            {
                Tag = summary,
                ToolTipText = summary.Note
            };

            item.SubItems.Add(summary.Machine);
            item.SubItems.Add(summary.TabCount.ToString());
            item.SubItems.Add(changeText);
            item.SubItems.Add((isMarked ? "★ " : "") + description);

            _snapshotList.Items.Add(item);

            if (summary.Path == previousPath)
            {
                itemToSelect = item;
            }
        }

        _snapshotList.EndUpdate();

        itemToSelect ??= _snapshotList.Items.Count > 0 ? _snapshotList.Items[0] : null;

        if (itemToSelect != null)
        {
            itemToSelect.Selected = true;
            itemToSelect.EnsureVisible();
        }
    }

    // ------ Schnappschuss anzeigen

    private void ShowSnapshot(SnapshotSummary summary)
    {
        var snapshot = ArchiveStore.ReadSnapshot(summary.Path);

        if (snapshot == null)
        {
            _snapshotHeader.Text = "Datei nicht lesbar: " + summary.Path;
            _tabList.Items.Clear();
            return;
        }

        if (_currentSummary?.Path != summary.Path)
        {
            _showingChanges = false;
        }

        _currentSnapshot = snapshot;
        _currentSummary = summary;

        var unchangedText = summary.LastSeen - summary.Time > 60_000 ? ", unverändert bis " + summary.LocalLastSeen.ToString("dd.MM. HH:mm") : "";
        _snapshotHeader.Text = summary.LocalTime.ToString("dddd, dd.MM.yyyy HH:mm") + " · " + summary.Machine + " · "
            + snapshot.WindowCount + " Fenster, " + snapshot.TabCount + " Tabs" + unchangedText
            + (snapshot.Note != "" ? Environment.NewLine + "Notiz: " + snapshot.Note : "");

        _showChangesButton.Text = _showingChanges ? "Alle Tabs zeigen" : "Änderungen zum vorherigen Stand";

        _tabList.BeginUpdate();
        _tabList.Items.Clear();
        _tabList.Groups.Clear();

        if (_showingChanges)
        {
            var previousPath = _index.FindPreviousSnapshotPath(summary);
            var previousSnapshot = previousPath == null ? null : ArchiveStore.ReadSnapshot(previousPath);
            var (addedTabs, removedTabs) = SnapshotCompare.Compare(previousSnapshot, snapshot);

            AddTabGroup("Neu dazugekommen (" + addedTabs.Count + ")", addedTabs);
            AddTabGroup("Geschlossen (" + removedTabs.Count + ")", removedTabs);
        }
        else
        {
            for (var windowIndex = 0; windowIndex < snapshot.Windows.Count; windowIndex++)
            {
                var windowEntry = snapshot.Windows[windowIndex];
                AddTabGroup("Fenster " + (windowIndex + 1) + " · " + windowEntry.Tabs.Count + " Tabs" + (windowEntry.Incognito ? " · privat" : ""), windowEntry.Tabs);
            }
        }

        _tabList.EndUpdate();
    }

    private void AddTabGroup(string header, IEnumerable<TabRecord> tabs)
    {
        var group = new ListViewGroup(header);
        _tabList.Groups.Add(group);

        foreach (var tab in tabs)
        {
            var item = new ListViewItem(tab.Title, group) { Tag = tab, ToolTipText = tab.Url };
            item.SubItems.Add(tab.Url);
            _tabList.Items.Add(item);
        }
    }

    // ------ Suche

    private void RunSearch()
    {
        var queryText = _searchBox.Text.Trim();

        if (queryText == "")
        {
            _resultList.Items.Clear();
            _snippetBox.Clear();
            _pages.SelectedTab = _historyPage;
            return;
        }

        var hits = _index.Search(queryText, SelectedMachine());

        _resultList.BeginUpdate();
        _resultList.Items.Clear();

        foreach (var hit in hits)
        {
            var item = new ListViewItem(hit.Title) { Tag = hit, ToolTipText = hit.Snippet };
            item.SubItems.Add(hit.Url);
            item.SubItems.Add(hit.LocalLastSeen.ToString("dd.MM.yyyy HH:mm"));
            item.SubItems.Add(hit.LocalFirstSeen.ToString("dd.MM.yyyy"));
            item.SubItems.Add(hit.SnapshotCount.ToString());
            item.SubItems.Add(hit.Machines);
            _resultList.Items.Add(item);
        }

        _resultList.EndUpdate();
        _snippetBox.Clear();
        _pages.SelectedTab = _searchPage;
        _searchPage.Text = "Suche (" + hits.Count + (hits.Count >= 500 ? "+" : "") + ")";
    }

    private void ShowSelectedResultInHistory()
    {
        if (_resultList.SelectedItems.Count != 1 || _resultList.SelectedItems[0].Tag is not SearchHit hit)
        {
            return;
        }

        foreach (ListViewItem item in _snapshotList.Items)
        {
            if (item.Tag is SnapshotSummary summary && summary.Path == hit.LastSnapshotPath)
            {
                _pages.SelectedTab = _historyPage;
                _snapshotList.SelectedItems.Clear();
                item.Selected = true;
                item.EnsureVisible();
                return;
            }
        }

        MessageBox.Show(this, "Der Schnappschuss ist in der aktuellen Auswahl nicht sichtbar (Rechner-Filter oder \"nur markierte\").", "Tab-Archiv");
    }

    // ------ Oeffnen und Wiederherstellen

    private static List<TabRecord> CheckedTabs(ListView listView)
    {
        var tabs = new List<TabRecord>();

        foreach (ListViewItem item in listView.CheckedItems)
        {
            if (item.Tag is TabRecord tab)
            {
                tabs.Add(tab);
            }
            else if (item.Tag is SearchHit hit)
            {
                tabs.Add(new TabRecord { Url = hit.Url, Title = hit.Title });
            }
        }

        return tabs;
    }

    private void RestoreCurrentSnapshot()
    {
        if (_currentSnapshot == null)
        {
            return;
        }

        var windows = _currentSnapshot.Windows.Select(windowEntry => (IReadOnlyList<TabRecord>)windowEntry.Tabs).ToList();
        RestoreWindows(windows);
    }

    private void RestoreTabs(List<TabRecord> tabs)
    {
        if (tabs.Count == 0)
        {
            MessageBox.Show(this, "Erst Tabs ankreuzen.", "Tab-Archiv");
            return;
        }

        RestoreWindows(new List<IReadOnlyList<TabRecord>> { tabs });
    }

    private void RestoreWindows(IReadOnlyList<IReadOnlyList<TabRecord>> windows)
    {
        var tabCount = windows.Sum(tabs => tabs.Count);

        if (tabCount > 40)
        {
            var answer = MessageBox.Show(this, tabCount + " Tabs öffnen?", "Tab-Archiv", MessageBoxButtons.YesNo, MessageBoxIcon.Question);

            if (answer != DialogResult.Yes)
            {
                return;
            }
        }

        Cursor = Cursors.WaitCursor;

        try
        {
            var way = Restorer.Restore(windows, _settings.FirefoxPath);

            _statusLabel.Text = way switch
            {
                Restorer.RestoreWay.Extension => tabCount + " Tabs über die Erweiterung geöffnet (schlafend, laden beim Anklicken).",
                Restorer.RestoreWay.FirefoxCommandLine => tabCount + " Tabs mit firefox.exe geöffnet (Erweiterung war nicht erreichbar).",
                _ => "Konnte nichts öffnen: firefox.exe nicht gefunden oder nur interne Seiten."
            };
        }
        finally
        {
            Cursor = Cursors.Default;
        }
    }

    private void OpenSelectedAddress(ListView listView)
    {
        if (listView.SelectedItems.Count != 1)
        {
            return;
        }

        var url = listView.SelectedItems[0].Tag switch
        {
            TabRecord tab => tab.Url,
            SearchHit hit => hit.Url,
            _ => null
        };

        if (url == null || !Restorer.CanBeOpened(url))
        {
            return;
        }

        var firefoxPath = Restorer.FindFirefox(_settings.FirefoxPath);

        if (firefoxPath != null)
        {
            var startInfo = new ProcessStartInfo(firefoxPath) { UseShellExecute = false };
            startInfo.ArgumentList.Add("-new-tab");
            startInfo.ArgumentList.Add(url);
            Process.Start(startInfo);
        }
        else
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
    }

    private void CopyAddresses(ListView listView)
    {
        var tabs = CheckedTabs(listView);

        if (tabs.Count == 0)
        {
            foreach (ListViewItem item in listView.SelectedItems)
            {
                if (item.Tag is TabRecord tab)
                {
                    tabs.Add(tab);
                }
                else if (item.Tag is SearchHit hit)
                {
                    tabs.Add(new TabRecord { Url = hit.Url, Title = hit.Title });
                }
            }
        }

        if (tabs.Count == 0)
        {
            return;
        }

        Clipboard.SetText(string.Join(Environment.NewLine, tabs.Select(tab => tab.Url)));
        _statusLabel.Text = tabs.Count + " Adressen kopiert.";
    }

    // ------ Einstellungen

    private void OpenSettings()
    {
        using var settingsForm = new SettingsForm(_settings);

        if (settingsForm.ShowDialog(this) != DialogResult.OK)
        {
            return;
        }

        var dataFolderChanged = !string.Equals(_settings.DataFolder, settingsForm.Result.DataFolder, StringComparison.OrdinalIgnoreCase);

        _settings = settingsForm.Result;
        _settings.Save();
        _store = new ArchiveStore(_settings.DataFolder, _settings.MachineName);

        if (dataFolderChanged)
        {
            _index.Rebuild(_store);
        }

        _ = RefreshIndexAsync(showMessage: true);
    }
}
