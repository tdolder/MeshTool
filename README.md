# MeshTool

Mesh-editor voor 3D-printen: STL/OBJ/3MF openen, analyseren en repareren, Make Solid, knippen (ook schuin), booleans, uithollen, tekst of nummers aanbrengen, sculpten en schalen zoals in een slicer.

Gebouwd met Three.js en [Tauri](https://tauri.app) als desktop-app voor macOS en Windows.

## Downloaden

Kijk onder [Releases](../../releases) voor de nieuwste versie.

- **Mac (Apple Silicon, M1 of nieuwer):** `MeshTool_x.y.z_aarch64.dmg`
- **Windows 10/11:** `MeshTool_x.y.z_x64_en-US.msi` of `MeshTool_x.y.z_x64-setup.exe`

### Mac: de eerste keer openen

De app is niet ondertekend met een Apple Developer-certificaat, dus macOS waarschuwt bij de eerste start.

1. Open het `.dmg` en sleep MeshTool naar Programma's.
2. Dubbelklik MeshTool. Je krijgt de melding dat Apple de app niet kan controleren. Klik op **Gereed**.
3. Ga naar **Systeeminstellingen > Privacy en beveiliging**, scrol naar beneden en klik bij MeshTool op **Open toch**.

Meldt macOS dat de app "beschadigd" is, voer dan in Terminal uit:

```
xattr -cr /Applications/MeshTool.app
```

### Windows

Windows SmartScreen kan waarschuwen omdat de installer niet ondertekend is. Klik op **Meer informatie > Toch uitvoeren**.

## Zelf bouwen

Vereist Node.js 20+ en Rust.

```
npm ci
npm run build          # frontend -> app-dist/ en dist/MeshTool.html
npm run tauri build    # desktop-app voor dit platform
```

Op een Mac zonder Node kan ook `bash build-mac.sh` (bouwt en installeert in /Programma's, met MeshTool als standaard-app voor .stl).

## Nieuwe versie uitbrengen

1. Verhoog `version` in `src-tauri/tauri.conf.json` (en `src-tauri/Cargo.toml`).
2. Commit, en push een tag: `git tag v1.0.1 && git push origin v1.0.1`.
3. GitHub Actions bouwt de Mac- en Windows-versie en zet ze in een nieuwe Release.
