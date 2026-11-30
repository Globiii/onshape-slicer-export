// Runs exports in the background so they keep going after the popup closes.
// Chrome: service worker loads settings.js here. Firefox: listed before this file in manifest background.scripts.
if (typeof importScripts === "function") importScripts("settings.js");
let lastStatus = "";

// Runs inside the Onshape tab (MAIN world), so fetch uses the user's own session.
// Must be self-contained and return {ok}|{err}: executeScript does not forward thrown errors.
async function exportInPage(d, parts, format, quality) {
  try {
  // Every format goes through Onshape's translation service (the old /stl endpoint redirects cross-origin
  // and the browser blocks it). Onshape's STL translation ignores the quality setting (always coarse), so STL is
  // exported as 3MF, which honours it, and converted here. Found by testing against the live API.
  const FORMATS = {
    STEP: { ext: "step", via: "STEP", params: {} },
    STL: { ext: "stl", via: "3MF", params: { resolution: quality } },
    "3MF": { ext: "3mf", via: "3MF", params: { resolution: quality } },
    IGES: { ext: "igs", via: "IGES", params: {} },
    PARASOLID: { ext: "x_t", via: "PARASOLID", params: {} },
  };
  const fmt = FORMATS[format];
  if (!fmt) throw new Error(`Unknown format ${format}`);
  if (d.wvm === "m") throw new Error("Export needs a workspace or version URL, not a microversion.");

  const check = async (r, what) => {
    if (!r.ok) throw new Error(`${what} failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return r;
  };
  const toB64 = (blob) => new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result.slice(fr.result.indexOf(",") + 1));
    fr.readAsDataURL(blob);
  });
  const inflate = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

  // Onshape's 3MF is a ZIP64 archive in metres; slicers (PrusaSlicer family) mis-read both. Read it here…
  const readZip = async (buf) => {
    const v = new DataView(buf), files = {};
    let e = buf.byteLength - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error("3MF from Onshape is not a zip file.");
    let n = v.getUint16(e + 10, true), o = v.getUint32(e + 16, true);
    if (o === 0xffffffff) {  // ZIP64 end record
      const z = Number(v.getBigUint64(e - 12, true));
      n = Number(v.getBigUint64(z + 32, true));
      o = Number(v.getBigUint64(z + 48, true));
    }
    for (let i = 0; i < n; i++) {
      const method = v.getUint16(o + 10, true), nlen = v.getUint16(o + 28, true), xlen = v.getUint16(o + 30, true);
      let csize = v.getUint32(o + 20, true), usize = v.getUint32(o + 24, true), lho = v.getUint32(o + 42, true);
      for (let x = o + 46 + nlen; x < o + 46 + nlen + xlen; x += 4 + v.getUint16(x + 2, true)) {
        if (v.getUint16(x, true) !== 1) continue;  // ZIP64 extra holds only the fields that were 0xffffffff, in order
        let p = x + 4;
        if (usize === 0xffffffff) { usize = Number(v.getBigUint64(p, true)); p += 8; }
        if (csize === 0xffffffff) { csize = Number(v.getBigUint64(p, true)); p += 8; }
        if (lho === 0xffffffff) lho = Number(v.getBigUint64(p, true));
      }
      const name = new TextDecoder().decode(new Uint8Array(buf, o + 46, nlen));
      const raw = new Uint8Array(buf, lho + 30 + v.getUint16(lho + 26, true) + v.getUint16(lho + 28, true), csize);
      files[name] = method === 0 ? raw : await inflate(raw, new DecompressionStream("deflate-raw"));
      o += 46 + nlen + xlen + v.getUint16(o + 32, true);
    }
    return files;
  };
  // …and write it back as a plain zip.
  const CRC = Array.from({ length: 256 }, (_, c) => { for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (a) => { let c = ~0; for (let i = 0; i < a.length; i++) c = CRC[(c ^ a[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const writeZip = async (files) => {
    const out = [], central = [];
    let off = 0;
    for (const [name, data] of Object.entries(files)) {
      const nm = new TextEncoder().encode(name), comp = await inflate(data, new CompressionStream("deflate-raw")), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46));
      for (const [dv, sig, at] of [[h, 0x04034b50, 4], [c, 0x02014b50, 6]]) {
        dv.setUint32(0, sig, true);
        dv.setUint16(at, 20, true);  // version needed
        dv.setUint16(at + 4, 8, true);  // deflate
        dv.setUint32(at + 10, crc, true);
        dv.setUint32(at + 14, comp.length, true);
        dv.setUint32(at + 18, data.length, true);
        dv.setUint16(at + 22, nm.length, true);
      }
      c.setUint16(4, 20, true);  // version made by
      c.setUint32(42, off, true);
      out.push(new Uint8Array(h.buffer), nm, comp);
      central.push(new Uint8Array(c.buffer), nm);
      off += 30 + nm.length + comp.length;
    }
    const size = central.reduce((s, a) => s + a.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, Object.keys(files).length, true);
    end.setUint16(10, Object.keys(files).length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, off, true);
    return new Blob([...out, ...central, new Uint8Array(end.buffer)]);
  };

  const UNITS = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
  const toMm = (xml) => UNITS[xml.match(/<model\b[^>]*\bunit="(\w+)"/)?.[1] || "millimeter"] ?? 1;
  const modelName = (files) => Object.keys(files).find((n) => /^3D\/.*\.model$/i.test(n));
  const round = (x) => String(Math.round(x * 1e6) / 1e6);

  // 3MF: rescale points and component/item positions to millimetres.
  const fix3mf = async (buf) => {
    const files = await readZip(buf), name = modelName(files);
    let xml = new TextDecoder().decode(files[name]);
    const f = toMm(xml);
    if (f !== 1) {
      xml = xml
        .replace(/<vertex\b[^>]*>/g, (tag) => tag.replace(/\b([xyz])="([^"]+)"/g, (_, k, n) => `${k}="${round(n * f)}"`))
        .replace(/\btransform="([^"]+)"/g, (_, m) => `transform="${m.trim().split(/\s+/).map((n, i) => (i >= 9 ? round(n * f) : n)).join(" ")}"`)
        .replace(/(<model\b[^>]*\bunit=")\w+"/, '$1millimeter"');
    }
    files[name] = new TextEncoder().encode(xml);
    return writeZip(files);
  };

  // STL: flatten the 3MF (objects, components and their positions) into one binary STL in millimetres.
  const stlFrom3mf = async (buf) => {
    const files = await readZip(buf), xml = new TextDecoder().decode(files[modelName(files)]), f = toMm(xml);
    const attr = (tag, k) => tag.match(new RegExp(`\\b${k}="([^"]+)"`))?.[1];
    const matrix = (tag) => (attr(tag, "transform") || "1 0 0 0 1 0 0 0 1 0 0 0").trim().split(/\s+/).map(Number);
    // 3MF matrices are row-vector: p' = p·M; then(a, b) applies a first, then b.
    const apply = (m, [x, y, z]) => [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
    const then = (a, b) => {
      const r = [];
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
      return [...r, ...apply(b, a.slice(9))];
    };
    const objects = {};
    for (const [, attrs, body] of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      objects[attr(attrs, "id")] = {
        v: [...body.matchAll(/<vertex\b[^>]*>/g)].map(([t]) => [+attr(t, "x"), +attr(t, "y"), +attr(t, "z")]),
        t: [...body.matchAll(/<triangle\b[^>]*>/g)].map(([t]) => [+attr(t, "v1"), +attr(t, "v2"), +attr(t, "v3")]),
        c: [...body.matchAll(/<component\b[^>]*>/g)].map(([t]) => [attr(t, "objectid"), matrix(t)]),
      };
    }
    const tris = [];
    const walk = (id, m, depth) => {
      const o = objects[id];
      if (!o || depth > 32) return;
      for (const t of o.t) tris.push(t.map((i) => apply(m, o.v[i]).map((n) => n * f)));
      for (const [cid, cm] of o.c) walk(cid, then(cm, m), depth + 1);
    };
    for (const [t] of xml.matchAll(/<item\b[^>]*>/g)) walk(attr(t, "objectid"), matrix(t), 0);
    if (!tris.length) throw new Error("The exported mesh is empty.");

    const out = new DataView(new ArrayBuffer(84 + tris.length * 50));
    new Uint8Array(out.buffer).set(new TextEncoder().encode("Onshape Part Exporter, units = mm"));
    out.setUint32(80, tris.length, true);
    tris.forEach(([a, b, c], i) => {
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nrm = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const len = Math.hypot(...nrm) || 1;
      [...nrm.map((n) => n / len), ...a, ...b, ...c].forEach((n, k) => out.setFloat32(84 + i * 50 + k * 4, n, true));
    });
    return new Blob([out.buffer]);
  };

  const xsrf = document.cookie.match(/XSRF-TOKEN=([^;]+)/)?.[1];
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (xsrf) headers["X-XSRF-TOKEN"] = decodeURIComponent(xsrf);
  // Async translation per part: start it, poll, then download the result. p.src says what to export:
  // a part ({base, partId, configuration}) or a whole assembly ({base}).
  const translate = async (p) => {
    const body = { formatName: fmt.via, storeInDocument: false, ...fmt.params };
    if (p.src.partId) Object.assign(body, { partIds: p.src.partId, configuration: p.src.configuration });
    let t = await (await check(await fetch(`${p.src.base}/translations`, { method: "POST", headers, body: JSON.stringify(body) }),
      `Starting ${format} export of ${p.name}`)).json();
    for (let i = 0; t.requestState === "ACTIVE"; i++) {
      if (i > 300) throw new Error(`${format} export of ${p.name} timed out after 5 minutes.`);
      await new Promise((res) => setTimeout(res, 1000));
      t = await (await check(await fetch(`/api/v9/translations/${t.id}`), `Checking ${format} export`)).json();
    }
    if (t.requestState !== "DONE") {
      throw new Error(`${format} export of ${p.name} ${t.requestState}: ${(t.failureReason || "").replace(/<[^>]+>/g, "")}`);
    }
    // Results live in the document that was translated (another one for linked parts).
    const r = await check(await fetch(`/api/v9/documents/d/${t.documentId}/externaldata/${t.resultExternalDataIds[0]}`), `Downloading ${format}`);
    const buf = await r.arrayBuffer();
    if (format === "STL") return stlFrom3mf(buf);
    if (format === "3MF") return fix3mf(buf);
    return new Blob([buf]);
  };

  const files = await Promise.all(parts.map(async (p) => ({ name: `${p.name}.${fmt.ext}`, b64: await toB64(await translate(p)) })));
  return { ok: files };
  } catch (e) { return { err: e.message }; }
}

function setStatus(text, badge) {
  lastStatus = text;
  chrome.action.setBadgeText({ text: badge });
  chrome.runtime.sendMessage({ type: "status", text }).catch(() => {});  // popup may be closed
}

// Plain browser downloads: the fallback when the helper is not installed.
function download(files, saveAs) {
  for (const f of files) {
    chrome.downloads.download({
      // Firefox refuses data: URLs here; Chrome's service worker has no createObjectURL.
      url: URL.createObjectURL
        ? URL.createObjectURL(new Blob([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))]))
        : `data:application/octet-stream;base64,${f.b64}`,
      filename: f.name.replace(/[\\/:*?"<>|]+/g, "_"),
      saveAs,
    });
  }
}

const SLICER_NAMES = { bambu: "Bambu Studio", orca: "OrcaSlicer", prusa: "PrusaSlicer", cura: "UltiMaker Cura" };
const DONE = {
  both: (n, dir, app) => `Opened ${n} file(s) in ${app} and saved to ${dir}.`,
  open: (n, dir, app) => `Opened ${n} file(s) in ${app}.`,
  save: (n, dir) => `Saved ${n} file(s) to ${dir}.`,
  saveas: (n, dir) => `Saved ${n} file(s) to ${dir}.`,
};

async function runExport({ tabId, doc, parts, format, slicer, action, folder }) {
  setStatus(`Exporting ${parts.length} part(s) as ${format}…`, "…");
  // A long-running executeScript is not activity; ping an API so Chrome keeps this worker alive.
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    const s = await getSettings();
    const [inj] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: exportInPage, args: [doc, parts, format, s.quality] });
    const res = inj?.result ?? { err: "Could not run in the Onshape tab. Reload it and try again." };
    if (res.err) return setStatus(res.err, "!");
    if (action === "saveas") setStatus("Choose a folder in the dialog…", "…");
    try {
      const reply = await chrome.runtime.sendNativeMessage(HOST, { ...helperSettings(s), files: res.ok, mode: action, slicer, folder });
      if (reply.cancelled) return setStatus("Save cancelled.", "");
      if (reply.err) return setStatus(`Helper error: ${reply.err}`, "!");
      setStatus((DONE[action] || DONE.both)(res.ok.length, reply.dir, SLICER_NAMES[slicer] || "the slicer"), "✓");
    } catch (e) {
      download(res.ok, action === "saveas");
      setStatus(`Helper not installed (${e.message}); downloaded with Chrome instead.`, "!");
    }
  } catch (e) {
    setStatus(`Export failed: ${e.message}`, "!");
  } finally {
    clearInterval(keepAlive);
  }
}

// Keyboard shortcut: export the parts selected in Onshape with the popup's last choices, without opening it.
async function quickExport(tab) {
  tab ??= (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const m = tab?.url?.match(URL_RE);
  if (!m) return setStatus("Open an Onshape Part Studio or Assembly to use the shortcut.", "!");
  const doc = { did: m[1], wvm: m[2], wvmid: m[3], eid: m[4] };
  setStatus("Reading selection…", "…");
  try {
    const [inj] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: listPartsInPage, args: [doc] });
    const res = inj?.result ?? { err: "Could not run in the Onshape tab. Reload it and try again." };
    if (res.err) return setStatus(res.err, "!");
    if (res.ok[0]?.whole) return setStatus("Shortcut: in assemblies, pick parts in the popup (selection isn't read there).", "!");
    let parts = res.ok.filter((p) => p.selected);
    if (!parts.length && res.ok.length === 1) parts = res.ok;  // only one part: nothing to choose
    if (!parts.length) return setStatus("Shortcut: select a part in Onshape first (click any face of it).", "!");
    const { last } = await chrome.storage.local.get("last");
    runExport({ format: "STEP", slicer: "bambu", action: "both", ...last, tabId: tab.id, doc, parts, folder: res.folder });
  } catch (e) {
    setStatus(`Export failed: ${e.message}`, "!");
  }
}
chrome.commands.onCommand.addListener((command, tab) => { if (command === "quick-export") quickExport(tab); });

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === "export") runExport(msg);
  if (msg.type === "getStatus") reply(lastStatus);
});
