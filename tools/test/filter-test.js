// Test: Filter in "Jetzt offen" und "Treffer schliessen".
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
    await new Promise((resolve) => server.listen(8766, resolve));
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => { console.log('Rückfrage:', dialog.message()); dialog.accept(); });

    await page.addInitScript(mockScript + `
        const w = __mock.addWindow(["https://www.youtube.com/watch?v=a", "https://www.youtube.com/watch?v=b", "https://www.youtube.com/watch?v=c", "https://www.youtube.com/watch?v=d", "https://www.heise.de/news"]);
        w.tabs[0].title = "Diode einfach erklärt - YouTube";
        w.tabs[1].title = "Elefanten im Zoo - YouTube";
        w.tabs[2].title = "Katzenvideo - YouTube";
        w.tabs[3].title = "Musik - YouTube"; w.tabs[3].pinned = true;
        w.tabs[4].title = "heise online";
    ` + backgroundScript);

    await page.goto('http://localhost:8766/manager.html');
    await page.waitForTimeout(400);
    await page.click('.reiter button[data-ansicht=offen]');
    await page.fill('#offen-filter', 'youtube -diode -elefant');
    await page.waitForTimeout(500);
    console.log('Info:', await page.textContent('#offen-filter-info'));
    console.log('Sichtbar:', (await page.$$eval('#offen-liste .tabzeile .titel a', (links) => links.map((link) => link.textContent))).join(' | '));
    await page.screenshot({ path: '/tmp/filter.png' });
    await page.click('#offen-treffer-schliessen');
    await page.waitForTimeout(500);
    console.log('Meldung:', await page.textContent('#meldung'));
    console.log('Übrig:', await page.evaluate(() => __mock.state.windows.flatMap((w) => w.tabs).map((t) => t.title).join(' | ')));
    console.log('Schnappschüsse:', await page.evaluate(async () => (await TabArchivDb.countAll()).snapshots));
    // Unter Tag speichern: Filter auf Diode, Tag "Elektronik"
    await page.fill('#offen-filter', 'diode');
    await page.waitForTimeout(400);
    await page.fill('#offen-tag', 'Elektronik');
    await page.click('#offen-tag-speichern');
    await page.waitForTimeout(600);
    console.log('Tag-Meldung:', await page.textContent('#meldung'));
    console.log('Übrig nach Tag:', await page.evaluate(() => __mock.state.windows.flatMap((w) => w.tabs).map((t) => t.title).join(' | ')));
    const latest = await page.evaluate(async () => { const s = await TabArchivDb.getLatestSnapshot(); return s.kind || 'normal'; });
    console.log('Letzter Gesamtstand ist:', latest);
    await page.fill('#offen-filter', '');
    await page.fill('#suchfeld', 'elektronik');
    await page.waitForTimeout(500);
    console.log('Suche elektronik:', await page.textContent('#such-anzahl'), '|', await page.textContent('#such-ergebnisse .titel'));
    await page.fill('#suchfeld', '');
    await page.click('.reiter button[data-ansicht=verlauf]');
    await page.waitForTimeout(400);
    console.log('Zeitleiste:', (await page.$$eval('.zeitpunkt', (items) => items.map((item) => item.textContent.replace(/\s+/g, ' ')))).join(' || '));
    console.log('Verlauf-Tagfilter:', (await page.$$eval('#verlauf-tag option', (options) => options.map((option) => option.textContent))).join(' | '));
    await page.selectOption('#verlauf-tag', 'Elektronik');
    await page.waitForTimeout(200);
    console.log('Zeitleiste gefiltert:', (await page.$$eval('.zeitpunkt', (items) => items.map((item) => item.textContent.replace(/\s+/g, ' ')))).join(' || '));
    await page.screenshot({ path: '/tmp/tag-verlauf.png' });
    await page.click('.reiter button[data-ansicht=offen]');
    await page.waitForTimeout(300);
    console.log('Tag-Dropdown:', (await page.$$eval('#tag-auswahl option', (options) => options.map((option) => option.textContent))).join(' | '));
    await page.selectOption('#tag-auswahl', 'Elektronik');
    console.log('Feld nach Auswahl:', await page.inputValue('#offen-tag'));
    await page.screenshot({ path: '/tmp/tag-offen.png' });
    console.log('Fehler:', JSON.stringify(errors));
    await browser.close();
    server.close();
})();
