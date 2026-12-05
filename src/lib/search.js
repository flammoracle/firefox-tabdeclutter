// =====================================================================
//  Tab-Archiv - Stichwortsuche ueber alle jemals gesicherten Tabs
//
//  Suchsyntax:
//    wort1 wort2       alle Woerter muessen vorkommen (Titel, Adresse, Text)
//    "genaue phrase"   Phrase am Stueck
//    -wort             Treffer mit diesem Wort ausschliessen
//    site:example.org  nur diese Website
//  Umlaute werden gleich behandelt wie ae/oe/ue/ss.
// =====================================================================

"use strict";

const TabArchivSearch = (() => {

    const SNIPPET_RADIUS = 90;

    /**
     * Vereinheitlicht Text fuer den Vergleich.
     */
    function normalizeText(text) {
        return (text || "")
            .toLowerCase()
            .replace(/ä/g, "ae")
            .replace(/ö/g, "oe")
            .replace(/ü/g, "ue")
            .replace(/ß/g, "ss")
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "");
    }

    /**
     * Zerlegt die Eingabe in Suchbegriffe.
     */
    function parseQuery(queryText) {
        const parsedQuery = { includeTerms: [], excludeTerms: [], sites: [] };
        const tokenPattern = /(-?)"([^"]+)"|(\S+)/g;
        let match;

        while ((match = tokenPattern.exec(queryText)) !== null) {
            if (match[2] !== undefined) {
                const phrase = normalizeText(match[2]);

                if (match[1] === "-") {
                    parsedQuery.excludeTerms.push(phrase);
                } else {
                    parsedQuery.includeTerms.push(phrase);
                }
                continue;
            }

            const token = match[3];

            if (token.toLowerCase().startsWith("site:") && token.length > 5) {
                parsedQuery.sites.push(normalizeText(token.substring(5)));
            } else if (token.startsWith("-") && token.length > 1) {
                parsedQuery.excludeTerms.push(normalizeText(token.substring(1)));
            } else {
                parsedQuery.includeTerms.push(normalizeText(token));
            }
        }

        return parsedQuery;
    }

    function isEmptyQuery(parsedQuery) {
        return parsedQuery.includeTerms.length === 0 && parsedQuery.sites.length === 0;
    }

    function hostOf(url) {
        try {
            return new URL(url).hostname;
        } catch (ex) {
            return "";
        }
    }

    /**
     * Schneidet einen Textausschnitt um den ersten Treffer heraus.
     */
    function buildSnippet(originalText, normalizedText, terms) {
        for (const term of terms) {
            const position = normalizedText.indexOf(term);

            if (position < 0) {
                continue;
            }

            // Die Normalisierung kann die Laenge leicht veraendern (ä -> ae),
            // fuer einen Ausschnitt ist die ungefaehre Stelle genau genug.
            const ratio = originalText.length / Math.max(normalizedText.length, 1);
            const approximatePosition = Math.floor(position * ratio);
            const start = Math.max(0, approximatePosition - SNIPPET_RADIUS);
            const end = Math.min(originalText.length, approximatePosition + term.length + SNIPPET_RADIUS);

            return (start > 0 ? "… " : "") + originalText.substring(start, end) + (end < originalText.length ? " …" : "");
        }

        return "";
    }

    /**
     * Durchsucht Adress-Eintraege und Seitentexte.
     * @param {string} queryText  Eingabe des Benutzers
     * @param {object[]} urlEntries  aus TabArchivDb.listUrls()
     * @param {Map<string, object>} pagesByUrl  Adresse -> Seitentext-Eintrag
     * @returns {object[]} Treffer, beste zuerst
     */
    function search(queryText, urlEntries, pagesByUrl) {
        const parsedQuery = parseQuery(queryText);

        if (isEmptyQuery(parsedQuery)) {
            return [];
        }

        const results = [];
        const newestTime = urlEntries.reduce((maximum, entry) => Math.max(maximum, entry.lastSeen), 0);

        for (const urlEntry of urlEntries) {
            // Tags zaehlen wie der Titel, so findet "elektronik" alles unter diesem Tag.
            const normalizedTitle = normalizeText(urlEntry.title + " " + (urlEntry.tags || []).join(" "));
            const normalizedUrl = normalizeText(urlEntry.url);
            const host = normalizeText(hostOf(urlEntry.url));

            if (parsedQuery.sites.length > 0) {
                const siteMatches = parsedQuery.sites.some((site) => host === site || host.endsWith("." + site));

                if (!siteMatches) {
                    continue;
                }
            }

            const pageEntry = pagesByUrl.get(urlEntry.url);
            const pageText = pageEntry ? pageEntry.text : "";
            const normalizedPageText = pageEntry ? (pageEntry.normalizedText || normalizeText(pageText)) : "";

            if (pageEntry && pageEntry.normalizedText === undefined) {
                // Fuer die naechste Suche merken (nur im Speicher, nicht in der DB).
                pageEntry.normalizedText = normalizedPageText;
            }

            let score = 0;
            let allTermsFound = true;
            let foundOnlyInText = false;

            for (const term of parsedQuery.includeTerms) {
                const inTitle = normalizedTitle.includes(term);
                const inUrl = normalizedUrl.includes(term);
                const inText = normalizedPageText.includes(term);

                if (!inTitle && !inUrl && !inText) {
                    allTermsFound = false;
                    break;
                }

                if (inTitle) {
                    score += 10;
                }
                if (inUrl) {
                    score += 5;
                }
                if (inText) {
                    score += 2;
                }
                if (!inTitle && !inUrl) {
                    foundOnlyInText = true;
                }
            }

            if (!allTermsFound) {
                continue;
            }

            const isExcluded = parsedQuery.excludeTerms.some((term) =>
                normalizedTitle.includes(term) || normalizedUrl.includes(term) || normalizedPageText.includes(term));

            if (isExcluded) {
                continue;
            }

            // Juengere und haeufig gesehene Tabs etwas nach oben.
            const ageInDays = (newestTime - urlEntry.lastSeen) / (24 * 60 * 60 * 1000);
            score += Math.max(0, 5 - ageInDays / 7);
            score += Math.min(3, Math.log10(1 + urlEntry.snapshotCount));

            results.push({
                urlEntry: urlEntry,
                score: score,
                snippet: foundOnlyInText || parsedQuery.includeTerms.length > 0
                    ? buildSnippet(pageText, normalizedPageText, parsedQuery.includeTerms)
                    : ""
            });
        }

        results.sort((left, right) => right.score - left.score);
        return results;
    }

    return { normalizeText, parseQuery, search, hostOf };
})();
