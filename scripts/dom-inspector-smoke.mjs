import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { app, BrowserWindow } from "electron";
import { DomInspector } from "../dist/main/dom-inspector.js";

const profile = mkdtempSync(join(tmpdir(), "rpa-dom-inspector-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);

const server = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><html><body>
    <main><button id="launch">New thread</button>
    <section id="composer" role="dialog" aria-label="Composer" hidden>
      <button id="publish">Publish</button>
    </section><div style="height:1700px"></div><button id="below">Below fold</button></main>
  </body></html>`);
});

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1024, height: 560, useContentSize: true, show: false,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const page = `http://127.0.0.1:${server.address().port}/threads`;
    await window.loadURL(page);
    const wc = window.webContents;
    const inspector = new DomInspector(() => wc);
    const button = { page, role: "button", name: "New thread", aliases: ["Tạo bài"] };
    const publish = { page, role: "button", name: "Publish", scope: { role: "dialog", name: "Composer" } };
    const dimensions = () => wc.executeJavaScript("[innerWidth, innerHeight]");
    const settle = () => new Promise(resolve => setTimeout(resolve, 75));
    assert.deepEqual(await dimensions(), [1024, 560]);
    assert.equal((await inspector.resolve(button)).ok, true);
    window.setContentSize(1366, 768);
    await settle();
    assert.deepEqual(await dimensions(), [1366, 768]);
    assert.equal((await inspector.resolve(button)).ok, true);

    wc.setZoomFactor(0.9);
    await settle();
    await wc.executeJavaScript("document.querySelector('#launch').textContent = 'Tạo bài'");
    assert.equal((await inspector.resolve(button)).ok, true);
    const snapshot = await inspector.discover("Tạo bài");
    assert.equal(snapshot.regions.length, 1);

    await wc.executeJavaScript(`document.querySelector('#composer').hidden=false;
      document.querySelector('#launch').after(document.querySelector('#publish').cloneNode(true));`);
    const ambiguous = await inspector.resolve({ page, role: "button", name: "Publish" });
    assert.deepEqual(ambiguous, { ok: false, reason: "DOM_TARGET_AMBIGUOUS" });
    assert.equal((await inspector.resolve(publish)).ok, true);
    await wc.executeJavaScript(`const cover = document.createElement('div'); cover.id='cover';
      Object.assign(cover.style,{position:'fixed',inset:0,zIndex:100});document.body.append(cover);`);
    assert.deepEqual(await inspector.resolve(publish), { ok: false, reason: "DOM_TARGET_NOT_ACTIONABLE" });
    await wc.executeJavaScript(`document.querySelector('#cover').remove(); const launch=document.querySelector('#launch');
      launch.replaceWith(launch.cloneNode(true));`);
    await assert.rejects(inspector.inspect(snapshot.revision, snapshot.regions[0].ref), /STALE_DOM_REFERENCE/);
    assert.equal((await inspector.resolve(button)).ok, true);
    await wc.executeJavaScript("document.querySelector('#launch').remove()");
    assert.deepEqual(await inspector.resolve(button), { ok: false, reason: "DOM_TARGET_MISSING" });
    const below = { page, role: "button", name: "Below fold" };
    assert.equal((await inspector.resolve(below)).ok, false);
    await wc.executeJavaScript("document.querySelector('#below').scrollIntoView()");
    assert.equal((await inspector.resolve(below)).ok, true);
    await wc.executeJavaScript("history.pushState({}, '', '/other')");
    assert.deepEqual(await inspector.resolve(below), { ok: false, reason: "DOM_PAGE_CHANGED" });
    console.log("PASS DOM resolver, 1024x560 and 1366x768, 90% zoom, EN/VI labels, modal, duplicates, occlusion, re-render, missing, scroll, SPA navigation");
  } finally {
    window.destroy();
    server.close();
  }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
