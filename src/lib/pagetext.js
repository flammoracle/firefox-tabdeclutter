// =====================================================================
//  Tab-Archiv - Einstellungen und Seitentext lesen
// =====================================================================

"use strict";

const TabArchivSettings = (() => {

    const DEFAULT_SETTINGS = {
        // Alle wie viele Minuten automatisch ein Schnappschuss entsteht.
        autoIntervalMinutes: 15,
        // Nach einer Aenderung an Tabs so viele Sekunden warten, dann sichern.
        changeDelaySeconds: 90,
        // Schnappschuesse auch bei Aenderungen anlegen (nicht nur im Takt).
        snapshotOnChange: true,
        // Private Fenster mitsichern.
        includePrivate: false,
        // Seitentext lesen und durchsuchbar machen (braucht Seitenzugriff).
        indexPageText: false,
        // Maximale Zeichen Seitentext je Adresse.
        maxPageTextLength: 30000,
        // Schnappschuesse und Seitentexte an die C#-Desktop-App schicken.
        useDesktopApp: true,
        // Automatische Schnappschuesse nach so vielen Tagen ausduennen
        // (einer pro Tag bleibt). 0 = nie ausduennen.
        thinOutAfterDays: 14
    };

    async function load() {
        const stored = await browser.storage.local.get("settings");
        return Object.assign({}, DEFAULT_SETTINGS, stored.settings || {});
    }

    async function save(settings) {
        await browser.storage.local.set({ settings: settings });
    }

    return { DEFAULT_SETTINGS, load, save };
})();


const TabArchivPageText = (() => {

    // Seiten, die juenger als das gelesen wurden, nicht noch einmal lesen.
    const REREAD_AFTER_MILLISECONDS = 12 * 60 * 60 * 1000;

    /**
     * Wird im Tab ausgefuehrt und liefert den sichtbaren Text der Seite.
     * Muss eigenstaendig sein, weil Firefox nur den Funktionstext uebertraegt.
     */
    function extractTextInPage(maxLength) {
        const descriptionElement = document.querySelector("meta[name='description']");
        const description = descriptionElement ? descriptionElement.getAttribute("content") || "" : "";
        const bodyText = document.body ? document.body.innerText || "" : "";
        const normalizedText = (description + "\n" + bodyText).replace(/\s+/g, " ").trim();

        return normalizedText.substring(0, maxLength);
    }

    async function hasPagePermission() {
        return browser.permissions.contains({ origins: ["<all_urls>"] });
    }

    /**
     * Liest den Text eines geladenen Tabs und speichert ihn, sofern das
     * Lesen eingeschaltet und erlaubt ist.
     */
    async function captureTab(tab, settings) {
        if (!settings.indexPageText) {
            return false;
        }

        if (!tab.url || !/^https?:/.test(tab.url) || tab.discarded || tab.incognito) {
            return false;
        }

        if (!(await hasPagePermission())) {
            return false;
        }

        const existingPage = await TabArchivDb.getPageText(tab.url);

        if (existingPage !== undefined && Date.now() - existingPage.capturedAt < REREAD_AFTER_MILLISECONDS) {
            return false;
        }

        try {
            const results = await browser.scripting.executeScript({
                target: { tabId: tab.id },
                func: extractTextInPage,
                args: [settings.maxPageTextLength]
            });

            const pageText = results && results[0] ? results[0].result : "";

            if (!pageText) {
                return false;
            }

            const pageEntry = {
                url: tab.url,
                title: tab.title || "",
                text: pageText,
                capturedAt: Date.now()
            };

            await TabArchivDb.putPageText(pageEntry);

            if (settings.useDesktopApp && typeof TabArchivDesktop !== "undefined") {
                TabArchivDesktop.sendPage(pageEntry);
            }

            return true;
        } catch (ex) {
            // Geschuetzte Seiten (addons.mozilla.org, PDF-Ansicht ...) lassen
            // sich nicht lesen - das ist normal.
            return false;
        }
    }

    /**
     * Liest alle aktuell geladenen Tabs nacheinander ein.
     * @returns {Promise<number>} Anzahl neu gelesener Seiten
     */
    async function captureAllOpenTabs(settings) {
        const allTabs = await browser.tabs.query({});
        let capturedCount = 0;

        for (const tab of allTabs) {
            if (await captureTab(tab, settings)) {
                capturedCount += 1;
            }
        }

        return capturedCount;
    }

    return { captureTab, captureAllOpenTabs, hasPagePermission };
})();
