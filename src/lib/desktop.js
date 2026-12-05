// =====================================================================
//  Tab-Archiv - Verbindung zur C#-Desktop-App (Native Messaging)
//
//  Firefox startet TabArchiv.exe selbst, sobald die Erweiterung sich
//  verbindet. Jeder Schnappschuss und jeder gelesene Seitentext wird
//  dorthin geschickt und im Datenordner abgelegt. Was nicht ankam (App
//  nicht installiert, Fehler), wird beim naechsten Verbinden nachgeholt.
//
//  Die App kann umgekehrt "restore" schicken: dann oeffnet die
//  Erweiterung die Tabs (schlafend) in einem neuen Fenster.
// =====================================================================

"use strict";

const TabArchivDesktop = (() => {

    const HOST_NAME = "tab_archiv";

    let nativePort = null;
    let connectionState = { connected: false, lastError: "", hostVersion: "", dataFolder: "" };
    let syncRunning = false;

    // ------ Verbindung

    /**
     * Baut die Verbindung auf, falls noch keine besteht.
     * @returns {object|null} der Port oder null, wenn die App fehlt
     */
    function ensurePort() {
        if (nativePort !== null) {
            return nativePort;
        }

        try {
            nativePort = browser.runtime.connectNative(HOST_NAME);
        } catch (ex) {
            connectionState.connected = false;
            connectionState.lastError = ex.message;
            return null;
        }

        nativePort.onMessage.addListener(handleHostMessage);

        nativePort.onDisconnect.addListener((port) => {
            connectionState.connected = false;
            connectionState.lastError = port.error ? port.error.message : "Verbindung beendet";
            nativePort = null;
        });

        nativePort.postMessage({ type: "hello", extensionVersion: browser.runtime.getManifest().version });
        return nativePort;
    }

    function disconnect() {
        if (nativePort !== null) {
            nativePort.disconnect();
            nativePort = null;
        }
        connectionState.connected = false;
    }

    /**
     * Nachrichten der App verarbeiten.
     */
    async function handleHostMessage(message) {
        if (message.type === "hello") {
            connectionState.connected = true;
            connectionState.lastError = "";
            connectionState.hostVersion = message.hostVersion || "";
            connectionState.dataFolder = message.dataFolder || "";
            return;
        }

        if (message.type === "stored") {
            await markStored(message);
            return;
        }

        if (message.type === "error") {
            connectionState.lastError = message.message || "Fehler in der Desktop-App";
            return;
        }

        if (message.type === "restore") {
            await restoreFromHost(message);
        }
    }

    // ------ Senden und Quittungen

    /**
     * Die App bestaetigt jede abgelegte Datei; erst dann gilt sie als
     * uebertragen.
     */
    async function markStored(message) {
        if (message.kind === "snapshot") {
            await TabArchivDb.updateSnapshot(message.snapshotId, { desktopStoredAt: Date.now() });
        } else if (message.kind === "page") {
            const pageEntry = await TabArchivDb.getPageText(message.url);

            if (pageEntry !== undefined && pageEntry.capturedAt === message.capturedAt) {
                pageEntry.desktopStoredAt = Date.now();
                await TabArchivDb.putPageText(pageEntry);
            }
        }
    }

    /**
     * Schickt einen Schnappschuss (komplett) an die App.
     */
    function sendSnapshot(snapshot) {
        const port = ensurePort();

        if (port === null) {
            return false;
        }

        port.postMessage({ type: "snapshot", snapshot: snapshot });
        return true;
    }

    function sendPage(pageEntry) {
        const port = ensurePort();

        if (port === null) {
            return false;
        }

        const pageCopy = Object.assign({}, pageEntry);
        delete pageCopy.normalizedText;
        delete pageCopy.desktopStoredAt;

        port.postMessage({ type: "page", page: pageCopy });
        return true;
    }

    /**
     * Schickt alles, was die App noch nicht bestaetigt hat. Geaenderte
     * Schnappschuesse (Notiz, "unveraendert bis") werden erneut geschickt,
     * die App ueberschreibt dann ihre Datei.
     */
    async function syncPending() {
        const settings = await TabArchivSettings.load();

        if (!settings.useDesktopApp || syncRunning) {
            return 0;
        }

        syncRunning = true;
        let sentCount = 0;

        try {
            const allSnapshots = await TabArchivDb.listSnapshots(false);

            for (const snapshot of allSnapshots) {
                const changedAfterStore = (snapshot.changedAt || 0) > (snapshot.desktopStoredAt || 0);

                if (snapshot.desktopStoredAt && !changedAfterStore) {
                    continue;
                }

                if (!sendSnapshot(snapshot)) {
                    return sentCount;
                }
                sentCount += 1;
            }

            const allPages = await TabArchivDb.listPages();

            for (const pageEntry of allPages) {
                if (pageEntry.desktopStoredAt) {
                    continue;
                }

                if (!sendPage(pageEntry)) {
                    return sentCount;
                }
                sentCount += 1;
            }
        } finally {
            syncRunning = false;
        }

        return sentCount;
    }

    // ------ Wiederherstellen auf Wunsch der App

    async function restoreFromHost(message) {
        let openedCount = 0;

        for (const windowEntry of message.windows || []) {
            const result = await TabArchivSnapshot.restoreTabsInNewWindow(windowEntry.tabs || []);
            openedCount += result.opened;
        }

        if (nativePort !== null) {
            nativePort.postMessage({ type: "restored", requestId: message.requestId, opened: openedCount });
        }
    }

    function getState() {
        return Object.assign({}, connectionState);
    }

    return { ensurePort, disconnect, sendSnapshot, sendPage, syncPending, getState };
})();
