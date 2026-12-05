// =====================================================================
//  Tab-Archiv - Verwaltungsseite (Verlauf, Suche, Jetzt offen, Einstellungen)
// =====================================================================

"use strict";

const pageState = {
    currentView: "verlauf",
    viewBeforeSearch: "verlauf",
    snapshotSummaries: [],
    selectedSnapshotId: null,
    searchCache: null,
    lastSearchResults: [],
    messageTimer: null
};

const REASON_TEXTS = {
    tag: "unter Tag gespeichert",
    manuell: "per Hand",
    takt: "automatisch",
    aenderung: "nach Änderung",
    start: "beim Start"
};

// ------ Kleine Helfer

/**
 * Baut ein DOM-Element. Text wird immer als textContent gesetzt, damit
 * Seitentitel nie als HTML ausgewertet werden.
 */
function createElement(tagName, options, children) {
    const element = document.createElement(tagName);
    const settings = options || {};

    if (settings.className) {
        element.className = settings.className;
    }

    if (settings.text !== undefined) {
        element.textContent = settings.text;
    }

    if (settings.attributes) {
        for (const [name, value] of Object.entries(settings.attributes)) {
            element.setAttribute(name, value);
        }
    }

    if (settings.onClick) {
        element.addEventListener("click", settings.onClick);
    }

    for (const child of children || []) {
        if (child === null || child === undefined) {
            continue;
        }
        element.append(child);
    }

    return element;
}

function formatTime(timestamp) {
    return new Date(timestamp).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

function formatDay(timestamp) {
    return new Date(timestamp).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
}

function formatDateTime(timestamp) {
    return formatDay(timestamp) + " " + formatTime(timestamp);
}

function showMessage(text) {
    const messageBox = document.getElementById("meldung");
    messageBox.textContent = text;
    messageBox.hidden = false;

    clearTimeout(pageState.messageTimer);
    pageState.messageTimer = setTimeout(() => {
        messageBox.hidden = true;
    }, 6000);
}

function describeRestoreResult(result) {
    let text = result.opened + " Tabs geöffnet.";

    if (result.skipped.length > 0) {
        text += " " + result.skipped.length + " interne Firefox-Seiten (about:, file: …) übersprungen, die darf eine Erweiterung nicht öffnen.";
    }

    return text;
}

/**
 * Zeile fuer einen Tab: Kontrollkaestchen, Symbol, Titel mit Link, Adresse.
 */
function buildTabRow(tab, options) {
    const rowOptions = options || {};

    const checkbox = createElement("input", { attributes: { type: "checkbox" } });
    checkbox.tabEntry = tab;

    const icon = createElement("img", { attributes: { src: tab.favIconUrl || "icons/icon.svg", alt: "" } });
    icon.addEventListener("error", () => {
        icon.src = "icons/icon.svg";
    });

    const link = createElement("a", { text: tab.title || tab.url, attributes: { href: tab.url, target: "_blank", rel: "noopener" } });

    const titleBlock = createElement("div", {}, [
        createElement("div", { className: "titel" }, [link, ...(rowOptions.badges || [])]),
        createElement("div", { className: "adresse", text: tab.url }),
        rowOptions.snippetNode || null
    ]);

    const infoBlock = createElement("div", { className: "infos" }, [
        rowOptions.infoText ? createElement("div", { text: rowOptions.infoText }) : null,
        rowOptions.actions ? createElement("div", { className: "aktionen" }, rowOptions.actions) : null
    ]);

    return createElement("li", { className: "tabzeile" }, [
        rowOptions.withoutCheckbox ? createElement("span") : checkbox,
        icon,
        titleBlock,
        infoBlock
    ]);
}

function selectedTabsIn(container) {
    return Array.from(container.querySelectorAll("input[type=checkbox]:checked"))
        .filter((checkbox) => checkbox.tabEntry !== undefined)
        .map((checkbox) => checkbox.tabEntry);
}

// ------ Ansichten umschalten

function switchView(viewName) {
    pageState.currentView = viewName;

    for (const view of document.querySelectorAll(".ansicht")) {
        view.hidden = view.id !== "ansicht-" + viewName;
    }

    for (const button of document.querySelectorAll(".reiter button")) {
        button.classList.toggle("aktiv", button.dataset.ansicht === viewName);
    }

    if (viewName === "verlauf") {
        refreshTimeline();
    } else if (viewName === "offen") {
        renderOpenTabs();
    } else if (viewName === "einstellungen") {
        loadSettingsForm();
    }
}

// ------ Verlauf

async function refreshTimeline() {
    pageState.snapshotSummaries = await TabArchivDb.listSnapshots(true);
    await fillTagSuggestions();
    renderTimeline();

    if (pageState.selectedSnapshotId === null && pageState.snapshotSummaries.length > 0) {
        await selectSnapshot(pageState.snapshotSummaries[0].id);
    }
}

function renderTimeline() {
    const timelineList = document.getElementById("zeitleiste-liste");
    const onlyMarked = document.getElementById("nur-markierte").checked;
    const tagFilter = document.getElementById("verlauf-tag").value;

    timelineList.replaceChildren();

    let previousDay = "";

    for (const summary of pageState.snapshotSummaries) {
        const isMarked = summary.pinnedByUser || summary.label || summary.note;

        if (onlyMarked && !isMarked) {
            continue;
        }

        if (tagFilter === "*" && summary.kind !== "tag") {
            continue;
        }

        if (tagFilter !== "" && tagFilter !== "*" && (summary.kind !== "tag" || summary.label !== tagFilter)) {
            continue;
        }

        const day = formatDay(summary.time);

        if (day !== previousDay) {
            timelineList.append(createElement("li", { className: "tag-kopf", text: day }));
            previousDay = day;
        }

        const countsNode = createElement("span", { className: "zahlen" }, [
            summary.tabCount + " Tabs ",
            summary.addedCount ? createElement("span", { className: "plus", text: "+" + summary.addedCount + " " }) : null,
            summary.removedCount ? createElement("span", { className: "minus", text: "−" + summary.removedCount }) : null
        ]);

        let descriptionText = summary.label || REASON_TEXTS[summary.reason] || (summary.imported ? "importiert" : "");

        if (summary.kind === "tag") {
            descriptionText = "Tag: " + summary.label;
        }

        const item = createElement("li", {
            className: "zeitpunkt" + (summary.id === pageState.selectedSnapshotId ? " gewaehlt" : ""),
            onClick: () => {
                selectSnapshot(summary.id);
            }
        }, [
            createElement("span", { className: "uhrzeit", text: formatTime(summary.time) }),
            createElement("span", { className: summary.label ? "bezeichnung" : "" }, [
                isMarked ? createElement("span", { className: "stern", text: "★ " }) : null,
                descriptionText,
                summary.windowCount > 1 ? " · " + summary.windowCount + " Fenster" : ""
            ]),
            countsNode
        ]);

        item.dataset.snapshotId = summary.id;
        timelineList.append(item);
    }

    if (pageState.snapshotSummaries.length === 0) {
        timelineList.append(createElement("li", { className: "zeitpunkt leer", text: "Noch keine Schnappschüsse." }));
    }
}

/**
 * Sucht den naechstaelteren Schnappschuss fuer den Vergleich.
 */
function findPreviousSummary(snapshotId) {
    const position = pageState.snapshotSummaries.findIndex((summary) => summary.id === snapshotId);

    if (position < 0 || pageState.snapshotSummaries[position].kind === "tag") {
        return null;
    }

    // Tag-Schnappschuesse sind kein Gesamtstand, beim Vergleich ueberspringen.
    for (let i = position + 1; i < pageState.snapshotSummaries.length; i++) {
        if (pageState.snapshotSummaries[i].kind !== "tag") {
            return pageState.snapshotSummaries[i];
        }
    }

    return null;
}

async function selectSnapshot(snapshotId) {
    pageState.selectedSnapshotId = snapshotId;

    for (const item of document.querySelectorAll(".zeitpunkt")) {
        item.classList.toggle("gewaehlt", Number(item.dataset.snapshotId) === snapshotId);
    }

    const snapshot = await TabArchivDb.getSnapshot(snapshotId);
    const detail = document.getElementById("schnappschuss-detail");

    if (!snapshot) {
        detail.replaceChildren(createElement("p", { className: "leer", text: "Schnappschuss nicht gefunden." }));
        return;
    }

    renderSnapshotDetail(snapshot, detail);
}

function renderSnapshotDetail(snapshot, detail) {
    // ------ Kopfzeile mit Aktionen
    let sameUntilText = "";

    if (snapshot.lastSeen && snapshot.lastSeen - snapshot.time > 60 * 1000) {
        sameUntilText = " · unverändert bis " + formatDateTime(snapshot.lastSeen);
    }

    const header = createElement("div", { className: "detail-kopf" }, [
        createElement("h2", { text: formatDateTime(snapshot.time) }),
        createElement("span", { className: "leer", text: snapshot.windowCount + " Fenster, " + snapshot.tabCount + " Tabs" + sameUntilText }),
        createElement("button", {
            className: "haupt",
            text: "Alles wiederherstellen",
            onClick: async () => {
                const result = await TabArchivSnapshot.restoreSnapshot(snapshot);
                showMessage(describeRestoreResult(result));
            }
        }),
        createElement("button", {
            text: "Auswahl in neuem Fenster",
            onClick: async () => {
                const selectedTabs = selectedTabsIn(detail);

                if (selectedTabs.length === 0) {
                    showMessage("Erst Tabs ankreuzen.");
                    return;
                }

                const result = await TabArchivSnapshot.restoreTabsInNewWindow(selectedTabs);
                showMessage(describeRestoreResult(result));
            }
        }),
        createElement("button", {
            text: "Auswahl hier öffnen",
            onClick: async () => {
                const selectedTabs = selectedTabsIn(detail);

                if (selectedTabs.length === 0) {
                    showMessage("Erst Tabs ankreuzen.");
                    return;
                }

                const result = await TabArchivSnapshot.restoreTabsInCurrentWindow(selectedTabs);
                showMessage(describeRestoreResult(result));
            }
        }),
        createElement("button", {
            className: "gefahr",
            text: "Löschen",
            onClick: async () => {
                await TabArchivDb.deleteSnapshot(snapshot.id);
                pageState.selectedSnapshotId = null;
                detail.replaceChildren(createElement("p", { className: "leer", text: "Schnappschuss gelöscht." }));
                await refreshTimeline();
            }
        })
    ]);

    // ------ Bezeichnung und Notiz
    const labelInput = createElement("input", { attributes: { type: "text", placeholder: "Bezeichnung (z. B. Urlaubsplanung)" } });
    labelInput.value = snapshot.label || "";

    const noteInput = createElement("input", { attributes: { type: "text", placeholder: "Notiz" } });
    noteInput.value = snapshot.note || "";

    const saveFields = async () => {
        await TabArchivDb.updateSnapshot(snapshot.id, { label: labelInput.value.trim(), note: noteInput.value.trim() });
        pageState.snapshotSummaries = await TabArchivDb.listSnapshots(true);
        renderTimeline();
    };

    labelInput.addEventListener("change", saveFields);
    noteInput.addEventListener("change", saveFields);

    const fields = createElement("div", { className: "detail-felder" }, [labelInput, noteInput]);

    // ------ Filter innerhalb des Schnappschusses
    const filterInput = createElement("input", { attributes: { type: "search", placeholder: "In diesem Schnappschuss filtern …" } });
    filterInput.style.width = "100%";

    // ------ Unterschiede zum vorherigen Stand
    const changesBox = createElement("div");
    const previousSummary = findPreviousSummary(snapshot.id);

    if (previousSummary !== null) {
        const toggleButton = createElement("button", {
            text: "Änderungen zum vorherigen Stand zeigen",
            onClick: async () => {
                if (changesBox.childElementCount > 0) {
                    changesBox.replaceChildren();
                    toggleButton.textContent = "Änderungen zum vorherigen Stand zeigen";
                    return;
                }

                const previousSnapshot = await TabArchivDb.getSnapshot(previousSummary.id);
                const difference = TabArchivSnapshot.compareSnapshots(previousSnapshot, snapshot);

                changesBox.replaceChildren(createElement("div", { className: "unterschiede" }, [
                    createElement("div", {}, [
                        createElement("h3", { className: "plus", text: "Neu dazugekommen (" + difference.addedTabs.length + ")" }),
                        createElement("ol", { className: "tabliste" }, difference.addedTabs.map((tab) => buildTabRow(tab)))
                    ]),
                    createElement("div", {}, [
                        createElement("h3", { className: "minus", text: "Geschlossen (" + difference.removedTabs.length + ")" }),
                        createElement("ol", { className: "tabliste" }, difference.removedTabs.map((tab) => buildTabRow(tab)))
                    ])
                ]));
                toggleButton.textContent = "Änderungen ausblenden";
            }
        });

        header.append(toggleButton);
    }

    // ------ Fenster mit ihren Tabs
    const windowsBox = createElement("div");

    snapshot.windows.forEach((windowEntry, windowIndex) => {
        const tabList = createElement("ol", { className: "tabliste" }, windowEntry.tabs.map((tab) => buildTabRow(tab, {
            badges: tab.pinned ? [createElement("span", { className: "abzeichen", text: "angeheftet" })] : []
        })));

        const selectAll = createElement("input", { attributes: { type: "checkbox", title: "Alle in diesem Fenster" } });
        selectAll.addEventListener("change", () => {
            for (const checkbox of tabList.querySelectorAll("li:not([hidden]) input[type=checkbox]")) {
                checkbox.checked = selectAll.checked;
            }
        });

        windowsBox.append(createElement("section", { className: "fenster" }, [
            createElement("h3", {}, [
                selectAll,
                "Fenster " + (windowIndex + 1) + " · " + windowEntry.tabs.length + " Tabs" + (windowEntry.incognito ? " · privat" : ""),
                createElement("button", {
                    text: "Dieses Fenster wiederherstellen",
                    onClick: async () => {
                        const result = await TabArchivSnapshot.restoreTabsInNewWindow(windowEntry.tabs);
                        showMessage(describeRestoreResult(result));
                    }
                })
            ]),
            tabList
        ]));
    });

    filterInput.addEventListener("input", () => {
        const filterText = TabArchivSearch.normalizeText(filterInput.value.trim());

        for (const row of windowsBox.querySelectorAll(".tabzeile")) {
            const rowText = TabArchivSearch.normalizeText(row.textContent);
            row.hidden = filterText !== "" && !rowText.includes(filterText);
        }
    });

    detail.replaceChildren(header, fields, changesBox, filterInput, windowsBox);
}

// ------ Suche

/**
 * Laedt Adressen und Seitentexte einmal in den Speicher. Wird nach jedem
 * neuen Schnappschuss verworfen.
 */
async function loadSearchCache() {
    if (pageState.searchCache !== null) {
        return pageState.searchCache;
    }

    const urlEntries = await TabArchivDb.listUrls();
    const pageEntries = await TabArchivDb.listPages();
    const pagesByUrl = new Map(pageEntries.map((pageEntry) => [pageEntry.url, pageEntry]));

    pageState.searchCache = { urlEntries: urlEntries, pagesByUrl: pagesByUrl };
    return pageState.searchCache;
}

/**
 * Hebt die Suchwoerter in einem Textausschnitt hervor.
 */
function buildHighlightedSnippet(snippetText, queryText) {
    const parsedQuery = TabArchivSearch.parseQuery(queryText);
    const snippetNode = createElement("div", { className: "ausschnitt" });

    const rawTerms = queryText
        .match(/"[^"]+"|\S+/g)
        .map((token) => token.replace(/"/g, ""))
        .filter((token) => !token.startsWith("-") && !token.toLowerCase().startsWith("site:") && token.length > 0);

    if (rawTerms.length === 0 || parsedQuery.includeTerms.length === 0) {
        snippetNode.textContent = snippetText;
        return snippetNode;
    }

    const escapedTerms = rawTerms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const termPattern = new RegExp("(" + escapedTerms.join("|") + ")", "gi");

    for (const part of snippetText.split(termPattern)) {
        if (part === "") {
            continue;
        }

        if (termPattern.test(part)) {
            snippetNode.append(createElement("mark", { text: part }));
        } else {
            snippetNode.append(part);
        }

        termPattern.lastIndex = 0;
    }

    return snippetNode;
}

/**
 * Oeffnet eine Adresse: ist sie schon offen, wird zum Tab gewechselt.
 */
async function openOrFocusUrl(url) {
    const openTabs = await browser.tabs.query({ url: url.split("#")[0] + "*" }).catch(() => []);
    const exactTab = openTabs.find((tab) => tab.url === url);

    if (exactTab) {
        await browser.tabs.update(exactTab.id, { active: true });
        await browser.windows.update(exactTab.windowId, { focused: true });
        return;
    }

    if (!TabArchivSnapshot.canBeOpened(url)) {
        showMessage("Diese Firefox-interne Seite darf eine Erweiterung nicht öffnen. Adresse wurde kopiert.");
        await navigator.clipboard.writeText(url);
        return;
    }

    await browser.tabs.create({ url: url, active: false });
    showMessage("Im Hintergrund geöffnet.");
}

async function runSearch() {
    const queryText = document.getElementById("suchfeld").value.trim();

    if (queryText === "") {
        if (pageState.currentView === "suche") {
            switchView(pageState.viewBeforeSearch);
        }
        return;
    }

    if (pageState.currentView !== "suche") {
        pageState.viewBeforeSearch = pageState.currentView;
        switchView("suche");
    }

    const searchCache = await loadSearchCache();
    const results = TabArchivSearch.search(queryText, searchCache.urlEntries, searchCache.pagesByUrl);
    const onlyClosed = document.getElementById("such-nur-geschlossen").checked;

    const openTabs = await browser.tabs.query({});
    const openUrls = new Set(openTabs.map((tab) => tab.url));

    const visibleResults = onlyClosed
        ? results.filter((result) => !openUrls.has(result.urlEntry.url))
        : results;

    pageState.lastSearchResults = visibleResults;

    document.getElementById("such-anzahl").textContent = visibleResults.length + " Treffer";

    const resultList = document.getElementById("such-ergebnisse");
    const shownResults = visibleResults.slice(0, 300);

    resultList.replaceChildren(...shownResults.map((result) => {
        const urlEntry = result.urlEntry;
        const badges = [];

        if (openUrls.has(urlEntry.url)) {
            badges.push(createElement("span", { className: "abzeichen", text: "offen" }));
        }

        for (const tagName of urlEntry.tags || []) {
            badges.push(createElement("span", { className: "abzeichen", text: "Tag: " + tagName }));
        }

        return buildTabRow(urlEntry, {
            withoutCheckbox: true,
            badges: badges,
            snippetNode: result.snippet ? buildHighlightedSnippet(result.snippet, queryText) : null,
            infoText: "zuerst " + formatDay(urlEntry.firstSeen) + " · zuletzt " + formatDateTime(urlEntry.lastSeen),
            actions: [
                createElement("button", {
                    text: openUrls.has(urlEntry.url) ? "Hinwechseln" : "Öffnen",
                    onClick: () => {
                        openOrFocusUrl(urlEntry.url);
                    }
                }),
                createElement("button", {
                    text: "Im Verlauf",
                    onClick: async () => {
                        const snapshot = await TabArchivDb.getSnapshot(urlEntry.lastSnapshotId);

                        if (!snapshot) {
                            showMessage("Der zugehörige Schnappschuss wurde ausgedünnt oder gelöscht.");
                            return;
                        }

                        document.getElementById("suchfeld").value = "";
                        pageState.selectedSnapshotId = urlEntry.lastSnapshotId;
                        switchView("verlauf");
                    }
                })
            ]
        });
    }));

    if (visibleResults.length > shownResults.length) {
        resultList.append(createElement("li", { className: "leer", text: "… und " + (visibleResults.length - shownResults.length) + " weitere. Suche genauer eingrenzen." }));
    }
}

// ------ Jetzt offen

function urlWithoutFragment(url) {
    return url.split("#")[0];
}

/**
 * Wendet den Filter aus "Jetzt offen" auf die offenen Tabs an. Gleiche
 * Syntax wie die Suche: woerter, "phrase", -ausschliessen, site:.
 * Gesucht wird in Titel, Adresse und - falls gelesen - im Seitentext.
 * @returns {Promise<object[]|null>} passende Tabs, null = kein Filter
 */
async function filterOpenTabs(allTabs) {
    const filterText = document.getElementById("offen-filter").value.trim();

    if (filterText === "") {
        return null;
    }

    const pageEntries = await TabArchivDb.listPages();
    const pagesByUrl = new Map(pageEntries.map((pageEntry) => [pageEntry.url, pageEntry]));

    // Die Suche arbeitet mit Adress-Eintraegen; je Adresse merken, welche Tabs dazu gehoeren.
    const tabsByUrl = new Map();

    for (const tab of allTabs) {
        if (!tabsByUrl.has(tab.url)) {
            tabsByUrl.set(tab.url, []);
        }
        tabsByUrl.get(tab.url).push(tab);
    }

    const urlEntries = Array.from(tabsByUrl.entries()).map(([url, tabs]) => ({
        url: url,
        title: tabs[0].title || "",
        lastSeen: 0,
        snapshotCount: 0
    }));

    const results = TabArchivSearch.search(filterText, urlEntries, pagesByUrl);
    const matchingUrls = new Set(results.map((result) => result.urlEntry.url));

    return allTabs.filter((tab) => matchingUrls.has(tab.url));
}

/**
 * Schliesst alle Tabs, die zum Filter passen. Angeheftete Tabs und das
 * Tab-Archiv selbst bleiben offen.
 */
async function closeFilteredTabs() {
    const allTabs = await browser.tabs.query({ windowType: "normal" });
    const matchingTabs = await filterOpenTabs(allTabs);

    if (matchingTabs === null) {
        showMessage("Erst oben einen Filter eingeben, z. B. youtube -diode -elefant");
        return;
    }

    const ownUrl = browser.runtime.getURL("");
    const closableTabs = matchingTabs.filter((tab) => !tab.pinned && !tab.url.startsWith(ownUrl));
    const pinnedCount = matchingTabs.filter((tab) => tab.pinned).length;

    if (closableTabs.length === 0) {
        showMessage("Keine Tabs zum Schließen gefunden.");
        return;
    }

    if (!window.confirm(closableTabs.length + " Tabs schließen? Vorher wird ein Schnappschuss gesichert.")) {
        return;
    }

    await closeTabsSafely(closableTabs.map((tab) => tab.id));

    if (pinnedCount > 0) {
        showMessage(closableTabs.length + " Tabs geschlossen, " + pinnedCount + " angeheftete bleiben offen. Der Stand davor ist gesichert.");
    }
}

async function renderOpenTabs() {
    const allWindows = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });
    const everyTab = allWindows.flatMap((browserWindow) => browserWindow.tabs);
    const filteredTabs = await filterOpenTabs(everyTab);
    const allTabs = filteredTabs === null ? everyTab : filteredTabs;
    const visibleTabIds = new Set(allTabs.map((tab) => tab.id));
    const filterInfo = document.getElementById("offen-filter-info");

    filterInfo.textContent = filteredTabs === null ? "" : filteredTabs.length + " von " + everyTab.length + " Tabs passen";

    const grouping = document.getElementById("offen-gruppierung").value;
    const container = document.getElementById("offen-liste");

    // Doppelte zaehlen
    const countByUrl = new Map();

    for (const tab of everyTab) {
        const key = urlWithoutFragment(tab.url);
        countByUrl.set(key, (countByUrl.get(key) || 0) + 1);
    }

    const duplicateCount = Array.from(countByUrl.values()).reduce((sum, count) => sum + count - 1, 0);

    document.getElementById("offen-anzahl").textContent =
        allWindows.length + " Fenster, " + everyTab.length + " Tabs, davon " + duplicateCount + " doppelt";

    const buildOpenTabRow = (tab) => {
        const badges = [];

        if (countByUrl.get(urlWithoutFragment(tab.url)) > 1) {
            badges.push(createElement("span", { className: "abzeichen doppelt", text: "doppelt" }));
        }
        if (tab.discarded) {
            badges.push(createElement("span", { className: "abzeichen", text: "schläft" }));
        }
        if (tab.pinned) {
            badges.push(createElement("span", { className: "abzeichen", text: "angeheftet" }));
        }

        const row = buildTabRow(tab, {
            badges: badges,
            infoText: tab.lastAccessed ? "zuletzt angesehen " + formatDateTime(tab.lastAccessed) : "",
            actions: [
                createElement("button", {
                    text: "Hinwechseln",
                    onClick: async () => {
                        await browser.tabs.update(tab.id, { active: true });
                        await browser.windows.update(tab.windowId, { focused: true });
                    }
                })
            ]
        });

        row.querySelector("input[type=checkbox]").tabId = tab.id;
        return row;
    };

    container.replaceChildren();

    if (grouping === "website") {
        const tabsByHost = new Map();

        for (const tab of allTabs) {
            const host = TabArchivSearch.hostOf(tab.url) || "(sonstige)";

            if (!tabsByHost.has(host)) {
                tabsByHost.set(host, []);
            }
            tabsByHost.get(host).push(tab);
        }

        const sortedHosts = Array.from(tabsByHost.entries()).sort((left, right) => right[1].length - left[1].length);

        for (const [host, hostTabs] of sortedHosts) {
            container.append(createElement("section", { className: "gruppe" }, [
                createElement("h3", { text: host + " (" + hostTabs.length + ")" }),
                createElement("ol", { className: "tabliste" }, hostTabs.map(buildOpenTabRow))
            ]));
        }
        return;
    }

    allWindows.forEach((browserWindow, windowIndex) => {
        const windowTabs = browserWindow.tabs.filter((tab) => visibleTabIds.has(tab.id));

        if (windowTabs.length === 0) {
            return;
        }

        container.append(createElement("section", { className: "gruppe" }, [
            createElement("h3", { text: "Fenster " + (windowIndex + 1) + " (" + windowTabs.length + " Tabs)" + (browserWindow.focused ? " · aktiv" : "") }),
            createElement("ol", { className: "tabliste" }, windowTabs.map(buildOpenTabRow))
        ]));
    });
}

/**
 * Schliesst Tabs. Vorher wird immer ein Schnappschuss angelegt, damit
 * nichts verloren geht.
 */
async function closeTabsSafely(tabIds) {
    if (tabIds.length === 0) {
        showMessage("Nichts zu schließen.");
        return;
    }

    await browser.runtime.sendMessage({ type: "snapshot-now" });
    pageState.searchCache = null;

    await browser.tabs.remove(tabIds);
    showMessage(tabIds.length + " Tabs geschlossen. Der Stand davor ist als Schnappschuss gesichert.");
    await renderOpenTabs();
}

async function closeDuplicateTabs() {
    const allTabs = await browser.tabs.query({ windowType: "normal" });
    const keptUrls = new Set();
    const duplicateIds = [];

    // Aktive und angeheftete Tabs zuerst behalten.
    const orderedTabs = allTabs.slice().sort((left, right) => {
        const leftWeight = (left.active ? 2 : 0) + (left.pinned ? 1 : 0);
        const rightWeight = (right.active ? 2 : 0) + (right.pinned ? 1 : 0);
        return rightWeight - leftWeight;
    });

    for (const tab of orderedTabs) {
        const key = urlWithoutFragment(tab.url);

        if (keptUrls.has(key)) {
            duplicateIds.push(tab.id);
        } else {
            keptUrls.add(key);
        }
    }

    await closeTabsSafely(duplicateIds);
}

/**
 * Fuellt die Vorschlagsliste mit den schon benutzten Tags.
 */
async function fillTagSuggestions() {
    const summaries = await TabArchivDb.listSnapshots(true);
    const tagCounts = new Map();

    for (const summary of summaries) {
        if (summary.kind === "tag" && summary.label) {
            tagCounts.set(summary.label, (tagCounts.get(summary.label) || 0) + summary.tabCount);
        }
    }

    const sortedTags = Array.from(tagCounts.keys()).sort((left, right) => left.localeCompare(right, "de"));

    // Dropdown beim Speichern
    const tagSelect = document.getElementById("tag-auswahl");
    tagSelect.replaceChildren(
        createElement("option", { text: sortedTags.length > 0 ? "– vorhandener Tag –" : "– noch keine Tags –", attributes: { value: "" } }),
        ...sortedTags.map((tagName) => createElement("option", { text: tagName + " (" + tagCounts.get(tagName) + ")", attributes: { value: tagName } })));

    // Filter im Verlauf, Auswahl behalten
    const historySelect = document.getElementById("verlauf-tag");
    const previousValue = historySelect.value;
    historySelect.replaceChildren(
        createElement("option", { text: "Alle Einträge", attributes: { value: "" } }),
        createElement("option", { text: "Nur Tags", attributes: { value: "*" } }),
        ...sortedTags.map((tagName) => createElement("option", { text: "Tag: " + tagName, attributes: { value: tagName } })));
    historySelect.value = previousValue;

    if (historySelect.value !== previousValue) {
        historySelect.value = "";
    }
}

/**
 * Speichert die angekreuzten Tabs (oder, wenn keiner angekreuzt ist, alle
 * Filtertreffer) unter dem eingegebenen Tag und schliesst sie.
 */
async function saveTabsUnderTagAndClose() {
    const tagName = document.getElementById("offen-tag").value.trim();

    if (tagName === "") {
        showMessage("Erst einen Tag eingeben.");
        return;
    }

    const allTabs = await browser.tabs.query({ windowType: "normal" });
    const checkedIds = Array.from(document.querySelectorAll("#offen-liste input[type=checkbox]:checked"))
        .map((checkbox) => checkbox.tabId)
        .filter((tabId) => tabId !== undefined);

    let chosenTabs;

    if (checkedIds.length > 0) {
        const checkedSet = new Set(checkedIds);
        chosenTabs = allTabs.filter((tab) => checkedSet.has(tab.id));
    } else {
        chosenTabs = await filterOpenTabs(allTabs);

        if (chosenTabs === null) {
            showMessage("Tabs ankreuzen oder oben einen Filter eingeben.");
            return;
        }
    }

    const ownUrl = browser.runtime.getURL("");
    const pinnedCount = chosenTabs.filter((tab) => tab.pinned).length;
    const closableTabs = chosenTabs.filter((tab) => !tab.pinned && !tab.url.startsWith(ownUrl));

    if (closableTabs.length === 0) {
        showMessage("Keine passenden Tabs gefunden.");
        return;
    }

    if (!window.confirm(closableTabs.length + " Tabs unter \"" + tagName + "\" speichern und schließen?")) {
        return;
    }

    const tabIds = closableTabs.map((tab) => tab.id);
    const tagSnapshotId = await browser.runtime.sendMessage({ type: "save-tag", tag: tagName, tabIds: tabIds });

    if (!tagSnapshotId) {
        showMessage("Speichern hat nicht geklappt, es wurde nichts geschlossen.");
        return;
    }

    await closeTabsSafely(tabIds);
    await fillTagSuggestions();

    let text = closableTabs.length + " Tabs unter \"" + tagName + "\" gespeichert und geschlossen. Wiederfinden: Verlauf oder Suche nach dem Tag.";

    if (pinnedCount > 0) {
        text += " " + pinnedCount + " angeheftete bleiben offen.";
    }

    showMessage(text);
}

// ------ Einstellungen

async function loadSettingsForm() {
    const settings = await TabArchivSettings.load();
    const form = document.getElementById("einstellungen-formular");

    for (const [name, value] of Object.entries(settings)) {
        const field = form.elements[name];

        if (!field) {
            continue;
        }

        if (field.type === "checkbox") {
            field.checked = value;
        } else {
            field.value = value;
        }
    }

    showDesktopStatus();

    const counts = await TabArchivDb.countAll();
    const estimate = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    const sizeText = estimate ? ", belegt etwa " + (estimate.usage / 1024 / 1024).toFixed(1) + " MB" : "";

    document.getElementById("statistik").textContent =
        counts.snapshots + " Schnappschüsse, " + counts.urls + " verschiedene Adressen, " + counts.pages + " gelesene Seiten" + sizeText + ".";
}

async function saveSettingsForm(event) {
    event.preventDefault();

    const form = event.target;

    // Die Berechtigung muss direkt im Klick angefragt werden, vor jedem await.
    let permissionPromise = Promise.resolve(true);

    if (form.elements.indexPageText.checked) {
        permissionPromise = browser.permissions.request({ origins: ["<all_urls>"] });
    }

    const permissionGranted = await permissionPromise;
    const settings = await TabArchivSettings.load();

    for (const name of Object.keys(TabArchivSettings.DEFAULT_SETTINGS)) {
        const field = form.elements[name];

        if (!field) {
            continue;
        }

        if (field.type === "checkbox") {
            settings[name] = field.checked;
        } else {
            settings[name] = Number(field.value);
        }
    }

    if (settings.indexPageText && !permissionGranted) {
        settings.indexPageText = false;
        form.elements.indexPageText.checked = false;
        showMessage("Ohne Zugriff auf Websites kann der Seitentext nicht gelesen werden.");
    } else {
        showMessage("Einstellungen gespeichert.");
    }

    await TabArchivSettings.save(settings);
    await browser.runtime.sendMessage({ type: "settings-changed" });
}

/**
 * Fragt beim Hintergrundskript nach, ob die Desktop-App erreichbar ist.
 * Die Antwort auf "hello" kommt asynchron, daher kurz danach noch einmal.
 */
async function showDesktopStatus() {
    const statusBox = document.getElementById("desktop-status");
    const settings = await TabArchivSettings.load();

    if (!settings.useDesktopApp) {
        statusBox.textContent = "Ausgeschaltet.";
        return;
    }

    await browser.runtime.sendMessage({ type: "desktop-status" });
    await new Promise((resolve) => setTimeout(resolve, 800));
    const state = await browser.runtime.sendMessage({ type: "desktop-status" });

    if (state.connected) {
        statusBox.textContent = "Verbunden mit TabArchiv.exe " + state.hostVersion + ", Datenordner: " + state.dataFolder;
    } else {
        statusBox.textContent = "Nicht verbunden: " + (state.lastError || "keine Antwort")
            + ". TabArchiv.exe einmal starten und unter Einstellungen \"Bei Firefox anmelden\" wählen.";
    }
}

// ------ Export und Import

function todayAsText() {
    const now = new Date();
    const pad = (number) => String(number).padStart(2, "0");
    return now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) + "_" + pad(now.getHours()) + pad(now.getMinutes());
}

async function downloadText(content, fileName, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);

    try {
        await browser.downloads.download({ url: objectUrl, filename: fileName, saveAs: true });
    } finally {
        setTimeout(() => {
            URL.revokeObjectURL(objectUrl);
        }, 60000);
    }
}

async function exportAsJson() {
    const exportData = await TabArchivDb.exportAll();
    await downloadText(JSON.stringify(exportData), "tab-archiv-" + todayAsText() + ".json", "application/json");
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/**
 * Letzter Stand als Lesezeichen-Datei (Netscape-Format), die jeder
 * Browser importieren kann. Ein Ordner pro Fenster.
 */
async function exportLatestAsBookmarks() {
    const snapshot = await TabArchivDb.getLatestSnapshot();

    if (!snapshot) {
        showMessage("Noch kein Schnappschuss vorhanden.");
        return;
    }

    const lines = [
        "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
        "<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">",
        "<TITLE>Tab-Archiv</TITLE>",
        "<H1>Tab-Archiv " + escapeHtml(formatDateTime(snapshot.time)) + "</H1>",
        "<DL><p>"
    ];

    snapshot.windows.forEach((windowEntry, windowIndex) => {
        lines.push("  <DT><H3>Fenster " + (windowIndex + 1) + "</H3>");
        lines.push("  <DL><p>");

        for (const tab of windowEntry.tabs) {
            lines.push("    <DT><A HREF=\"" + escapeHtml(tab.url) + "\">" + escapeHtml(tab.title) + "</A>");
        }

        lines.push("  </DL><p>");
    });

    lines.push("</DL><p>");

    await downloadText(lines.join("\n"), "tab-archiv-lesezeichen-" + todayAsText() + ".html", "text/html");
}

async function importFromFile(event) {
    const file = event.target.files[0];

    if (!file) {
        return;
    }

    try {
        const exportData = JSON.parse(await file.text());
        const result = await TabArchivDb.importAll(exportData);
        pageState.searchCache = null;
        showMessage(result.importedSnapshots + " Schnappschüsse importiert, " + result.skippedSnapshots + " waren schon da.");
        await loadSettingsForm();
    } catch (ex) {
        showMessage("Import fehlgeschlagen: " + ex.message);
    } finally {
        event.target.value = "";
    }
}

// ------ Start

function wireUpPage() {
    for (const button of document.querySelectorAll(".reiter button")) {
        button.addEventListener("click", () => {
            document.getElementById("suchfeld").value = "";
            switchView(button.dataset.ansicht);
        });
    }

    let searchTimer = null;

    document.getElementById("suchfeld").addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(runSearch, 200);
    });

    document.getElementById("such-nur-geschlossen").addEventListener("change", runSearch);

    document.getElementById("such-alle-oeffnen").addEventListener("click", async () => {
        const tabs = pageState.lastSearchResults.map((result) => result.urlEntry);

        if (tabs.length > 100) {
            showMessage("Mehr als 100 Treffer - bitte genauer suchen.");
            return;
        }

        const result = await TabArchivSnapshot.restoreTabsInNewWindow(tabs);
        showMessage(describeRestoreResult(result));
    });

    document.getElementById("knopf-schnappschuss").addEventListener("click", async () => {
        const result = await browser.runtime.sendMessage({ type: "snapshot-now" });
        pageState.searchCache = null;

        if (result.created) {
            showMessage("Schnappschuss gespeichert: +" + result.addedCount + " neu, −" + result.removedCount + " geschlossen seit dem letzten.");
        } else {
            showMessage("Nichts geändert seit dem letzten Schnappschuss - der wurde markiert.");
        }

        pageState.selectedSnapshotId = result.snapshotId;

        if (pageState.currentView === "verlauf") {
            await refreshTimeline();
            await selectSnapshot(result.snapshotId);
        }
    });

    document.getElementById("nur-markierte").addEventListener("change", renderTimeline);
    document.getElementById("verlauf-tag").addEventListener("change", renderTimeline);

    document.getElementById("tag-auswahl").addEventListener("change", (event) => {
        if (event.target.value !== "") {
            document.getElementById("offen-tag").value = event.target.value;
        }
    });

    document.getElementById("offen-gruppierung").addEventListener("change", renderOpenTabs);

    let openFilterTimer = null;

    document.getElementById("offen-filter").addEventListener("input", () => {
        clearTimeout(openFilterTimer);
        openFilterTimer = setTimeout(renderOpenTabs, 200);
    });

    document.getElementById("offen-treffer-schliessen").addEventListener("click", closeFilteredTabs);
    document.getElementById("offen-tag-speichern").addEventListener("click", saveTabsUnderTagAndClose);
    fillTagSuggestions();
    document.getElementById("offen-doppelte-schliessen").addEventListener("click", closeDuplicateTabs);
    document.getElementById("offen-auswahl-schliessen").addEventListener("click", () => {
        const checkedBoxes = Array.from(document.querySelectorAll("#offen-liste input[type=checkbox]:checked"));
        closeTabsSafely(checkedBoxes.map((checkbox) => checkbox.tabId).filter((tabId) => tabId !== undefined));
    });

    document.getElementById("einstellungen-formular").addEventListener("submit", saveSettingsForm);
    document.getElementById("knopf-export").addEventListener("click", exportAsJson);
    document.getElementById("knopf-export-html").addEventListener("click", exportLatestAsBookmarks);
    document.getElementById("import-datei").addEventListener("change", importFromFile);

    document.getElementById("knopf-seiten-lesen").addEventListener("click", async () => {
        showMessage("Lese offene Seiten …");
        const capturedCount = await browser.runtime.sendMessage({ type: "capture-all-pages" });
        pageState.searchCache = null;
        showMessage(capturedCount + " Seiten neu gelesen.");
        await loadSettingsForm();
    });

    document.getElementById("knopf-ausduennen").addEventListener("click", async () => {
        const deletedCount = await browser.runtime.sendMessage({ type: "thin-out-now" });
        showMessage(deletedCount + " alte automatische Schnappschüsse entfernt.");
        await loadSettingsForm();
    });

    // Beim Zurueckkehren auf die Seite frische Daten zeigen.
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            return;
        }

        pageState.searchCache = null;

        if (pageState.currentView === "verlauf") {
            refreshTimeline();
        } else if (pageState.currentView === "offen") {
            renderOpenTabs();
        } else if (pageState.currentView === "suche") {
            runSearch();
        }
    });

    // Aufruf aus dem Popup: manager.html#suche=... (auch wenn die Seite schon offen ist)
    window.addEventListener("hashchange", applySearchFromHash);

    refreshTimeline().then(applySearchFromHash);
}

/**
 * Uebernimmt einen Suchbegriff aus der Adresse (#suche=...).
 */
function applySearchFromHash() {
    if (location.hash === "#einstellungen") {
        history.replaceState(null, "", location.pathname);
        switchView("einstellungen");
        return;
    }

    const hashMatch = location.hash.match(/^#suche=(.*)$/);

    if (!hashMatch) {
        return;
    }

    document.getElementById("suchfeld").value = decodeURIComponent(hashMatch[1]);
    history.replaceState(null, "", location.pathname);
    pageState.searchCache = null;
    runSearch();
}

wireUpPage();
