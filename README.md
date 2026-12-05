# Tab-Archiv

Sichert alle offenen Firefox-Fenster und -Tabs als Schnappschuss, zeigt einen
sauberen Verlauf (was kam dazu, was wurde geschlossen) und macht alles nach
Stichworten durchsuchbar, auf Wunsch auch den Text der Seiten. Alles bleibt
lokal, keine Cloud.

Zwei Teile:

| Teil | Ordner | Aufgabe |
|---|---|---|
| Firefox-Erweiterung | `src/` | liest Fenster/Tabs, legt Schnappschüsse an, Suche und Wiederherstellen direkt in Firefox |
| Desktop-App `TabArchiv.exe` | `desktop/` | bekommt jeden Schnappschuss über Native Messaging, legt ihn als Datei im Datenordner ab, Suchfenster auch ohne Firefox, beide Rechner zusammen |

## Installation

### 1. Desktop-App

1. `TabArchiv.exe` in einen festen Ordner legen, z. B. `C:\Programme-eigene\TabArchiv\`.
   (Die exe bringt .NET mit, auf dem Surface muss nichts installiert werden.)
2. Einmal starten. Sie meldet sich dabei selbst bei Firefox an
   (Registry `HKCU\Software\Mozilla\NativeMessagingHosts\tab_archiv`, keine Adminrechte).
   Wird die exe verschoben, einfach noch einmal starten.
3. Unter **Einstellungen** den Datenordner wählen. Vorgabe ist `Dokumente\TabArchiv`.
   Damit PC und Surface alles gemeinsam sehen, einen Ordner nehmen, den beide
   erreichen (OneDrive oder Netzlaufwerk). Jeder Rechner schreibt nur in seinen
   eigenen Unterordner (`Datenordner\RECHNERNAME\...`), es gibt also keine
   Konflikte beim Abgleich.

### 2. Firefox-Erweiterung

Normales Firefox installiert dauerhaft nur von Mozilla signierte Erweiterungen.

**Zum Ausprobieren (sofort, bis zum nächsten Firefox-Neustart):**
`about:debugging#/runtime/this-firefox` → *Temporäres Add-on laden* → `manifest.json` aus `src/`
(oder die `tab-archiv-0.1.0.zip`) wählen.

**Dauerhaft (einmalig, kostenlos, wird nicht veröffentlicht):**

1. Auf https://addons.mozilla.org mit einem Firefox-Konto anmelden, unter
   *Werkzeuge → API-Schlüssel verwalten* einen Schlüssel erzeugen.
2. Mit Node.js:
   ```
   npx web-ext sign --source-dir src --channel unlisted --api-key DEIN_JWT_ISSUER --api-secret DEIN_JWT_SECRET
   ```
3. Die erzeugte `.xpi` aus `web-ext-artifacts\` in Firefox hineinziehen. Gilt auf beiden Rechnern.

Nach der Installation: Symbol in der Symbolleiste anheften. **Strg+Umschalt+Y**
macht sofort einen Schnappschuss, **Strg+Umschalt+U** öffnet das Popup.

## Was es kann

**Erweiterung**
- Schnappschuss per Klick, alle 15 Minuten und 90 Sekunden nach jeder Änderung an Tabs
  (einstellbar). Ist nichts anders als beim letzten Mal, wird nur „unverändert bis“ verlängert.
- **Verlauf**: Zeitleiste nach Tagen, je Schnappschuss Anzahl Tabs und `+neu / −geschlossen`,
  Ansicht „Änderungen zum vorherigen Stand“, Bezeichnung und Notiz (★ markierte bleiben immer erhalten).
- **Suche** über jede jemals gesicherte Adresse: `wort1 wort2`, `"genaue phrase"`, `-ausschließen`,
  `site:chefkoch.de`. Umlaute egal (ä = ae). Mit eingeschaltetem Seitentext auch im Inhalt, mit Textausschnitt.
- **Wiederherstellen**: ganzer Schnappschuss, ein Fenster, angekreuzte Tabs oder alle Suchtreffer.
  Tabs werden „schlafend“ geöffnet und laden erst beim Anklicken; 300 Tabs frieren Firefox also nicht ein.
- **Jetzt offen**: alle offenen Tabs nach Fenster oder Website gruppiert, doppelte Tabs mit einem
  Klick schließen, angekreuzte schließen (vorher wird immer automatisch gesichert).
- **Aufräumen per Filter** (in „Jetzt offen“): z. B. `youtube -diode -elefant` zeigt alle
  YouTube-Tabs, in deren Titel, Adresse oder Seitentext weder „diode“ noch „elefant“ vorkommt;
  **Treffer schließen** schließt genau diese (angeheftete Tabs bleiben, vorher wird gesichert).
- **Unter Tag speichern und schließen** (ebenfalls in „Jetzt offen“): die angekreuzten Tabs, sonst
  alle Filtertreffer, werden als eigener markierter Eintrag „Tag: …“ im Verlauf gespeichert und
  geschlossen. Die Suche findet sie über den Tag-Namen, auch in der Desktop-App. Ein Dropdown zeigt die vorhandenen Tags;
  im Verlauf lässt sich nach „Nur Tags“ oder einem einzelnen Tag filtern (Erweiterung und Desktop-App).
- Ältere automatische Schnappschüsse werden nach 14 Tagen auf einen pro Tag ausgedünnt (in der
  Erweiterung; die Desktop-App behält alle Dateien).
- Export als JSON (komplett) und als Lesezeichen-HTML, Import.

**Desktop-App**
- Suche über alle Rechner zugleich (SQLite-Volltextindex, findet auch Wortteile), Filter nach Rechner.
- Verlauf beider Rechner, Änderungen zum vorherigen Stand, wiederherstellen.
  Läuft Firefox mit der Erweiterung, öffnet sie die Tabs schlafend; sonst wird `firefox.exe` direkt gestartet.
- Doppelklick öffnet eine Adresse in Firefox, „Adressen kopieren“ legt sie in die Zwischenablage.

## Datenordner

```
TabArchiv\
  PC\
    schnappschuesse\2026-12\2026-12-05_17-30-00Z_<fingerabdruck>.json
    seiten\4f\4f3a….json
  SURFACE\
    …
```

Jede Datei ist lesbares JSON. Der Suchindex liegt getrennt je Rechner unter
`%LOCALAPPDATA%\TabArchiv\index.db` und kann jederzeit gelöscht werden; er wird
dann neu aufgebaut. Protokoll des Hintergrundbetriebs: `%LOCALAPPDATA%\TabArchiv\host.log`.

## Bauen

```
cd desktop
dotnet test
dotnet publish src/TabArchiv -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -o publish
```

Erweiterung prüfen und packen: `npx web-ext lint -s src` und `npx web-ext build -s src`.
Oberflächentest der Erweiterung (Chromium mit nachgebildeter Firefox-API):
`node tools/test/run-test.js src` (braucht Playwright).

## Datenschutz

Nichts verlässt den Rechner. Private Fenster werden nur gesichert, wenn man das
in den Einstellungen einschaltet. Seitentext wird nur gelesen, wenn eingeschaltet,
und nur von geladenen Tabs.
