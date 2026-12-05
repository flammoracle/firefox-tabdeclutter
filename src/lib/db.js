// =====================================================================
//  Tab-Archiv - Datenhaltung in IndexedDB
//
//  Drei Speicher:
//    snapshots : ein Eintrag pro Schnappschuss (Fenster mit ihren Tabs)
//    urls      : jede jemals gesehene Adresse einmal, mit erstem und
//                letztem Auftreten - Grundlage der schnellen Suche
//    pages     : gelesener Seitentext je Adresse (nur wenn eingeschaltet)
//
//  Die Datei wird sowohl im Hintergrundskript als auch auf der
//  Verwaltungsseite geladen. Beide sprechen dieselbe Datenbank an.
// =====================================================================

"use strict";

const TabArchivDb = (() => {

    const DATABASE_NAME = "tab-archiv";
    const DATABASE_VERSION = 1;

    let openDatabasePromise = null;

    // ------ Verbindung

    /**
     * Oeffnet die Datenbank (einmalig) und legt beim ersten Mal die
     * Speicher und Indizes an.
     * @returns {Promise<IDBDatabase>}
     */
    function openDatabase() {
        if (openDatabasePromise !== null) {
            return openDatabasePromise;
        }

        openDatabasePromise = new Promise((resolve, reject) => {
            const openRequest = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

            openRequest.onupgradeneeded = () => {
                const database = openRequest.result;

                if (!database.objectStoreNames.contains("snapshots")) {
                    const snapshotStore = database.createObjectStore("snapshots", { keyPath: "id", autoIncrement: true });
                    snapshotStore.createIndex("time", "time");
                }

                if (!database.objectStoreNames.contains("urls")) {
                    const urlStore = database.createObjectStore("urls", { keyPath: "url" });
                    urlStore.createIndex("lastSeen", "lastSeen");
                }

                if (!database.objectStoreNames.contains("pages")) {
                    database.createObjectStore("pages", { keyPath: "url" });
                }
            };

            openRequest.onsuccess = () => {
                resolve(openRequest.result);
            };

            openRequest.onerror = () => {
                reject(openRequest.error);
            };
        });

        return openDatabasePromise;
    }

    /**
     * Wandelt eine IDBRequest in ein Promise um.
     */
    function requestToPromise(request) {
        return new Promise((resolve, reject) => {
            request.onsuccess = () => {
                resolve(request.result);
            };
            request.onerror = () => {
                reject(request.error);
            };
        });
    }

    /**
     * Wartet, bis eine Transaktion abgeschlossen ist.
     */
    function transactionDone(transaction) {
        return new Promise((resolve, reject) => {
            transaction.oncomplete = () => {
                resolve();
            };
            transaction.onerror = () => {
                reject(transaction.error);
            };
            transaction.onabort = () => {
                reject(transaction.error);
            };
        });
    }

    // ------ Schnappschuesse

    /**
     * Speichert einen neuen Schnappschuss und aktualisiert dabei den
     * Adress-Speicher (erstes/letztes Auftreten) in derselben Transaktion.
     * @returns {Promise<number>} die neue Schnappschuss-Id
     */
    async function addSnapshot(snapshot) {
        const database = await openDatabase();
        const transaction = database.transaction(["snapshots", "urls"], "readwrite");
        const snapshotStore = transaction.objectStore("snapshots");
        const urlStore = transaction.objectStore("urls");

        const newId = await requestToPromise(snapshotStore.add(snapshot));

        const seenUrls = new Set();

        for (const windowEntry of snapshot.windows) {
            for (const tab of windowEntry.tabs) {
                if (seenUrls.has(tab.url)) {
                    continue;
                }
                seenUrls.add(tab.url);

                const existingEntry = await requestToPromise(urlStore.get(tab.url));

                const tagNames = snapshot.kind === "tag" && snapshot.label ? [snapshot.label] : [];

                if (existingEntry === undefined) {
                    urlStore.put({
                        tags: tagNames,
                        url: tab.url,
                        title: tab.title,
                        favIconUrl: tab.favIconUrl || "",
                        firstSeen: snapshot.time,
                        lastSeen: snapshot.time,
                        snapshotCount: 1,
                        lastSnapshotId: newId
                    });
                } else {
                    existingEntry.title = tab.title || existingEntry.title;
                    existingEntry.favIconUrl = tab.favIconUrl || existingEntry.favIconUrl;
                    existingEntry.lastSeen = snapshot.time;
                    existingEntry.snapshotCount += 1;
                    existingEntry.lastSnapshotId = newId;
                    existingEntry.tags = Array.from(new Set((existingEntry.tags || []).concat(tagNames)));
                    urlStore.put(existingEntry);
                }
            }
        }

        await transactionDone(transaction);
        return newId;
    }

    /**
     * Aendert Felder eines vorhandenen Schnappschusses (z. B. Notiz,
     * Bezeichnung, lastSeen).
     */
    async function updateSnapshot(snapshotId, changes) {
        const database = await openDatabase();
        const transaction = database.transaction("snapshots", "readwrite");
        const snapshotStore = transaction.objectStore("snapshots");

        const snapshot = await requestToPromise(snapshotStore.get(snapshotId));

        if (snapshot === undefined) {
            return null;
        }

        Object.assign(snapshot, changes);

        // Jede echte Aenderung merken, damit die Desktop-App sie neu bekommt.
        const onlyStoreReceipt = Object.keys(changes).every((key) => key === "desktopStoredAt");

        if (!onlyStoreReceipt) {
            snapshot.changedAt = Date.now();
        }

        snapshotStore.put(snapshot);

        await transactionDone(transaction);
        return snapshot;
    }

    async function getSnapshot(snapshotId) {
        const database = await openDatabase();
        const transaction = database.transaction("snapshots", "readonly");
        return requestToPromise(transaction.objectStore("snapshots").get(snapshotId));
    }

    /**
     * Liefert den juengsten normalen Schnappschuss oder null. Unter einem
     * Tag gespeicherte Tabs sind kein Gesamtstand und zaehlen hier nicht.
     */
    async function getLatestSnapshot() {
        const database = await openDatabase();
        const transaction = database.transaction("snapshots", "readonly");
        const timeIndex = transaction.objectStore("snapshots").index("time");

        return new Promise((resolve, reject) => {
            const cursorRequest = timeIndex.openCursor(null, "prev");

            cursorRequest.onsuccess = () => {
                const cursor = cursorRequest.result;

                if (cursor === null) {
                    resolve(null);
                    return;
                }

                if (cursor.value.kind === "tag") {
                    cursor.continue();
                    return;
                }

                resolve(cursor.value);
            };
            cursorRequest.onerror = () => {
                reject(cursorRequest.error);
            };
        });
    }

    /**
     * Liefert alle Schnappschuesse, neueste zuerst. Mit summaryOnly
     * werden die Tab-Listen weggelassen (fuer die Zeitleiste).
     */
    async function listSnapshots(summaryOnly) {
        const database = await openDatabase();
        const transaction = database.transaction("snapshots", "readonly");
        const allSnapshots = await requestToPromise(transaction.objectStore("snapshots").getAll());

        allSnapshots.sort((left, right) => right.time - left.time);

        if (!summaryOnly) {
            return allSnapshots;
        }

        return allSnapshots.map((snapshot) => {
            const summary = Object.assign({}, snapshot);
            delete summary.windows;
            return summary;
        });
    }

    async function deleteSnapshot(snapshotId) {
        const database = await openDatabase();
        const transaction = database.transaction("snapshots", "readwrite");
        transaction.objectStore("snapshots").delete(snapshotId);
        await transactionDone(transaction);
    }

    // ------ Adressen

    async function listUrls() {
        const database = await openDatabase();
        const transaction = database.transaction("urls", "readonly");
        return requestToPromise(transaction.objectStore("urls").getAll());
    }

    // ------ Seitentext

    async function putPageText(pageEntry) {
        const database = await openDatabase();
        const transaction = database.transaction("pages", "readwrite");
        transaction.objectStore("pages").put(pageEntry);
        await transactionDone(transaction);
    }

    async function getPageText(url) {
        const database = await openDatabase();
        const transaction = database.transaction("pages", "readonly");
        return requestToPromise(transaction.objectStore("pages").get(url));
    }

    async function listPages() {
        const database = await openDatabase();
        const transaction = database.transaction("pages", "readonly");
        return requestToPromise(transaction.objectStore("pages").getAll());
    }

    // ------ Export / Import / Statistik

    /**
     * Gibt den kompletten Datenbestand als einfaches Objekt zurueck.
     */
    async function exportAll() {
        const database = await openDatabase();
        const transaction = database.transaction(["snapshots", "urls", "pages"], "readonly");

        const snapshots = await requestToPromise(transaction.objectStore("snapshots").getAll());
        const urls = await requestToPromise(transaction.objectStore("urls").getAll());
        const pages = await requestToPromise(transaction.objectStore("pages").getAll());

        return {
            format: "tab-archiv",
            formatVersion: 1,
            exportedAt: Date.now(),
            snapshots: snapshots,
            urls: urls,
            pages: pages
        };
    }

    /**
     * Fuehrt einen Export in die vorhandene Datenbank ein. Schnappschuesse
     * mit gleicher Zeit und gleichem Fingerabdruck werden uebersprungen,
     * damit ein doppelter Import nichts verdoppelt.
     * @returns {Promise<{importedSnapshots:number, skippedSnapshots:number}>}
     */
    async function importAll(exportData) {
        if (!exportData || exportData.format !== "tab-archiv") {
            throw new Error("Die Datei ist kein Tab-Archiv-Export.");
        }

        const existingSnapshots = await listSnapshots(true);
        const existingKeys = new Set(existingSnapshots.map((snapshot) => snapshot.time + "|" + snapshot.fingerprint));

        let importedSnapshots = 0;
        let skippedSnapshots = 0;

        const sortedSnapshots = (exportData.snapshots || []).slice().sort((left, right) => left.time - right.time);

        for (const snapshot of sortedSnapshots) {
            const key = snapshot.time + "|" + snapshot.fingerprint;

            if (existingKeys.has(key)) {
                skippedSnapshots += 1;
                continue;
            }

            const copy = Object.assign({}, snapshot);
            delete copy.id;
            copy.imported = true;

            await addSnapshot(copy);
            existingKeys.add(key);
            importedSnapshots += 1;
        }

        for (const pageEntry of exportData.pages || []) {
            const existingPage = await getPageText(pageEntry.url);

            if (existingPage === undefined || existingPage.capturedAt < pageEntry.capturedAt) {
                await putPageText(pageEntry);
            }
        }

        return { importedSnapshots: importedSnapshots, skippedSnapshots: skippedSnapshots };
    }

    /**
     * Zaehlt die Eintraege je Speicher.
     */
    async function countAll() {
        const database = await openDatabase();
        const transaction = database.transaction(["snapshots", "urls", "pages"], "readonly");

        return {
            snapshots: await requestToPromise(transaction.objectStore("snapshots").count()),
            urls: await requestToPromise(transaction.objectStore("urls").count()),
            pages: await requestToPromise(transaction.objectStore("pages").count())
        };
    }

    return {
        addSnapshot,
        updateSnapshot,
        getSnapshot,
        getLatestSnapshot,
        listSnapshots,
        deleteSnapshot,
        listUrls,
        putPageText,
        getPageText,
        listPages,
        exportAll,
        importAll,
        countAll
    };
})();
