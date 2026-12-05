// =====================================================================
//  Tab-Archiv - Popup in der Symbolleiste
// =====================================================================

"use strict";

/**
 * Oeffnet die Verwaltungsseite (oder wechselt zu ihr, falls schon offen).
 */
async function openManager(hash) {
    const managerUrl = browser.runtime.getURL("manager.html");
    const existingTabs = await browser.tabs.query({ url: managerUrl + "*" });

    if (existingTabs.length > 0) {
        await browser.tabs.update(existingTabs[0].id, { active: true, url: managerUrl + (hash || "") });
        await browser.windows.update(existingTabs[0].windowId, { focused: true });
    } else {
        await browser.tabs.create({ url: managerUrl + (hash || "") });
    }

    window.close();
}

async function showLatestState() {
    const latestSnapshot = await TabArchivDb.getLatestSnapshot();
    const stateBox = document.getElementById("stand");

    if (!latestSnapshot) {
        stateBox.textContent = "Noch kein Schnappschuss.";
        return;
    }

    const changedAt = new Date(latestSnapshot.time).toLocaleString("de-DE");
    const checkedAt = new Date(latestSnapshot.lastSeen || latestSnapshot.time).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

    stateBox.textContent = "Letzte Änderung gesichert " + changedAt + " (" + latestSnapshot.tabCount
        + " Tabs), zuletzt geprüft " + checkedAt + ".";
}

document.getElementById("suche").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") {
        return;
    }

    const queryText = event.target.value.trim();

    if (queryText !== "") {
        openManager("#suche=" + encodeURIComponent(queryText));
    }
});

document.getElementById("schnappschuss").addEventListener("click", async () => {
    const result = await browser.runtime.sendMessage({ type: "snapshot-now" });
    const stateBox = document.getElementById("stand");

    if (result.created) {
        stateBox.textContent = "Gespeichert: +" + result.addedCount + " neu, −" + result.removedCount + " geschlossen.";
    } else {
        stateBox.textContent = "Keine Änderung seit dem letzten Schnappschuss, der ist jetzt markiert.";
    }
});

document.getElementById("verwaltung").addEventListener("click", () => {
    openManager("");
});

showLatestState();
