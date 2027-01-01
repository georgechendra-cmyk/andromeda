// tells Celestin's own page that it's inside its app (and nothing else: the page reaches this computer only through Hands
// Off's own door, with its pairing code, like any browser)
const { contextBridge } = require("electron");
if (location.origin === "https://celestin.pages.dev") contextBridge.exposeInMainWorld("CelestinDesk", { v: 1, system: process.platform });
