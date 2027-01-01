// tells Celestin's own page that it's inside its app (and nothing else: the page reaches this computer only through Hands
// Off's own door, with its pairing code, like any browser), and how many screens there are, and which to show it next
const { contextBridge, ipcRenderer } = require("electron");
if (location.origin === "https://celestin.pages.dev") contextBridge.exposeInMainWorld("CelestinDesk", { v: 2, system: process.platform, screens: () => Number(ipcRenderer.sendSync("screens")) || 1, pick: (i) => { ipcRenderer.sendSync("pick", i); } });
