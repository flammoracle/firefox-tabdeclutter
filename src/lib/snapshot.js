// =====================================================================
//  Tab-Archiv - Schnappschuss erstellen, vergleichen, wiederherstellen
// =====================================================================

"use strict";

const TabArchivSnapshot = (() => {

    // Adressen, die Firefox einer Erweiterung nicht zum Oeffnen erlaubt.
    const BLOCKED_URL_PREFIXES = ["about:", "chrome:", "file:", "javascript:", "data:", "view-source:", "resource:", "moz-extension:"];

    // Neue Tab-Seiten und leere Tabs zaehlen nicht als Inhalt.
    const IGNORED_URLS = new Set(["about:newtab", "about:home", "about:blank", "about:privatebrowsing"]);

    // Favicons als data:-Adresse koennen sehr gross sein, nur kleine merken.
    const MAX_FAVICON_LENGTH = 4096;

    // ------ Erfassen

    /**
     * Liest alle normalen Fenster mit ihren Tabs ein und baut daraus einen
     * Schnappschuss (noch ohne Id). Private Fenster werden nur mitgenommen,
     * wenn includePrivate gesetzt ist.
     */
    async function captureCurrentState(includePrivate) {
        const allWindows = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });

        const windowEntries = [];
        let tabCount = 0;

        for (const browserWindow of allWindows) {
            if (browserWindow.incognito && !includePrivate) {
                continue;
            }

            const tabEntries = [];

            for (const tab of browserWindow.tabs) {
                if (!tab.url || IGNORED_URLS.has(tab.url)) {
                    continue;
                }

                tabEntries.push(describeTab(tab));
            }

            if (tabEntries.length === 0) {
                continue;
            }

            tabCount += tabEntries.length;

            windowEntries.push({
                focused: browserWindow.focused,
                incognito: browserWindow.incognito,
                tabs: tabEntries
            });
        }

        return {
            time: Date.now(),
            lastSeen: Date.now(),
            windowCount: windowEntries.length,
            tabCount: tabCount,
            windows: windowEntries,
            fingerprint: buildFingerprint(windowEntries),
            label: "",
            note: "",
            pinnedByUser: false
        };
    }

    /**
     * Uebernimmt die Felder eines Tabs, die fuer Suche und
     * Wiederherstellung gebraucht werden.
     */
    function describeTab(tab) {
        let favIconUrl = tab.favIconUrl || "";

        if (favIconUrl.length > MAX_FAVICON_LENGTH) {
            favIconUrl = "";
        }

        return {
            url: tab.url,
            title: tab.title || tab.url,
            pinned: tab.pinned,
            favIconUrl: favIconUrl,
            lastAccessed: tab.lastAccessed || 0
        };
    }

    /**
     * Fingerabdruck aus Fenstern und Adressen in ihrer Reihenfolge. Gleicher
     * Fingerabdruck heisst: nichts Wesentliches hat sich geaendert.
     */
    function buildFingerprint(windowEntries) {
        const text = windowEntries
            .map((windowEntry) => windowEntry.tabs.map((tab) => tab.url).join("\n"))
            .join("\n---\n");

        return hashText(text);
    }

    /**
     * Einfacher 53-Bit-Hash (cyrb53), reicht fuer den Vergleich.
     */
    function hashText(text) {
        let hashA = 0xdeadbeef;
        let hashB = 0x41c6ce57;

        for (let i = 0; i < text.length; i++) {
            const charCode = text.charCodeAt(i);
            hashA = Math.imul(hashA ^ charCode, 2654435761);
            hashB = Math.imul(hashB ^ charCode, 1597334677);
        }

        hashA = Math.imul(hashA ^ (hashA >>> 16), 2246822507) ^ Math.imul(hashB ^ (hashB >>> 13), 3266489909);
        hashB = Math.imul(hashB ^ (hashB >>> 16), 2246822507) ^ Math.imul(hashA ^ (hashA >>> 13), 3266489909);

        return (4294967296 * (2097151 & hashB) + (hashA >>> 0)).toString(36);
    }

    // ------ Vergleichen

    /**
     * Sammelt alle Adressen eines Schnappschusses.
     * @returns {Map<string, object>} Adresse -> Tab-Eintrag
     */
    function collectUrls(snapshot) {
        const urlMap = new Map();

        if (!snapshot || !snapshot.windows) {
            return urlMap;
        }

        for (const windowEntry of snapshot.windows) {
            for (const tab of windowEntry.tabs) {
                if (!urlMap.has(tab.url)) {
                    urlMap.set(tab.url, tab);
                }
            }
        }

        return urlMap;
    }

    /**
     * Vergleicht zwei Schnappschuesse: welche Adressen sind neu, welche weg.
     */
    function compareSnapshots(olderSnapshot, newerSnapshot) {
        const olderUrls = collectUrls(olderSnapshot);
        const newerUrls = collectUrls(newerSnapshot);

        const addedTabs = [];
        const removedTabs = [];

        for (const [url, tab] of newerUrls) {
            if (!olderUrls.has(url)) {
                addedTabs.push(tab);
            }
        }

        for (const [url, tab] of olderUrls) {
            if (!newerUrls.has(url)) {
                removedTabs.push(tab);
            }
        }

        return { addedTabs: addedTabs, removedTabs: removedTabs };
    }

    // ------ Wiederherstellen

    function canBeOpened(url) {
        for (const prefix of BLOCKED_URL_PREFIXES) {
            if (url.startsWith(prefix)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Oeffnet die uebergebenen Tabs in einem neuen Fenster. Nur der erste
     * Tab wird sofort geladen, alle anderen bleiben "schlafend" (discarded),
     * bis man sie anklickt - so friert Firefox bei 300 Tabs nicht ein.
     * @returns {Promise<{opened:number, skipped:string[]}>}
     */
    async function restoreTabsInNewWindow(tabEntries) {
        const openableTabs = tabEntries.filter((tab) => canBeOpened(tab.url));
        const skippedUrls = tabEntries.filter((tab) => !canBeOpened(tab.url)).map((tab) => tab.url);

        if (openableTabs.length === 0) {
            return { opened: 0, skipped: skippedUrls };
        }

        const newWindow = await browser.windows.create({ url: openableTabs[0].url });

        if (openableTabs[0].pinned) {
            await browser.tabs.update(newWindow.tabs[0].id, { pinned: true });
        }

        for (let i = 1; i < openableTabs.length; i++) {
            const tab = openableTabs[i];
            await openTabInWindow(tab, newWindow.id);
        }

        return { opened: openableTabs.length, skipped: skippedUrls };
    }

    /**
     * Oeffnet die Tabs im aktuellen Fenster (fuer einzelne Tabs).
     */
    async function restoreTabsInCurrentWindow(tabEntries) {
        const currentWindow = await browser.windows.getLastFocused({ windowTypes: ["normal"] });
        const skippedUrls = [];
        let openedCount = 0;

        for (const tab of tabEntries) {
            if (!canBeOpened(tab.url)) {
                skippedUrls.push(tab.url);
                continue;
            }

            await openTabInWindow(tab, currentWindow.id);
            openedCount += 1;
        }

        return { opened: openedCount, skipped: skippedUrls };
    }

    /**
     * Legt einen Tab schlafend an. Angeheftete Tabs duerfen nicht
     * schlafend sein, die werden normal geladen.
     */
    async function openTabInWindow(tab, windowId) {
        const createOptions = {
            url: tab.url,
            windowId: windowId,
            active: false
        };

        if (tab.pinned) {
            createOptions.pinned = true;
        } else {
            createOptions.discarded = true;
            createOptions.title = tab.title;
        }

        try {
            await browser.tabs.create(createOptions);
        } catch (ex) {
            // Manche Adressen mag Firefox schlafend nicht anlegen - dann normal.
            delete createOptions.discarded;
            delete createOptions.title;
            await browser.tabs.create(createOptions);
        }
    }

    /**
     * Stellt einen ganzen Schnappschuss wieder her: jedes gespeicherte
     * Fenster wird ein neues Fenster.
     */
    async function restoreSnapshot(snapshot) {
        let openedCount = 0;
        const skippedUrls = [];

        for (const windowEntry of snapshot.windows) {
            const result = await restoreTabsInNewWindow(windowEntry.tabs);
            openedCount += result.opened;
            skippedUrls.push(...result.skipped);
        }

        return { opened: openedCount, skipped: skippedUrls };
    }

    return {
        captureCurrentState,
        buildFingerprint,
        compareSnapshots,
        collectUrls,
        canBeOpened,
        restoreSnapshot,
        restoreTabsInNewWindow,
        restoreTabsInCurrentWindow
    };
})();
