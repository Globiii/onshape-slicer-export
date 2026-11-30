// Shared by the popup, the settings page and the background script.
const URL_RE = /^https:\/\/[\w-]+\.onshape\.com\/documents\/(\w+)\/([wvm])\/(\w+)\/e\/(\w+)/;
const HOST = "io.github.globiii.onshape_bambu";
// Keys match SLICERS in bambu_host.py. formats = which exports the slicer opens; the popup falls back to Save otherwise.
const ALL = ["STEP", "STL", "3MF"];
const SLICERS = [
  { key: "bambu", short: "Bambu", label: "Bambu Studio", formats: ALL },
  { key: "orca", short: "Orca", label: "OrcaSlicer", formats: ALL },
  { key: "prusa", short: "Prusa", label: "PrusaSlicer", formats: ALL },
  { key: "cura", short: "Cura", label: "UltiMaker Cura", formats: ["STL", "3MF"] },
  { key: "creality", short: "Creality", label: "Creality Print", formats: ALL },
  { key: "elegoo", short: "Elegoo", label: "ElegooSlicer", formats: ALL },
  { key: "anycubic", short: "Anycubic", label: "Anycubic Slicer Next", formats: ALL },
  { key: "qidi", short: "QIDI", label: "QIDI Studio", formats: ALL },
  { key: "snapmaker", short: "Snapmaker", label: "Snapmaker Orca", formats: ALL },
  { key: "superslicer", short: "SuperSlicer", label: "SuperSlicer", formats: ALL },
  { key: "ideamaker", short: "ideaMaker", label: "ideaMaker", formats: ["STL", "3MF"] },
];
const SETTING_DEFAULTS = {
  root: "",                                   // export folder; "" = ~/Downloads/onshape-export
  rootLabel: "",                              // the same path, shortened for display
  slicers: ["bambu", "orca", "prusa", "cura"], // shown in the popup
  dated: true,                                // folder name <date>_<version> instead of <version>
  archive: true,                              // move replaced files to archive/ instead of overwriting
  quality: "fine",                            // STL/3MF mesh resolution: coarse | medium | fine
  cacheDays: 7,                               // keep "Open only" temp files this long
};
async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...SETTING_DEFAULTS, ...settings };
}
// The settings the helper needs with every message.
const helperSettings = (s) => ({ root: s.root, dated: s.dated, archive: s.archive, cacheDays: s.cacheDays });

// Runs inside the Onshape tab (MAIN world), so fetch uses the user's own session.
// Must be self-contained and return {ok}|{err}: executeScript does not forward thrown errors.

async function listPartsInPage(d) {
  try {
  const json = async (url) => {
    const x = await fetch(url, { signal: AbortSignal.timeout(5000) });  // names are optional, never block the popup on them
    if (!x.ok) throw new Error(x.status);
    return x.json();
  };
  const here = `${d.wvm}/${d.wvmid}`;
  const els = await json(`/api/v9/documents/d/${d.did}/${here}/elements`).catch(() => []);
  const el = els.find((e) => e.id === d.eid);
  const studio = el?.name || d.eid;

  // Each entry says what to export: src = {base, partId, configuration} for a part, {base} for a whole assembly.
  let parts;
  if (el?.elementType === "ASSEMBLY") {
    const r = await fetch(`/api/v9/assemblies/d/${d.did}/${here}/e/${d.eid}`);
    if (!r.ok) throw new Error(`Reading the assembly failed (${r.status}).`);
    const def = await r.json();
    const insts = new Map([...def.rootAssembly.instances, ...def.subAssemblies.flatMap((s) => s.instances)].map((i) => [i.id, i]));

    // Rows selected in Onshape's assembly tree ("related-highlight" = one of its faces/edges was clicked). Their data-id
    // is the instance id, except a Part Studio inserted as a whole, which has its own id: matched by the studio's name.
    // shortcut: reads Onshape's page, not an API, so a UI update can break it (then nothing is preselected).
    const rows = [...document.querySelectorAll(".os-list-item.is-instance.selected, .os-list-item.is-instance.related-highlight")];
    const marked = new Set(rows.map((r) => r.getAttribute("data-id")));
    const markedStudios = new Set(rows.filter((r) => r.getAttribute("feature-type") === "parametricPartStudio")
      .map((r) => r.querySelector(".os-list-item-name")?.textContent.trim().replace(/\s*<\d+>$/, "")));
    const studioNames = new Map(els.map((e) => [e.id, e.name]));
    const deepest = (occ) => occ.path.findLastIndex((id) => marked.has(id));
    // A selected sub-assembly with selected rows inside it: only the inner ones count.
    const outer = new Set();
    for (const occ of def.rootAssembly.occurrences) {
      for (let j = 0; j < deepest(occ); j++) if (marked.has(occ.path[j])) outer.add(occ.path.slice(0, j + 1).join("/"));
    }
    const isSelected = (occ, i) => {
      const h = deepest(occ);
      if (h >= 0) return !outer.has(occ.path.slice(0, h + 1).join("/"));
      return i.documentId === d.did && markedStudios.has(studioNames.get(i.elementId));
    };

    const unique = new Map();
    for (const occ of def.rootAssembly.occurrences) {  // every placed copy, also inside sub-assemblies
      const i = insts.get(occ.path.at(-1));
      if (!i || i.type !== "Part" || i.suppressed || i.isStandardContent) continue;  // standard content = bought fasteners
      const key = [i.documentId, i.elementId, i.partId, i.fullConfiguration].join("|");
      if (unique.has(key)) {
        unique.get(key).count++;
        unique.get(key).selected ||= isSelected(occ, i);
        continue;
      }
      // Parts from this document export from what you're viewing; linked parts from their pinned version.
      const ver = i.documentId === d.did ? here : i.documentVersion ? `v/${i.documentVersion}` : `m/${i.documentMicroversion}`;
      unique.set(key, {
        name: i.name.replace(/\s*<\d+>$/, ""), count: 1, selected: isSelected(occ, i),
        src: { base: `/api/v9/partstudios/d/${i.documentId}/${ver}/e/${i.elementId}`, partId: i.partId, configuration: i.fullConfiguration },
      });
    }
    parts = [{ name: studio, whole: true, count: 1, src: { base: `/api/v9/assemblies/d/${d.did}/${here}/e/${d.eid}` } }, ...unique.values()];
  } else {
    const r = await fetch(`/api/v9/parts/d/${d.did}/${here}/e/${d.eid}`);
    if (!r.ok) throw new Error(`Listing parts failed (${r.status}). Is this a Part Studio or Assembly?`);
    parts = (await r.json()).filter((p) => ["solid", "composite"].includes(p.bodyType))
      .map((p) => ({ name: p.name, count: 1, src: { base: `/api/v9/partstudios/d/${d.did}/${here}/e/${d.eid}`, partId: p.partId } }));
  }

  // Names for the export folder; any failure falls back to ids so export still works.
  const [docName, version] = await Promise.all([
    json(`/api/v9/documents/${d.did}`).then((x) => x.name).catch(() => d.did),
    d.wvm === "v" ? json(`/api/v9/documents/d/${d.did}/versions/${d.wvmid}`).then((x) => x.name).catch(() => d.wvmid)
      : d.wvm === "w" ? workspaceVersion().catch(() => "workspace") : "microversion",
  ]);

  // A workspace has no name of its own: use the newest version, marked "+edits" if the workspace changed since.
  // shortcut: newest version across all branches, use the workspace's own parent version if you work with branches.
  async function workspaceVersion() {
    const [versions, workspaces] = await Promise.all([
      json(`/api/v9/documents/d/${d.did}/versions`),
      json(`/api/v9/documents/d/${d.did}/workspaces`),
    ]);
    if (!versions.length) return "no version";
    const latest = versions.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
    const ws = workspaces.find((w) => w.id === d.wvmid);
    return ws && ws.microversion === latest.microversion ? latest.name : `${latest.name}+edits`;
  }
  // Parts selected in Onshape's parts list: "selected" = the whole part, "related-highlight" = one of its faces/edges.
  // shortcut: reads Onshape's page, not an API, so a UI update can break it (then nothing is preselected).
  const picked = new Set([...document.querySelectorAll(
    ".part-list-container .os-list-item.selected, .part-list-container .os-list-item.related-highlight",
  )].map((e) => e.querySelector(".os-part-list-name")?.textContent.trim()));
  for (const p of parts) if (!el || el.elementType !== "ASSEMBLY") p.selected = picked.has(p.name);  // by name: same-named parts are picked together
  return { ok: parts, folder: [docName, studio, version] };
  } catch (e) { return { err: e.message }; }
}
