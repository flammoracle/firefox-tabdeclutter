// =====================================================================
//  Tab-Archiv - Hintergrundskript
//
//  Legt Schnappschuesse an (im Takt, nach Aenderungen, per Klick),
//  liest bei Bedarf Seitentext und duennt alte Schnappschuesse aus.
// =====================================================================

"use strict";

const ALARM_AUTO_SNAPSHOT = "auto-schnappschuss";
const ALARM_CHANGE_SNAPSHOT = "aenderungs-schnappschuss";
const ALARM_THIN_OUT = "ausduennen";
const ALARM_DESKTOP_SYNC = "desktop-abgleich";

const REASON_MANUAL = "manuell";
const REASON_INTERVAL = "takt";
const REASON_CHANGE = "aenderung";
const REASON_START = "start";

// ------ Schnappschuss anlegen

/**
 * Nimmt den aktuellen Zustand auf. Ist er gleich dem letzten
 * Schnappschuss, wird nur dessen "zuletzt gesehen" verlaengert.
 * @returns {Promise<{snapshotId:number, created:boolean, addedCount:number, removedCount:number}>}
 */
async function takeSnapshot(reason) {
    const settings = await TabArchivSettings.load();
    const currentState = await TabArchivSnapshot.captureCurrentState(settings.includePrivate);
    const latestSnapshot = await TabArchivDb.getLatestSnapshot();

    if (currentState.tabCount === 0) {
        return { snapshotId: latestSnapshot ? latestSnapshot.id : 0, created: false, addedCount: 0, removedCount: 0 };
    }

    if (latestSnapshot !== null && latestSnapshot.fingerprint === currentState.fingerprint) {
        const changes = { lastSeen: currentState.time };

        if (reason === REASON_MANUAL) {
            changes.pinnedByUser = true;
        }

        const updatedSnapshot = await TabArchivDb.updateSnapshot(latestSnapshot.id, changes);

        if (settings.useDesktopApp && updatedSnapshot !== null) {
            TabArchivDesktop.sendSnapshot(updatedSnapshot);
        }

        return { snapshotId: latestSnapshot.id, created: false, addedCount: 0, removedCount: 0 };
    }

    const difference = TabArchivSnapshot.compareSnapshots(latestSnapshot, currentState);

    currentState.reason = reason;
    currentState.addedCount = difference.addedTabs.length;
    currentState.removedCount = difference.removedTabs.length;
    currentState.pinnedByUser = reason === REASON_MANUAL;

    const newId = await TabArchivDb.addSnapshot(currentState);

    if (settings.useDesktopApp) {
        currentState.id = newId;
        TabArchivDesktop.sendSnapshot(currentState);
    }

    return {
        snapshotId: newId,
        created: true,
        addedCount: currentState.addedCount,
        removedCount: currentState.removedCount
    };
}

// ------ Unter Tag speichern

/**
 * Speichert die angegebenen Tabs als eigenen Schnappschuss mit dem Tag
 * als Bezeichnung. Er ist markiert (wird nie ausgeduennt) und zaehlt
 * nicht als Gesamtstand fuer den Vergleich.
 * @returns {Promise<number>} Id des Tag-Schnappschusses
 */
async function saveTabsUnderTag(tagName, tabIds) {
    const settings = await TabArchivSettings.load();
    const wantedIds = new Set(tabIds);
    const allWindows = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });
    const windowEntries = [];
    let tabCount = 0;

    for (const browserWindow of allWindows) {
        const tabEntries = browserWindow.tabs
            .filter((tab) => wantedIds.has(tab.id))
            .map((tab) => ({
                url: tab.url,
                title: tab.title || tab.url,
                pinned: false,
                favIconUrl: (tab.favIconUrl || "").length > 4096 ? "" : (tab.favIconUrl || ""),
                lastAccessed: tab.lastAccessed || 0
            }));

        if (tabEntries.length === 0) {
            continue;
        }

        tabCount += tabEntries.length;
        windowEntries.push({ focused: false, incognito: browserWindow.incognito, tabs: tabEntries });
    }

    if (tabCount === 0) {
        return 0;
    }

    const tagSnapshot = {
        time: Date.now(),
        lastSeen: Date.now(),
        windowCount: windowEntries.length,
        tabCount: tabCount,
        windows: windowEntries,
        fingerprint: TabArchivSnapshot.buildFingerprint(windowEntries) + "-tag",
        label: tagName,
        note: "",
        pinnedByUser: true,
        kind: "tag",
        reason: "tag",
        addedCount: 0,
        removedCount: 0
    };

    const newId = await TabArchivDb.addSnapshot(tagSnapshot);

    if (settings.useDesktopApp) {
        tagSnapshot.id = newId;
        TabArchivDesktop.sendSnapshot(tagSnapshot);
    }

    return newId;
}

// ------ Ausduennen

/**
 * Automatische Schnappschuesse, die aelter als die eingestellte Zahl an
 * Tagen sind, werden auf einen pro Tag reduziert (der letzte des Tages
 * bleibt). Schnappschuesse mit Notiz, Bezeichnung oder per Hand angelegte
 * bleiben immer. Der Adress-Speicher fuer die Suche bleibt vollstaendig.
 */
async function thinOutOldSnapshots() {
    const settings = await TabArchivSettings.load();

    if (!settings.thinOutAfterDays || settings.thinOutAfterDays <= 0) {
        return 0;
    }

    const limitTime = Date.now() - settings.thinOutAfterDays * 24 * 60 * 60 * 1000;
    const allSnapshots = await TabArchivDb.listSnapshots(true);
    const keptDays = new Set();
    let deletedCount = 0;

    // Liste ist neueste zuerst - der erste Treffer je Tag ist der letzte des Tages.
    for (const snapshot of allSnapshots) {
        if (snapshot.time >= limitTime) {
            continue;
        }

        const dayKey = new Date(snapshot.time).toDateString();
        const isProtected = snapshot.pinnedByUser || snapshot.label || snapshot.note;

        if (isProtected) {
            keptDays.add(dayKey);
            continue;
        }

        if (!keptDays.has(dayKey)) {
            keptDays.add(dayKey);
            continue;
        }

        await TabArchivDb.deleteSnapshot(snapshot.id);
        deletedCount += 1;
    }

    return deletedCount;
}

// ------ Zeitgeber

async function scheduleAlarms() {
    const settings = await TabArchivSettings.load();

    await browser.alarms.clear(ALARM_AUTO_SNAPSHOT);

    if (settings.autoIntervalMinutes > 0) {
        browser.alarms.create(ALARM_AUTO_SNAPSHOT, {
            periodInMinutes: settings.autoIntervalMinutes
        });
    }

    browser.alarms.create(ALARM_THIN_OUT, {
        delayInMinutes: 5,
        periodInMinutes: 24 * 60
    });

    // Was die Desktop-App verpasst hat, regelmaessig nachschicken.
    browser.alarms.create(ALARM_DESKTOP_SYNC, {
        delayInMinutes: 1,
        periodInMinutes: 10
    });

    if (!settings.useDesktopApp) {
        TabArchivDesktop.disconnect();
    }
}

/**
 * Nach einer Tab-Aenderung den Aenderungs-Schnappschuss (neu) ansetzen.
 * Jede weitere Aenderung schiebt ihn nach hinten, so entsteht beim
 * Aufraeumen von 50 Tabs nur ein einziger Schnappschuss.
 */
async function scheduleChangeSnapshot() {
    const settings = await TabArchivSettings.load();

    if (!settings.snapshotOnChange) {
        return;
    }

    browser.alarms.create(ALARM_CHANGE_SNAPSHOT, {
        delayInMinutes: Math.max(settings.changeDelaySeconds, 30) / 60
    });
}

browser.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === ALARM_AUTO_SNAPSHOT) {
        await takeSnapshot(REASON_INTERVAL);
    } else if (alarm.name === ALARM_CHANGE_SNAPSHOT) {
        await takeSnapshot(REASON_CHANGE);
    } else if (alarm.name === ALARM_THIN_OUT) {
        await thinOutOldSnapshots();
    } else if (alarm.name === ALARM_DESKTOP_SYNC) {
        await TabArchivDesktop.syncPending();
    }
});

// ------ Tab-Ereignisse

browser.tabs.onCreated.addListener(() => {
    scheduleChangeSnapshot();
});

browser.tabs.onRemoved.addListener((tabId, removeInfo) => {
    // Beim Schliessen ganz Firefox nichts tun, sonst entsteht ein leerer Stand.
    if (removeInfo.isWindowClosing) {
        return;
    }
    scheduleChangeSnapshot();
});

browser.tabs.onAttached.addListener(() => {
    scheduleChangeSnapshot();
});

browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.url !== undefined) {
        scheduleChangeSnapshot();
    }

    if (changeInfo.status === "complete") {
        const settings = await TabArchivSettings.load();
        await TabArchivPageText.captureTab(tab, settings);
    }
}, { properties: ["url", "status"] });

// ------ Start und Installation

browser.runtime.onInstalled.addListener(async (details) => {
    await scheduleAlarms();
    await takeSnapshot(REASON_START);

    // Beim ersten Mal die Einstellungen zeigen (Seitentext einschalten usw.).
    if (details && details.reason === "install") {
        await browser.tabs.create({ url: browser.runtime.getURL("manager.html#einstellungen") });
    }
});

browser.runtime.onStartup.addListener(async () => {
    await scheduleAlarms();

    // Firefox stellt beim Start erst seine Sitzung wieder her - kurz warten.
    browser.alarms.create(ALARM_CHANGE_SNAPSHOT, { delayInMinutes: 1 });
});

browser.commands.onCommand.addListener(async (command) => {
    if (command === "schnappschuss-jetzt") {
        await takeSnapshot(REASON_MANUAL);
    }
});

// ------ Nachrichten von Popup und Verwaltungsseite

browser.runtime.onMessage.addListener((message) => {
    if (message.type === "snapshot-now") {
        return takeSnapshot(REASON_MANUAL);
    }

    if (message.type === "settings-changed") {
        return scheduleAlarms();
    }

    if (message.type === "thin-out-now") {
        return thinOutOldSnapshots();
    }

    if (message.type === "save-tag") {
        return saveTabsUnderTag(message.tag, message.tabIds);
    }

    if (message.type === "desktop-status") {
        return TabArchivDesktop.syncPending().then((sentCount) => {
            const state = TabArchivDesktop.getState();
            state.sentCount = sentCount;
            return state;
        });
    }

    if (message.type === "capture-all-pages") {
        return TabArchivSettings.load().then((settings) => TabArchivPageText.captureAllOpenTabs(settings));
    }

    return undefined;
});
