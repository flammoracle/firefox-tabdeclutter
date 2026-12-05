// Nachbildung der Firefox-WebExtension-API fuer Tests in Chromium.
(() => {
    const listeners = {};
    const makeEvent = (name) => {
        listeners[name] = [];
        return { addListener: (callback) => listeners[name].push(callback) };
    };
    let nextTabId = 100;
    let nextWindowId = 10;
    const state = {
        windows: [],
        created: [],
        removed: [],
        alarms: {},
        storage: {},
        downloads: []
    };
    const addWindow = (urls) => {
        const windowEntry = { id: nextWindowId++, focused: state.windows.length === 0, incognito: false, type: "normal", tabs: [] };
        for (const url of urls) {
            windowEntry.tabs.push({ id: nextTabId++, windowId: windowEntry.id, url: url, title: "Titel " + url, pinned: false, active: windowEntry.tabs.length === 0, discarded: false, lastAccessed: Date.now(), favIconUrl: "" });
        }
        state.windows.push(windowEntry);
        return windowEntry;
    };
    const allTabs = () => state.windows.flatMap((windowEntry) => windowEntry.tabs);
    window.__mock = { state, addWindow, listeners, fire: (name, ...args) => Promise.all(listeners[name].map((callback) => callback(...args))) };

    window.browser = {
        windows: {
            getAll: async () => JSON.parse(JSON.stringify(state.windows)),
            getLastFocused: async () => state.windows[0],
            create: async (options) => { const windowEntry = addWindow([options.url]); state.created.push({ window: windowEntry.id, url: options.url }); return JSON.parse(JSON.stringify(windowEntry)); },
            update: async () => ({})
        },
        tabs: {
            query: async (filter) => {
                let tabs = allTabs();
                if (filter && filter.url) {
                    const prefix = filter.url.replace(/\*$/, "");
                    tabs = tabs.filter((tab) => tab.url.startsWith(prefix));
                }
                return JSON.parse(JSON.stringify(tabs));
            },
            create: async (options) => {
                const windowEntry = state.windows.find((entry) => entry.id === options.windowId) || state.windows[0];
                const tab = { id: nextTabId++, windowId: windowEntry.id, url: options.url, title: options.title || options.url, pinned: !!options.pinned, discarded: !!options.discarded };
                windowEntry.tabs.push(tab);
                state.created.push(options);
                return tab;
            },
            update: async () => ({}),
            remove: async (ids) => {
                for (const windowEntry of state.windows) {
                    windowEntry.tabs = windowEntry.tabs.filter((tab) => !ids.includes(tab.id));
                }
                state.removed.push(...ids);
            },
            onCreated: makeEvent("tabs.onCreated"),
            onRemoved: makeEvent("tabs.onRemoved"),
            onAttached: makeEvent("tabs.onAttached"),
            onUpdated: makeEvent("tabs.onUpdated")
        },
        alarms: {
            create: (name, info) => { state.alarms[name] = info; },
            clear: async (name) => { delete state.alarms[name]; },
            onAlarm: makeEvent("alarms.onAlarm")
        },
        storage: { local: {
            get: async (key) => ({ [key]: state.storage[key] }),
            set: async (values) => Object.assign(state.storage, values)
        } },
        runtime: {
            sendMessage: async (message) => {
                for (const callback of listeners["runtime.onMessage"]) {
                    const result = callback(message);
                    if (result !== undefined) { return result; }
                }
            },
            onMessage: makeEvent("runtime.onMessage"),
            onInstalled: makeEvent("runtime.onInstalled"),
            onStartup: makeEvent("runtime.onStartup"),
            getURL: (path) => location.origin + "/" + path,
            getManifest: () => ({ version: "0.0-test" }),
            connectNative: (name) => {
                const portListeners = { message: [], disconnect: [] };
                const port = {
                    onMessage: { addListener: (callback) => portListeners.message.push(callback) },
                    onDisconnect: { addListener: (callback) => portListeners.disconnect.push(callback) },
                    disconnect: () => {},
                    postMessage: (message) => {
                        state.nativeMessages = state.nativeMessages || [];
                        state.nativeMessages.push(message);
                        let answer = null;
                        if (message.type === "hello") { answer = { type: "hello", hostVersion: "1.0", dataFolder: "C:\\Daten" }; }
                        if (message.type === "snapshot") { answer = { type: "stored", kind: "snapshot", snapshotId: message.snapshot.id }; }
                        if (message.type === "page") { answer = { type: "stored", kind: "page", url: message.page.url, capturedAt: message.page.capturedAt }; }
                        if (answer) { setTimeout(() => portListeners.message.forEach((callback) => callback(answer)), 5); }
                    }
                };
                return port;
            }
        },
        commands: { onCommand: makeEvent("commands.onCommand") },
        permissions: {
            contains: async () => true,
            request: async () => true
        },
        scripting: {
            executeScript: async (details) => [{ result: "Seitentext fuer Tab " + details.target.tabId + " mit Sauerteig Rezept und Brötchen" }]
        },
        downloads: { download: async (options) => { state.downloads.push(options); return 1; } }
    };
})();
