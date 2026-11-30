# Onshape to slicer exporter (Bambu Studio, OrcaSlicer, PrusaSlicer, Cura and more)

A Chrome and Firefox extension that exports parts from the Onshape Part Studio or Assembly you have open and sends them straight to your slicer (**Bambu Studio, OrcaSlicer, PrusaSlicer, UltiMaker Cura, Creality Print, ElegooSlicer, Anycubic Slicer Next, QIDI Studio, Snapmaker Orca, SuperSlicer or ideaMaker**), like Fusion's "Send to 3D print utility". You can also save them into a tidy folder tree, or anywhere you choose.

<img src="docs/popup.png" width="300" alt="Extension popup: part list, format and action choices">

> **Beta.** Linux with Bambu Studio is tested (Ubuntu, Chrome, Flatpak). The other slicers are new and untested; if one isn't found, set its environment variable. **Windows and macOS support is new and not yet tested on real machines.** Bug reports are very welcome.

## Features

- Pick which parts to export; each part becomes its own file. Parts you selected in Onshape (the part, or any face of it) are ticked automatically.
- Keyboard shortcut **Alt+Shift+E**: exports the selected parts straight away with the format, slicer and action you last used, without opening the popup. Change it in Settings.
- **Assemblies:** export every unique part once (with how many copies the assembly uses), or the whole assembly as one positioned file. Bought fasteners (standard content) are left out.
- Formats: **3MF** and **STL** (millimetres, with the mesh quality from Settings), **STEP**, plus IGES and Parasolid for other CAD tools.
- Slicers: Bambu Studio, OrcaSlicer, PrusaSlicer, UltiMaker Cura, Creality Print, ElegooSlicer, Anycubic Slicer Next, QIDI Studio, Snapmaker Orca, SuperSlicer and ideaMaker (Cura and ideaMaker open STL and 3MF, not STEP). The popup shows the first four; turn on the others in Settings, which also shows which ones are installed.
- Then:
  - **Open + Save:** open in the slicer and keep a copy in the folder tree
  - **Open:** open in the slicer only
  - **Save:** folder tree only
  - **Save as…:** pick any folder
- Folder tree: `Downloads/onshape-export/<document>/<part studio>/<date>_<version>/`. Exporting the same version again moves the older files into `archive/<export time>/` instead of overwriting them.
- Keeps running if you close the popup; the toolbar icon shows `…` / `✓` / `!`.
- Uses your normal Onshape login. No API keys needed.
- Settings page (⚙ in the popup): export folder, which slicers to show, date in folder names, archive or overwrite, STL/3MF mesh quality, and how long temporary files are kept.

## Install

You need Firefox (128 or newer) or a Chromium-based browser (Chrome, Edge, Brave, Chromium), Python 3 and at least one of the slicers.

### Windows

1. Install Python 3 from [python.org](https://www.python.org/downloads/) (keep the "py launcher" option ticked).
2. Download this repo (**Code → Download ZIP**) and unzip it somewhere permanent, e.g. `Documents\onshape-slicer-export`.
3. Double-click **`install.bat`**.
4. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and pick the `onshape-exporter` folder.

Slicers are found in their default install folders. If yours is elsewhere, set its environment variable (`BAMBU_STUDIO`, `ORCA_SLICER`, `PRUSA_SLICER`, `ULTIMAKER_CURA`, `CREALITY_PRINT`, `ELEGOO_SLICER`, `ANYCUBIC_SLICER`, `QIDI_STUDIO`, `SNAPMAKER_ORCA`, `SUPER_SLICER` or `IDEAMAKER`) to the full path of its `.exe`.

### macOS

1. Install Python 3 from [python.org](https://www.python.org/downloads/) (the built-in `python3` often only offers to install developer tools).
2. In Terminal:
   ```bash
   git clone https://github.com/Globiii/onshape-slicer-export.git ~/onshape-slicer-export
   cd ~/onshape-slicer-export
   ./install.sh
   ```
3. Load the `onshape-exporter` folder as an unpacked extension (see the Windows steps).

Slicers are found in `/Applications` or `~/Applications`. The first export may make macOS ask whether the slicer may access your Downloads folder; allow it.

### Linux

```bash
git clone https://github.com/Globiii/onshape-slicer-export.git
cd onshape-slicer-export
./install.sh
```

Then load the `onshape-exporter` folder as an unpacked extension. "Save as…" uses `zenity` (preinstalled on Ubuntu). Slicers are found as a Flatpak, a snap/distro package on your PATH, or an AppImage in `~/Applications`; otherwise set its environment variable (`BAMBU_STUDIO`, `ORCA_SLICER`, `PRUSA_SLICER`, `ULTIMAKER_CURA`, `CREALITY_PRINT`, `ELEGOO_SLICER`, `ANYCUBIC_SLICER`, `QIDI_STUDIO`, `SNAPMAKER_ORCA`, `SUPER_SLICER` or `IDEAMAKER`) to its path.

### Firefox

Run the installer for your OS as above (it registers the helper with Firefox too), then:

- **Quick try:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick `onshape-exporter/manifest.json`. Firefox removes it when it restarts.
- **Permanent:** install the signed `.xpi` from the [Releases](https://github.com/Globiii/onshape-slicer-export/releases) page (drag it into Firefox). It updates itself when a new version is released.

With the Ubuntu snap Firefox, the first export may ask you to allow the extension to run a helper program; allow it.

### What the installer does

It registers a small helper (`bambu_host.py`) with your browsers. Browsers can't write into your folders or start programs themselves, so the helper does that. It only accepts messages from this extension, and it only writes 3D/CAD files into the export folder or the folder you pick. If you move the folder, run the installer again.

## How it works

The popup runs Onshape API calls inside your open Onshape tab, so they use your existing session. Each part is exported through Onshape's translation service, and the files are passed to the helper over Chrome native messaging. Onshape writes 3MF in metres as a ZIP64 archive, which some slicers misread, and its STL export ignores the quality setting. So both STL and 3MF are exported as 3MF and rewritten by the extension: a plain 3MF in millimetres, or a binary STL in millimetres built from that mesh.

## Uninstall

Remove the extension in your browser, then run `python install.py --uninstall` (Windows: `py install.py --uninstall`).

## Disclaimer

Unofficial hobby project. Not affiliated with or endorsed by Onshape / PTC Inc., Bambu Lab, the OrcaSlicer project, Prusa Research, UltiMaker, Creality, Elegoo, Anycubic, QIDI, Snapmaker, the SuperSlicer project or Raise3D. Use at your own risk.

## License

MIT, see [LICENSE](LICENSE).
