// Startet die Verwaltungsseite in Chromium mit nachgebildeter Firefox-API.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const sourceDir = process.argv[2];
const mockScript = fs.readFileSync(path.join(__dirname, 'mock-browser.js'), 'utf8');
const backgroundScript = fs.readFileSync(path.join(sourceDir, 'lib/desktop.js'), 'utf8') + '\n' + fs.readFileSync(path.join(sourceDir, 'background.js'), 'utf8');

const server = http.createServer((request, response) => {
    const filePath = path.join(sourceDir, decodeURIComponent(request.url.split('?')[0].split('#')[0]));
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { response.writeHead(404); response.end(); return; }
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
    response.writeHead(200, { 'Content-Type': types[path.extname(filePath)] || 'application/octet-stream' });
    response.end(fs.readFileSync(filePath));
});

(async () => {
    await new Promise((resolve) => server.listen(8765, resolve));
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

    await page.addInitScript(mockScript + `
        __mock.addWindow(["https://www.chefkoch.de/rezepte/sauerteig", "https://www.youtube.com/watch?v=1", "about:config", "https://de.wikipedia.org/wiki/Brötchen"]);
        __mock.addWindow(["https://github.com/flammoracle", "https://www.youtube.com/watch?v=1"]);
        window.addEventListener("DOMContentLoaded", () => {});
    ` + backgroundScript);

    await page.goto('http://localhost:8765/manager.html');
    await page.waitForTimeout(500);

    // Erster Schnappschuss + Seiten lesen einschalten
    await page.evaluate(async () => {
        await TabArchivSettings.save(Object.assign({}, TabArchivSettings.DEFAULT_SETTINGS, { indexPageText: true }));
        await browser.runtime.sendMessage({ type: 'capture-all-pages' });
        await browser.runtime.sendMessage({ type: 'snapshot-now' });
    });
    // Aenderung: Tab schliessen, neuen oeffnen, zweiter Schnappschuss
    const second = await page.evaluate(async () => {
        __mock.state.windows[1].tabs.shift();
        __mock.state.windows[0].tabs.push({ id: 999, windowId: __mock.state.windows[0].id, url: "https://www.heise.de/news", title: "heise online News", pinned: false });
        const result = await browser.runtime.sendMessage({ type: 'snapshot-now' });
        const same = await browser.runtime.sendMessage({ type: 'snapshot-now' });
        return { result, same };
    });
    console.log('Zweiter Schnappschuss:', JSON.stringify(second));

    await page.reload();
    await page.waitForTimeout(600);
    await page.screenshot({ path: '/tmp/verlauf.png' });

    await page.click('text=Änderungen zum vorherigen Stand zeigen');
    await page.waitForTimeout(200);
    const changes = await page.textContent('.unterschiede');
    console.log('Unterschiede:', changes.replace(/\s+/g, ' ').slice(0, 200));

    await page.fill('#suchfeld', 'sauerteig');
    await page.waitForTimeout(500);
    console.log('Suche sauerteig:', await page.textContent('#such-anzahl'));
    await page.fill('#suchfeld', 'broetchen');
    await page.waitForTimeout(500);
    console.log('Suche broetchen:', await page.textContent('#such-anzahl'));
    await page.fill('#suchfeld', 'site:github.com');
    await page.waitForTimeout(500);
    console.log('Suche site:github.com:', await page.textContent('#such-anzahl'));
    await page.fill('#suchfeld', 'rezept -chefkoch');
    await page.waitForTimeout(500);
    console.log('Suche rezept -chefkoch:', await page.textContent('#such-anzahl'));
    await page.fill('#suchfeld', 'Brötchen');
    await page.waitForTimeout(500);
    await page.screenshot({ path: '/tmp/suche.png' });
    await page.fill('#suchfeld', '');
    await page.waitForTimeout(300);

    // Wiederherstellen
    await page.click('.reiter button[data-ansicht=verlauf]');
    await page.waitForTimeout(300);
    const createdBefore = await page.evaluate(() => __mock.state.created.length);
    await page.click('text=Alles wiederherstellen');
    await page.waitForTimeout(300);
    console.log('Meldung:', await page.textContent('#meldung'));
    console.log('Neu angelegt:', await page.evaluate((before) => JSON.stringify(__mock.state.created.slice(before)), createdBefore));

    // Jetzt offen + Doppelte
    await page.click('.reiter button[data-ansicht=offen]');
    await page.waitForTimeout(300);
    console.log('Offen:', await page.textContent('#offen-anzahl'));
    await page.screenshot({ path: '/tmp/offen.png' });
    await page.click('#offen-doppelte-schliessen');
    await page.waitForTimeout(400);
    console.log('Nach Doppelte:', await page.textContent('#offen-anzahl'));

    // Einstellungen + Export + Import
    await page.click('.reiter button[data-ansicht=einstellungen]');
    await page.waitForTimeout(400);
    console.log('Statistik:', await page.textContent('#statistik'));
    await page.screenshot({ path: '/tmp/einstellungen.png' });
    const exported = await page.evaluate(async () => JSON.stringify(await TabArchivDb.exportAll()));
    const importResult = await page.evaluate(async (data) => TabArchivDb.importAll(JSON.parse(data)), exported);
    console.log('Reimport:', JSON.stringify(importResult));
    const thin = await page.evaluate(async () => {
        await TabArchivSettings.save(Object.assign(await TabArchivSettings.load(), { thinOutAfterDays: 1 }));
        for (let i = 0; i < 3; i++) {
            const snap = await TabArchivSnapshot.captureCurrentState(false);
            snap.time = Date.now() - 3 * 86400000 + i * 1000; snap.fingerprint += i; snap.reason = 'takt';
            await TabArchivDb.addSnapshot(snap);
        }
        return browser.runtime.sendMessage({ type: 'thin-out-now' });
    });
    console.log('Ausgeduennt:', thin);

    const native = await page.evaluate(async () => {
        const status = await browser.runtime.sendMessage({ type: 'desktop-status' });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const again = await browser.runtime.sendMessage({ type: 'desktop-status' });
        const types = (__mock.state.nativeMessages || []).map((message) => message.type);
        return { status, again, types: types.join(',') };
    });
    console.log('Native:', JSON.stringify(native));
    console.log('Desktop-Status Text:', await page.textContent('#desktop-status'));
    console.log('Fehler:', JSON.stringify(errors));
    await browser.close();
    server.close();
})();
