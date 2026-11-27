// MeshTool – moderne mesh-editor voor 3D-printen
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import * as M from './meshops.js';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import fontJSON from 'three/examples/fonts/helvetiker_bold.typeface.json';

THREE.Mesh.prototype.raycast = acceleratedRaycast;
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const V3 = THREE.Vector3;
const fmt = (n, d = 2) => (Math.abs(n) < 1e-9 ? 0 : n).toLocaleString('nl-NL', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtInt = (n) => n.toLocaleString('nl-NL');

// ---------------- Scène ----------------
const viewport = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const bgColor = () => getComputedStyle(document.documentElement).getPropertyValue('--viewport').trim() || '#1d2026';
scene.background = new THREE.Color(bgColor());

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 50000);
camera.up.set(0, 0, 1);
camera.position.set(260, -300, 230);
scene.add(camera);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 20);
controls.enableDamping = true;
controls.dampingFactor = 0.15;
controls.screenSpacePanning = true;

const hemi = new THREE.HemisphereLight(0xffffff, 0x3a3f48, 1.6);
hemi.position.set(0, 0, 1);
scene.add(hemi);
const head = new THREE.DirectionalLight(0xffffff, 1.7);
head.position.set(0.4, 0.6, 1);
camera.add(head);
const key = new THREE.DirectionalLight(0xffffff, 0.6);
key.position.set(-1, -0.5, 2);
scene.add(key);

// Printbed
const bed = new THREE.Group();
scene.add(bed);
const view = { flat: false, wire: false, bedX: 220, bedY: 220, showBed: true };
function buildBed() {
  bed.clear();
  const { bedX: X, bedY: Y } = view;
  const minor = [], major = [];
  for (let x = -X / 2; x <= X / 2 + 1e-6; x += 10) ((Math.round(x) % 50 === 0) ? major : minor).push(x, -Y / 2, 0, x, Y / 2, 0);
  for (let y = -Y / 2; y <= Y / 2 + 1e-6; y += 10) ((Math.round(y) % 50 === 0) ? major : minor).push(-X / 2, y, 0, X / 2, y, 0);
  const mk = (arr, color, op) => {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op }));
  };
  bed.add(mk(minor, 0x8a93a3, 0.16), mk(major, 0x8a93a3, 0.32));
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(X, Y), new THREE.MeshBasicMaterial({ color: 0x6b7487, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
  plate.renderOrder = -1;
  bed.add(plate);
  const border = mk([-X / 2, -Y / 2, 0, X / 2, -Y / 2, 0, X / 2, -Y / 2, 0, X / 2, Y / 2, 0, X / 2, Y / 2, 0, -X / 2, Y / 2, 0, -X / 2, Y / 2, 0, -X / 2, -Y / 2, 0], 0x9aa4b5, 0.7);
  bed.add(border);
  const ax = (to, c) => mk([0, 0, 0.02, ...to], c, 0.9);
  bed.add(ax([25, 0, 0.02], 0xff5a5a), ax([0, 25, 0.02], 0x5adc78), ax([0, 0, 25], 0x5a8cff));
  bed.visible = view.showBed;
}
buildBed();

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
resize();

// ---------------- Objecten ----------------
let objects = [];
let selected = null;
let uidCounter = 1;
const palette = [0x9fb4d6, 0xd6b49f, 0xa8d69f, 0xd69fc8, 0xd6d29f, 0x9fd6d2];
const SEL_EMISSIVE = new THREE.Color(0x1f3b78);

function makeMaterial(color) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, flatShading: view.flat, wireframe: view.wire, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  // 'auto smooth': bij scherpe randen (bijv. gegraveerde letters) de vlaknormaal gebruiken
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
    {
      vec3 fN = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
      if ( dot( fN, normal ) < 0.0 ) fN = -fN;
      if ( dot( fN, normal ) < 0.94 ) { normal = fN; nonPerturbedNormal = fN; }
    }`);
  };
  m.customProgramCacheKey = () => 'autosmooth';
  return m;
}

function createMesh(geometry, name, color) {
  const mesh = new THREE.Mesh(geometry, makeMaterial(color));
  mesh.userData = { uid: uidCounter++, name, color };
  return mesh;
}

function addMesh(mesh) {
  scene.add(mesh);
  objects.push(mesh);
  return mesh;
}

// Nieuwe geometrie in wereldcoördinaten -> mesh met oorsprong in het midden
function placeWorldGeometry(g, name, color) {
  g.computeBoundingBox();
  const c = g.boundingBox.getCenter(new V3());
  g.translate(-c.x, -c.y, -c.z);
  g.computeBoundingBox(); g.computeBoundingSphere();
  const mesh = createMesh(g, name, color ?? palette[objects.length % palette.length]);
  mesh.position.copy(c);
  return addMesh(mesh);
}

function worldGeometry(mesh) {
  mesh.updateMatrixWorld(true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', mesh.geometry.attributes.position.clone());
  g.setIndex(mesh.geometry.index.clone());
  g.applyMatrix4(mesh.matrixWorld);
  if (mesh.matrixWorld.determinant() < 0) M.flipIndex(g);
  g.computeVertexNormals();
  return g;
}

function hasRotScale(mesh) {
  return mesh.quaternion.angleTo(new THREE.Quaternion()) > 1e-9 || mesh.scale.distanceTo(new V3(1, 1, 1)) > 1e-9;
}

// Transformatie inbakken in de geometrie (nieuwe geometrie, oorsprong blijft het midden)
function bake(mesh) {
  const g = worldGeometry(mesh);
  g.computeBoundingBox();
  const c = g.boundingBox.getCenter(new V3());
  g.translate(-c.x, -c.y, -c.z);
  g.computeBoundingBox(); g.computeBoundingSphere();
  setGeometry(mesh, g);
  mesh.position.copy(c); mesh.quaternion.identity(); mesh.scale.set(1, 1, 1);
  mesh.updateMatrixWorld(true);
}

function setGeometry(mesh, g) {
  clearOverlay(mesh);
  mesh.geometry = g;
  sculpt.adj = null;
}

function removeMesh(mesh) {
  clearOverlay(mesh);
  scene.remove(mesh);
  mesh.material.dispose();
  objects = objects.filter((o) => o !== mesh);
  if (selected === mesh) select(null);
}

function select(mesh) {
  selected = mesh;
  for (const o of objects) o.material.emissive.copy(o === mesh ? SEL_EMISSIVE : new THREE.Color(0));
  updateGizmo();
  refreshUI();
}

function worldBox(mesh) {
  mesh.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(mesh, true);
}

function dropToBed(mesh) {
  const b = worldBox(mesh);
  mesh.position.z -= b.min.z;
}

// ---------------- Geschiedenis (ongedaan maken) ----------------
const undoStack = [], redoStack = [];
const MAX_UNDO = 40;

function snapshot() {
  return {
    sel: selected?.userData.uid ?? null,
    objs: objects.map((m) => ({
      ud: { ...m.userData }, geom: m.geometry, visible: m.visible,
      pos: m.position.clone(), quat: m.quaternion.clone(), scale: m.scale.clone(),
    })),
  };
}

function referencedGeoms() {
  const s = new Set(objects.map((o) => o.geometry));
  for (const st of [undoStack, redoStack]) for (const snap of st) for (const o of snap.objs) s.add(o.geom);
  return s;
}

function disposeDropped(snaps) {
  const live = referencedGeoms();
  for (const snap of snaps) for (const o of snap.objs) if (!live.has(o.geom)) { o.geom.disposeBoundsTree?.(); o.geom.dispose(); }
}

function pushUndo() {
  undoStack.push(snapshot());
  const dropped = [];
  while (undoStack.length > MAX_UNDO) dropped.push(undoStack.shift());
  dropped.push(...redoStack.splice(0));
  disposeDropped(dropped);
  updateUndoButtons();
}

// Een geometrie die we ter plekke gaan aanpassen loskoppelen van de geschiedenis
function detachFromHistory(mesh) {
  const g = mesh.geometry;
  let copy = null;
  for (const st of [undoStack, redoStack]) for (const snap of st) for (const o of snap.objs) {
    if (o.geom === g) { copy ??= g.clone(); o.geom = copy; }
  }
}

function restore(snap) {
  for (const m of objects) { clearOverlay(m); scene.remove(m); m.material.dispose(); }
  objects = [];
  let sel = null;
  for (const o of snap.objs) {
    const mesh = new THREE.Mesh(o.geom, makeMaterial(o.ud.color));
    mesh.userData = { ...o.ud };
    mesh.visible = o.visible;
    mesh.position.copy(o.pos); mesh.quaternion.copy(o.quat); mesh.scale.copy(o.scale);
    addMesh(mesh);
    if (o.ud.uid === snap.sel) sel = mesh;
  }
  sculpt.adj = null;
  select(sel);
}

function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  updateUndoButtons();
  toast('Ongedaan gemaakt');
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  updateUndoButtons();
  toast('Opnieuw uitgevoerd');
}
function updateUndoButtons() {
  $('#btnUndo').disabled = !undoStack.length;
  $('#btnRedo').disabled = !redoStack.length;
}

// ---------------- UI-hulpmiddelen ----------------
function toast(msg, kind = 'info', ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

async function busy(msg, fn) {
  $('#busyText').textContent = msg;
  $('#busy').classList.add('show');
  await new Promise((r) => setTimeout(r, 40));
  try { return await fn(); }
  catch (e) { console.error(e); toast('Er ging iets mis: ' + (e.message || e), 'error', 5000); }
  finally { $('#busy').classList.remove('show'); }
}

function needSelection() {
  if (!selected) { toast('Selecteer eerst een object', 'warn'); return false; }
  return true;
}

const num = (id) => parseFloat(String($(id).value).replace(',', '.'));

// ---------------- Laden ----------------
const stlLoader = new STLLoader(), objLoader = new OBJLoader(), mfLoader = new ThreeMFLoader();

function collectGeometry(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes?.position) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', o.geometry.attributes.position.clone());
      if (o.geometry.index) g.setIndex(o.geometry.index.clone());
      g.applyMatrix4(o.matrixWorld);
      parts.push(g.index ? g.toNonIndexed() : g);
    }
  });
  if (!parts.length) throw new Error('Geen geometrie gevonden in bestand');
  return parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
}

async function loadFile(file) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = file.name.split('.').pop().toLowerCase();
  const buf = await file.arrayBuffer();
  let raw;
  if (ext === 'stl') raw = stlLoader.parse(buf);
  else if (ext === 'obj') raw = collectGeometry(objLoader.parse(new TextDecoder().decode(buf)));
  else if (ext === '3mf') raw = collectGeometry(mfLoader.parse(buf));
  else throw new Error('Onbekend bestandstype: .' + ext);
  const g = M.cleanGeometry(raw, 1e-5);
  raw.dispose();
  return { g, name };
}

async function openFiles(files) {
  files = [...files].filter((f) => /\.(stl|obj|3mf)$/i.test(f.name));
  if (!files.length) { toast('Kies een .stl-, .obj- of .3mf-bestand', 'warn'); return; }
  await busy('Bestand laden…', async () => {
    pushUndo();
    let last = null, offsetX = 0;
    for (const f of files) {
      const { g, name } = await loadFile(f);
      const mesh = placeWorldGeometry(g, name);
      last = mesh;
      if (!$('#vDropOpen').checked) continue; // originele coördinaten behouden (zoals MeshMixer)
      // midden op het bed, op de bodem
      const b = worldBox(mesh);
      const w = b.max.x - b.min.x;
      mesh.position.x -= (b.min.x + b.max.x) / 2 - offsetX;
      mesh.position.y -= (b.min.y + b.max.y) / 2;
      mesh.position.z -= b.min.z;
      offsetX += w + 10;
      last = mesh;
    }
    if (files.length > 1 && $('#vDropOpen').checked) { // groep centreren
      const shift = (offsetX - 10) / 2 - (worldBox(objects[objects.length - files.length]).max.x - worldBox(objects[objects.length - files.length]).min.x) / 2;
      for (const m of objects.slice(-files.length)) m.position.x -= shift;
    }
    select(last);
    frameAll();
    toast(`${files.length === 1 ? last.userData.name : files.length + ' bestanden'} geladen (${fmtInt(last.geometry.index.count / 3)} driehoeken)`, 'ok');
  });
}

$('#btnOpen').onclick = () => openDialog();
$('#emptyOpen').onclick = () => openDialog();
$('#fileInput').onchange = (e) => { openFiles(e.target.files); e.target.value = ''; };
viewport.addEventListener('dragover', (e) => { e.preventDefault(); viewport.classList.add('drag'); });
viewport.addEventListener('dragleave', () => viewport.classList.remove('drag'));
viewport.addEventListener('drop', (e) => { e.preventDefault(); viewport.classList.remove('drag'); openFiles(e.dataTransfer.files); });

// ---------------- Exporteren ----------------
// Naam wijzigen: dubbelklik in de objectenlijst (zonder prompt(), werkt ook in de app)
$('#objList').addEventListener('dblclick', (e) => {
  const li = e.target.closest('li[data-uid]');
  if (!li) return;
  const o = objects.find((m) => String(m.userData.uid) === li.dataset.uid);
  if (!o) return;
  const nm = li.querySelector('.nm');
  const inp = document.createElement('input');
  inp.type = 'text'; inp.value = o.userData.name; inp.className = 'rename';
  nm.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = (save) => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (save && v && v !== o.userData.name) { pushUndo(); o.userData.name = v; }
    refreshUI();
  };
  inp.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
  inp.addEventListener('click', (ev) => ev.stopPropagation());
});

// ---------------- Desktop-app (Tauri) ----------------
const TAURI = window.__TAURI__ || null;
function openDialog() {
  if (!TAURI) { $('#fileInput').click(); return; }
  TAURI.core.invoke('pick_files').then((p) => { if (p.length) openPaths(p); }).catch((e) => toast(String(e), 'error'));
}
async function openPaths(paths) {
  const files = [];
  for (const p of paths) {
    try {
      const buf = await TAURI.core.invoke('read_file', { path: p });
      files.push(new File([buf], p.split(/[\\/]/).pop()));
    } catch (e) { toast(String(e), 'error', 5000); }
  }
  if (files.length) openFiles(files);
}
if (TAURI) {
  document.documentElement.classList.add('desktop');
  const pull = async () => { const p = await TAURI.core.invoke('take_pending_files'); if (p.length) openPaths(p); };
  TAURI.event.listen('open-files', pull);
  setTimeout(pull, 50);
  const actions = {
    open: () => openDialog(),
    'export-stl': () => exportSTL(!selected),
    'export-stl-all': () => exportSTL(true),
    'export-obj': () => exportOBJ(!selected),
    undo: () => undo(), redo: () => redo(),
    duplicate: () => $('#objDup').click(),
    delete: () => deleteSelected(),
    'view-fit': () => frameAll(), 'view-top': () => $('#viewTop').click(),
    'view-front': () => $('#viewFront').click(), 'view-iso': () => $('#viewIso').click(),
    help: () => $('#help').classList.add('show'),
  };
  TAURI.event.listen('menu', (e) => {
    // ⌘Z in een invoerveld: gewoon tekst ongedaan maken
    if ((e.payload === 'undo' || e.payload === 'redo') && document.activeElement?.matches('input[type=text], input[type=number]')) {
      document.execCommand(e.payload);
      return;
    }
    actions[e.payload]?.();
  });
}

async function download(data, filename, type) {
  if (TAURI) {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new TextEncoder().encode(data);
    try {
      const path = await TAURI.core.invoke('save_file', bytes, { headers: { 'x-file-name': encodeURIComponent(filename) } });
      if (path) toast('Opgeslagen: ' + path.split('/').pop(), 'ok');
    } catch (e) { toast('Opslaan mislukt: ' + e, 'error', 5000); }
    return;
  }
  const blob = new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function exportTargets(all) {
  const list = all ? objects.filter((o) => o.visible) : (selected ? [selected] : []);
  if (!list.length) toast(all ? 'Er zijn geen zichtbare objecten' : 'Selecteer eerst een object', 'warn');
  return list;
}
function exportSTL(all) {
  const list = exportTargets(all); if (!list.length) return;
  const geoms = list.map(worldGeometry);
  download(M.writeSTL(geoms), (list.length === 1 ? list[0].userData.name : 'meshtool-scene') + '.stl', 'model/stl');
  geoms.forEach((g) => g.dispose());
  if (!TAURI) toast('STL opgeslagen in je Downloads', 'ok');
}
function exportOBJ(all) {
  const list = exportTargets(all); if (!list.length) return;
  const items = list.map((m) => ({ name: m.userData.name, geometry: worldGeometry(m) }));
  download(M.writeOBJ(items), (list.length === 1 ? list[0].userData.name : 'meshtool-scene') + '.obj', 'text/plain');
  if (!TAURI) toast('OBJ opgeslagen in je Downloads', 'ok');
}
$('#btnExport').onclick = (e) => { e.stopPropagation(); $('#exportMenu').classList.toggle('show'); };
document.addEventListener('click', () => $('#exportMenu').classList.remove('show'));
$('#exSTLsel').onclick = () => exportSTL(false);
$('#exSTLall').onclick = () => exportSTL(true);
$('#exOBJsel').onclick = () => exportOBJ(false);
$('#exOBJall').onclick = () => exportOBJ(true);

// ---------------- Camera ----------------
function frameBox(box) {
  if (box.isEmpty()) box = new THREE.Box3(new V3(-60, -60, 0), new V3(60, 60, 60));
  const c = box.getCenter(new V3()), r = box.getSize(new V3()).length() / 2 || 50;
  const dir = camera.position.clone().sub(controls.target).normalize();
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.1;
  controls.target.copy(c);
  camera.position.copy(c).addScaledVector(dir, dist);
  camera.near = dist / 500; camera.far = dist * 50; camera.updateProjectionMatrix();
}
function frameAll() {
  const b = new THREE.Box3();
  for (const o of objects) if (o.visible) b.union(worldBox(o));
  frameBox(b);
}
function frameSelected() { selected ? frameBox(worldBox(selected)) : frameAll(); }
function setViewDir(dir) {
  const d = controls.target.distanceTo(camera.position);
  camera.position.copy(controls.target).addScaledVector(dir.normalize(), d);
}
$('#viewTop').onclick = () => setViewDir(new V3(0, -0.0001, 1));
$('#viewFront').onclick = () => setViewDir(new V3(0, -1, 0.0001));
$('#viewSide').onclick = () => setViewDir(new V3(1, 0, 0.0001));
$('#viewIso').onclick = () => setViewDir(new V3(1, -1.15, 0.9));
$('#viewFit').onclick = frameAll;

// ---------------- Gereedschappen ----------------
let tool = 'objects';
const tc = new TransformControls(camera, renderer.domElement);
tc.setSize(0.9);
scene.add(tc.getHelper());
let tcStartSnap = null;
tc.addEventListener('dragging-changed', (e) => {
  controls.enabled = !e.value;
  if (e.value) { tcStartSnap = snapshot(); }
  else if (tcStartSnap) {
    // geschiedenis bijhouden
    undoStack.push(tcStartSnap); tcStartSnap = null;
    disposeDropped(redoStack.splice(0)); updateUndoButtons();
    if (tc.object === cutPlane) syncCutFromPlane();
    refreshUI();
  }
});
tc.addEventListener('objectChange', () => { if (tc.object === cutPlane) syncCutFromPlane(); else refreshTransformFields(); });

function updateGizmo() {
  tc.detach();
  if (tool === 'transform' && selected && selected.visible) { tc.attach(selected); tc.setMode(transformMode); }
  else if (tool === 'cut' && selected && $('#cutFree').checked) { tc.attach(cutPlane); tc.setMode('rotate'); }
  cutPlane.visible = tool === 'cut' && !!selected;
  if (tool === 'cut') updateCutPlane(); else { arrow.visible = false; clearCutPreview(); }
  brushCursor.visible = false;
}

function setTool(t) {
  tool = t;
  $$('#tools button').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  $$('.tool').forEach((s) => s.classList.toggle('show', s.dataset.tool === t));
  pickFaceMode = false;
  textPickMode = false;
  if (t !== 'text') clearTextPreview();
  viewport.classList.toggle('sculpting', t === 'sculpt');
  updateGizmo();
  refreshUI();
}
$$('#tools button').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));

// ---------------- Objectenpaneel ----------------
function refreshObjectList() {
  const ul = $('#objList');
  ul.innerHTML = '';
  if (!objects.length) { ul.innerHTML = '<li class="empty">Nog geen objecten. Open een STL-bestand of sleep het hierheen.</li>'; }
  for (const o of objects) {
    const li = document.createElement('li');
    li.className = o === selected ? 'sel' : '';
    const sw = '#' + o.userData.color.toString(16).padStart(6, '0');
    li.innerHTML = `<span class="sw" style="background:${sw}"></span><span class="nm"></span><span class="tc">${fmtInt(o.geometry.index.count / 3)}</span><button class="eye" title="Zichtbaar">${o.visible ? '◉' : '○'}</button>`;
    li.querySelector('.nm').textContent = o.userData.name;
    li.dataset.uid = o.userData.uid;
    li.onclick = () => { if (selected !== o) select(o); };
    li.querySelector('.eye').onclick = (e) => { e.stopPropagation(); o.visible = !o.visible; updateGizmo(); refreshUI(); };
    ul.appendChild(li);
  }
}

$('#objDup').onclick = () => {
  if (!needSelection()) return;
  pushUndo();
  const m = createMesh(selected.geometry.clone(), selected.userData.name + ' kopie', palette[objects.length % palette.length]);
  m.position.copy(selected.position); m.quaternion.copy(selected.quaternion); m.scale.copy(selected.scale);
  m.position.x += worldBox(selected).getSize(new V3()).x + 5;
  addMesh(m); select(m);
};
$('#objDel').onclick = () => deleteSelected();
function deleteSelected() {
  if (!needSelection()) return;
  pushUndo();
  removeMesh(selected);
  select(objects[objects.length - 1] ?? null);
}
$('#objCombine').onclick = () => {
  const vis = objects.filter((o) => o.visible);
  if (vis.length < 2) return toast('Er moeten minstens twee zichtbare objecten zijn', 'warn');
  busy('Combineren…', () => {
    pushUndo();
    const geoms = vis.map(worldGeometry).map((g) => { g.deleteAttribute('normal'); return g; });
    const merged = M.cleanGeometry(mergeGeometries(geoms, false), 1e-6);
    const name = vis[0].userData.name + ' (gecombineerd)';
    vis.forEach(removeMesh);
    select(placeWorldGeometry(merged, name));
    toast(`${vis.length} objecten gecombineerd tot één`, 'ok');
  });
};
$('#objSplit').onclick = () => {
  if (!needSelection()) return;
  busy('Scheiden…', () => {
    const g = worldGeometry(selected);
    const groups = M.shells(g);
    if (groups.length < 2) return toast('Dit object bestaat uit één deel', 'info');
    pushUndo();
    const name = selected.userData.name;
    removeMesh(selected);
    let last;
    groups.forEach((grp, i) => { last = placeWorldGeometry(M.subsetGeometry(g, grp), `${name} deel ${i + 1}`); });
    select(last);
    toast(`Gescheiden in ${groups.length} delen`, 'ok');
  });
};

function addPrimitive(kind) {
  let g;
  const s = num('#primSize') || 20;
  if (kind === 'box') g = new THREE.BoxGeometry(s, s, s);
  else if (kind === 'cyl') { g = new THREE.CylinderGeometry(s / 2, s / 2, s, 64); g.rotateX(Math.PI / 2); }
  else if (kind === 'sphere') g = new THREE.SphereGeometry(s / 2, 64, 32);
  else if (kind === 'cone') { g = new THREE.ConeGeometry(s / 2, s, 64); g.rotateX(Math.PI / 2); }
  pushUndo();
  const clean = M.cleanGeometry(g, 1e-5); g.dispose();
  const names = { box: 'Kubus', cyl: 'Cilinder', sphere: 'Bol', cone: 'Kegel' };
  const m = placeWorldGeometry(clean, names[kind]);
  if (selected) { const b = worldBox(selected); m.position.set(b.max.x + s / 2 + 5, (b.min.y + b.max.y) / 2, 0); }
  dropToBed(m);
  select(m);
}
$$('[data-prim]').forEach((b) => (b.onclick = () => addPrimitive(b.dataset.prim)));

// ---------------- Transformeren ----------------
let transformMode = 'translate';
let pickFaceMode = false;
function setTransformMode(m) {
  transformMode = m;
  $$('[data-tmode]').forEach((b) => b.classList.toggle('active', b.dataset.tmode === m));
  if (tc.object && tc.object !== cutPlane) tc.setMode(m);
}
$$('[data-tmode]').forEach((b) => (b.onclick = () => setTransformMode(b.dataset.tmode)));

function refreshTransformFields() {
  const dis = !selected;
  $$('.tool[data-tool=transform] input').forEach((i) => { if (i.type !== 'checkbox') i.disabled = dis; });
  if (!selected) return;
  const p = selected.position, r = new THREE.Euler().setFromQuaternion(selected.quaternion, 'XYZ');
  const set = (id, v, d = 2) => { const el = $(id); if (document.activeElement !== el) el.value = (+v.toFixed(d)).toString(); };
  set('#tPosX', p.x); set('#tPosY', p.y); set('#tPosZ', p.z);
  set('#tRotX', THREE.MathUtils.radToDeg(r.x), 1); set('#tRotY', THREE.MathUtils.radToDeg(r.y), 1); set('#tRotZ', THREE.MathUtils.radToDeg(r.z), 1);
  const s = worldBox(selected).getSize(new V3());
  set('#tSizeX', s.x); set('#tSizeY', s.y); set('#tSizeZ', s.z);
  const o = origSize(selected), l = localSize(selected);
  set('#tPctX', l.x / o.x * 100, 1); set('#tPctY', l.y / o.y * 100, 1); set('#tPctZ', l.z / o.z * 100, 1);
}

function applyTransformField(e) {
  if (!selected) return;
  const id = e.target.id;
  const v = num('#' + id);
  if (!isFinite(v)) return refreshTransformFields();
  pushUndo();
  if (id.startsWith('tPos')) selected.position[id.slice(-1).toLowerCase()] = v;
  if (id.startsWith('tRot')) {
    const r = new V3(num('#tRotX'), num('#tRotY'), num('#tRotZ')).multiplyScalar(Math.PI / 180);
    selected.quaternion.setFromEuler(new THREE.Euler(r.x, r.y, r.z, 'XYZ'));
  }
  if (id.startsWith('tSize') || id.startsWith('tPct')) {
    const ax = id.slice(-1).toLowerCase();
    if (id.startsWith('tSize')) {
      const cur = worldBox(selected).getSize(new V3())[ax];
      if (cur > 1e-9 && v > 0) scaleSelected(ax, v / cur);
    } else if (v > 0) {
      const f = origSize(selected)[ax] * v / 100 / localSize(selected)[ax];
      scaleSelected($('#tLock').checked ? null : ax, f, true);
    }
  }
  selected.updateMatrixWorld(true);
  refreshUI();
}

// Grootte langs de eigen assen van het model
function localSize(mesh) {
  mesh.geometry.computeBoundingBox();
  const s = mesh.geometry.boundingBox.getSize(new V3());
  return s.set(s.x * Math.abs(mesh.scale.x), s.y * Math.abs(mesh.scale.y), s.z * Math.abs(mesh.scale.z));
}
// Grootte bij openen (100%)
function origSize(mesh) {
  if (!mesh.userData.orig) mesh.userData.orig = localSize(mesh).toArray();
  return new V3().fromArray(mesh.userData.orig);
}

// Schalen zoals in een slicer: rond het midden, en wie op het bed stond blijft op het bed
function scaleSelected(ax, f, localAxis = false) {
  const m = selected;
  const b0 = worldBox(m), onBed = Math.abs(b0.min.z) < 0.05;
  const c0 = b0.getCenter(new V3());
  if ($('#tLock').checked || !ax) {
    m.scale.multiplyScalar(f);
  } else {
    // schaal langs wereld-as: eerst rotatie inbakken
    if (!localAxis && m.quaternion.angleTo(new THREE.Quaternion()) > 1e-9) bake(m);
    m.scale[ax] *= f;
  }
  m.updateMatrixWorld(true);
  const b1 = worldBox(m), c1 = b1.getCenter(new V3());
  m.position.add(c0.sub(c1));
  if (onBed) dropToBed(m);
  m.updateMatrixWorld(true);
}

function setLock(on) {
  $('#tLock').checked = on;
  $('#tLockBtn').classList.toggle('on', on);
  $('#tLockBtn').textContent = on ? '🔒 Gelijk' : '🔓 Per as';
}
$('#tLockBtn').onclick = () => setLock(!$('#tLock').checked);

function scaleToSize(target) { // target: V3 in mm langs de eigen assen
  pushUndo();
  const cur = localSize(selected);
  const f = new V3(target.x / cur.x, target.y / cur.y, target.z / cur.z);
  if (Math.abs(f.x - f.y) < 1e-6 && Math.abs(f.x - f.z) < 1e-6) scaleSelected(null, f.x);
  else {
    const lock = $('#tLock').checked; $('#tLock').checked = false;
    for (const ax of ['x', 'y', 'z']) if (isFinite(f[ax]) && f[ax] > 0) scaleSelected(ax, f[ax], true);
    $('#tLock').checked = lock;
  }
  refreshUI();
}
$$('[data-pct]').forEach((b) => (b.onclick = () => { if (!needSelection()) return; scaleToSize(origSize(selected).multiplyScalar(+b.dataset.pct / 100)); }));
$('#tReset').onclick = () => { if (!needSelection()) return; scaleToSize(origSize(selected)); };
$('#tInch').onclick = () => { if (!needSelection()) return; pushUndo(); scaleSelected(null, 25.4); refreshUI(); toast('Model ×25,4 vergroot (inch naar mm)', 'ok'); };
$('#tFit').onclick = () => {
  if (!needSelection()) return;
  const s = worldBox(selected).getSize(new V3());
  const f = Math.min((view.bedX - 2) / s.x, (view.bedY - 2) / s.y);
  pushUndo();
  scaleSelected(null, f);
  const b = worldBox(selected); selected.position.x -= (b.min.x + b.max.x) / 2; selected.position.y -= (b.min.y + b.max.y) / 2;
  dropToBed(selected);
  refreshUI();
  toast(`Geschaald naar ${fmt(localSize(selected).x / origSize(selected).x * 100, 1)}% zodat het op het bed past`, 'ok');
};
$$('.tool[data-tool=transform] input.tf').forEach((i) => {
  i.addEventListener('change', applyTransformField);
  i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); });
});

$('#tDrop').onclick = () => { if (!needSelection()) return; pushUndo(); dropToBed(selected); refreshUI(); };
$('#tCenter').onclick = () => {
  if (!needSelection()) return; pushUndo();
  const b = worldBox(selected); selected.position.x -= (b.min.x + b.max.x) / 2; selected.position.y -= (b.min.y + b.max.y) / 2;
  dropToBed(selected); refreshUI();
};
$('#tFace').onclick = () => {
  if (!needSelection()) return;
  pickFaceMode = true;
  toast('Klik op het vlak dat op het bed moet komen te liggen');
};
$('#tBake').onclick = () => { if (!needSelection()) return; pushUndo(); bake(selected); refreshUI(); toast('Transformatie toegepast op de mesh', 'ok'); };
$$('[data-mirror]').forEach((b) => (b.onclick = () => {
  if (!needSelection()) return; pushUndo();
  const ax = b.dataset.mirror;
  const c = worldBox(selected).getCenter(new V3());
  const s = new V3(1, 1, 1); s[ax] = -1;
  const m = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeScale(s.x, s.y, s.z)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  selected.updateMatrix();
  selected.matrix.premultiply(m);
  selected.matrix.decompose(selected.position, selected.quaternion, selected.scale);
  bake(selected); // spiegelen direct inbakken (normalen kloppen dan)
  refreshUI();
}));
$$('[data-rot90]').forEach((b) => (b.onclick = () => {
  if (!needSelection()) return; pushUndo();
  const axis = { x: new V3(1, 0, 0), y: new V3(0, 1, 0), z: new V3(0, 0, 1) }[b.dataset.rot90];
  const c = worldBox(selected).getCenter(new V3());
  const q = new THREE.Quaternion().setFromAxisAngle(axis, Math.PI / 2);
  selected.quaternion.premultiply(q);
  selected.position.sub(c).applyQuaternion(q).add(c);
  dropToBed(selected);
  refreshUI();
}));

function layFlat(mesh, face) {
  pushUndo();
  const n = face.normal.clone().transformDirection(mesh.matrixWorld).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(n, new V3(0, 0, -1));
  const c = worldBox(mesh).getCenter(new V3());
  mesh.quaternion.premultiply(q);
  mesh.position.sub(c).applyQuaternion(q).add(c);
  dropToBed(mesh);
  refreshUI();
  toast('Vlak op het bed gelegd', 'ok');
}

// ---------------- Analyse ----------------
let lastAnalysis = null;
function clearOverlay(mesh) {
  const ov = mesh?.userData?.overlay;
  if (ov) { mesh.remove(ov); ov.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); delete mesh.userData.overlay; }
}

function runAnalysis() {
  if (!needSelection()) return;
  const g = selected.geometry;
  const a = M.analyze(g);
  const scale = Math.abs(selected.matrixWorld.determinant());
  a.volume *= scale;
  a.size = worldBox(selected).getSize(new V3());
  lastAnalysis = { mesh: selected, geom: g, a };
  const row = (k, v, cls = '') => `<tr class="${cls}"><td>${k}</td><td>${v}</td></tr>`;
  const bad = (n) => (n ? 'bad' : 'good');
  const vol = Math.abs(a.volume) / 1000;
  $('#anaOut').innerHTML = `
    <div class="badge ${a.watertight ? 'good' : 'bad'}">${a.watertight ? '✓ Waterdicht en printbaar' : '⚠ Niet waterdicht'}</div>
    <table>
      ${row('Afmetingen', `${fmt(a.size.x, 1)} × ${fmt(a.size.y, 1)} × ${fmt(a.size.z, 1)} mm`)}
      ${row('Volume', `${fmt(vol)} cm³`)}
      ${row('Gewicht PLA (100% vulling)', `≈ ${fmt(vol * 1.24, 1)} g`)}
      ${row('Oppervlak', `${fmt(a.area / 100)} cm²`)}
      ${row('Driehoeken', fmtInt(a.triangles))}
      ${row('Punten', fmtInt(a.vertices))}
      ${row('Losse delen', fmtInt(a.shells), a.shells > 1 ? 'warn' : '')}
      ${row('Open randen', fmtInt(a.boundary), bad(a.boundary))}
      ${row('Niet-manifold randen', fmtInt(a.nonManifold), bad(a.nonManifold))}
      ${row('Omgekeerde normalen', fmtInt(a.inconsistent), bad(a.inconsistent))}
      ${row('Gedegenereerde driehoeken', fmtInt(a.degenerate), a.degenerate ? 'warn' : 'good')}
    </table>
    ${a.watertight ? '' : '<p class="hint">Rode lijnen zijn open randen, paarse lijnen zijn niet-manifold randen. Gebruik <b>Repareren</b> om dit automatisch op te lossen.</p>'}`;
  showOverlay();
  refreshUI();
}
function showOverlay() {
  for (const o of objects) clearOverlay(o);
  if (!lastAnalysis || !$('#anaShow').checked || !objects.includes(lastAnalysis.mesh)) return;
  const { mesh, a } = lastAnalysis;
  if (mesh.geometry !== lastAnalysis.geom) return;
  const grp = new THREE.Group();
  const add = (pairs, color) => {
    if (!pairs.length) return;
    const l = new THREE.LineSegments(M.linesGeometry(mesh.geometry, pairs), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
    l.renderOrder = 10; grp.add(l);
  };
  add(a.boundaryLines, 0xff3b3b);
  add(a.nmLines, 0xd04bff);
  mesh.add(grp);
  mesh.userData.overlay = grp;
}
$('#anaRun').onclick = runAnalysis;
$('#anaShow').onchange = showOverlay;

// ---------------- Repareren ----------------
function replaceSelectedGeometry(g, keepTransform = true) {
  // g is in lokale coördinaten van selected
  setGeometry(selected, g);
  if (!keepTransform) bake(selected);
}

function repairOp(label, fn) {
  if (!needSelection()) return;
  busy(label + '…', () => {
    pushUndo();
    const msg = fn(selected.geometry);
    if (tool === 'analyze' || lastAnalysis) { lastAnalysis = null; $('#anaOut').innerHTML = ''; }
    refreshUI();
    toast(msg, 'ok', 3500);
  });
}

$('#repAuto').onclick = () => repairOp('Automatisch repareren', (g0) => {
  const before = M.analyze(g0);
  const tol = num('#repTol') || 0.001;
  let g = M.cleanGeometry(g0, tol);
  const d = M.removeDuplicates(g); g.dispose(); g = d.geometry;
  let o = M.fixOrientation(g); g.dispose(); g = o.geometry;
  const h = M.fillHoles(g); g.dispose(); g = h.geometry;
  if (h.holes) { o = M.fixOrientation(g); g.dispose(); g = o.geometry; }
  g = M.fixNonManifold(g);
  if ($('#repShells').checked) { const r = M.removeSmallShells(g, (num('#repShellPct') || 1) / 100); g.dispose(); g = r.geometry; }
  replaceSelectedGeometry(g);
  const after = M.analyze(g);
  return `Gerepareerd: ${h.holes} gat(en) gedicht, ${d.removed} slechte driehoeken weg. ` +
    (after.watertight ? 'Model is nu waterdicht ✓' : `Nog ${after.boundary} open en ${after.nonManifold} niet-manifold randen.`) +
    (before.watertight ? ' (was al in orde)' : '');
});
$('#repWeld').onclick = () => repairOp('Punten samenvoegen', (g0) => {
  const n0 = g0.attributes.position.count;
  const g = M.cleanGeometry(g0, num('#repTol') || 0.001);
  replaceSelectedGeometry(g);
  return `${fmtInt(n0 - g.attributes.position.count)} punten samengevoegd`;
});
$('#repHoles').onclick = () => repairOp('Gaten dichten', (g0) => {
  const o = M.fixOrientation(g0);
  const h = M.fillHoles(o.geometry); o.geometry.dispose();
  const o2 = M.fixOrientation(h.geometry); h.geometry.dispose();
  replaceSelectedGeometry(o2.geometry);
  return h.holes ? `${h.holes} gat(en) gedicht` : 'Geen gaten gevonden';
});
$('#repNormals').onclick = () => repairOp('Normalen herstellen', (g0) => {
  const o = M.fixOrientation(g0);
  replaceSelectedGeometry(o.geometry);
  return `${fmtInt(o.flipped)} driehoeken omgedraaid`;
});
$('#repFlip').onclick = () => repairOp('Normalen omdraaien', (g0) => {
  const g = g0.clone(); g.index = g0.index.clone(); M.flipIndex(g); g.computeVertexNormals();
  replaceSelectedGeometry(g);
  return 'Alle normalen omgedraaid';
});
$('#repSmall').onclick = () => repairOp('Kleine delen verwijderen', (g0) => {
  const r = M.removeSmallShells(g0, (num('#repShellPct') || 1) / 100);
  replaceSelectedGeometry(r.geometry);
  return r.removed ? `${r.removed} los(se) deel/delen verwijderd` : 'Geen kleine losse delen gevonden';
});
$('#repSubdiv').onclick = () => {
  if (selected && selected.geometry.index.count / 3 > 1.5e6) return toast('Model heeft al erg veel driehoeken', 'warn');
  repairOp('Verfijnen', (g0) => { const g = M.subdivide(g0); replaceSelectedGeometry(g); return `Verfijnd tot ${fmtInt(g.index.count / 3)} driehoeken`; });
};
$('#solRun').onclick = () => {
  if (!needSelection()) return;
  const res = Math.round(num('#solRes') || 160);
  busy('Massief maken…', () => {
    const W = worldGeometry(selected);
    const g = M.makeSolid(W, { res, offset: num('#solOff') || 0, smooth: Math.round(num('#solSmooth') || 0) });
    W.dispose();
    pushUndo();
    const name = selected.userData.name, color = selected.userData.color;
    removeMesh(selected);
    select(placeWorldGeometry(g, name, color));
    lastAnalysis = null; $('#anaOut').innerHTML = '';
    const a = M.analyze(g);
    toast(`Massief gemaakt: ${fmtInt(a.triangles)} driehoeken, ${a.watertight ? 'waterdicht ✓' : 'controleer met Analyse'}`, 'ok', 4000);
  });
};
$('#repSmooth').onclick = () => repairOp('Glad maken', (g0) => { replaceSelectedGeometry(M.smoothAll(g0, 3, 0.5)); return 'Hele model glad gemaakt'; });

// ---------------- CSG ----------------
function csg(gA, gB, op) {
  const prep = (g) => { const n = new THREE.BufferGeometry(); n.setAttribute('position', g.attributes.position.clone()); if (g.index) n.setIndex(g.index.clone()); n.computeVertexNormals(); return n; };
  const a = new Brush(prep(gA)), b = new Brush(prep(gB));
  a.updateMatrixWorld(); b.updateMatrixWorld();
  const ev = new Evaluator();
  ev.attributes = ['position', 'normal'];
  ev.useGroups = false;
  ev.useCDTClipping = true;
  const r = ev.evaluate(a, b, op);
  const out = M.cleanGeometry(r.geometry, 1e-5);
  a.geometry.dispose(); b.geometry.dispose(); r.geometry.dispose();
  if (!out.index.count) throw new Error('Het resultaat is leeg');
  // soms laat de CSG (bijv. bij schuine snijvlakken) een gat in de dop: dan netjes dichten
  const an = M.analyze(out);
  if (an.boundary || an.nonManifold) {
    const o = M.fixOrientation(out); out.dispose();
    const f = M.fillHoles(o.geometry); o.geometry.dispose();
    const g2 = M.fixOrientation(f.geometry).geometry; f.geometry.dispose();
    return M.fixNonManifold(g2);
  }
  return out;
}

// ---------------- Vlak knippen ----------------
const cutPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xff8a3d, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
cutPlane.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)), new THREE.LineBasicMaterial({ color: 0xff8a3d })));
const arrow = new THREE.ArrowHelper(new V3(0, 0, 1), new V3(), 1, 0xff6a00, 0.3, 0.18);
arrow.traverse((o) => { if (o.material) { o.material.depthTest = false; o.material.transparent = true; } o.renderOrder = 30; });
arrow.line.material.linewidth = 2;
arrow.visible = false;
scene.add(arrow);
cutPlane.visible = false;
renderer.localClippingEnabled = true;
let cutGhost = null; // doorzichtig het deel dat weggeknipt wordt
const ghostMat = new THREE.MeshBasicMaterial({ color: 0xff8a3d, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide });
function clearCutPreview() {
  for (const o of objects) if (o.material.clippingPlanes?.length) { o.material.clippingPlanes = []; o.material.needsUpdate = true; }
  if (cutGhost) { cutGhost.parent?.remove(cutGhost); cutGhost = null; }
  ghostMat.clippingPlanes = [];
}
function updateCutPreview() {
  clearCutPreview();
  arrow.visible = cutPlane.visible;
  if (!cutPlane.visible || !selected) return;
  const n = cutNormal(), keep = $('input[name=cutKeep]:checked').value;
  const P = cutPlane.position;
  // getoonde kant: punten met dot(normal, p) + constant >= 0
  const below = new THREE.Plane(n.clone().negate(), P.dot(n));
  const above = new THREE.Plane(n.clone(), -P.dot(n));
  if (keep === 'both') return;
  const kept = keep === 'below' ? below : above, gone = keep === 'below' ? above : below;
  selected.material.clippingPlanes = [kept]; selected.material.needsUpdate = true;
  ghostMat.clippingPlanes = [gone]; ghostMat.needsUpdate = true;
  cutGhost = new THREE.Mesh(selected.geometry, ghostMat);
  cutGhost.raycast = () => {};
  selected.add(cutGhost);
}
$$('input[name=cutKeep]').forEach((r) => r.addEventListener('change', updateCutPreview));
cutPlane.renderOrder = 5;
scene.add(cutPlane);
const cut = { axis: 'z', value: 0 };

function cutNormal() { return new V3(0, 0, 1).applyQuaternion(cutPlane.quaternion).normalize(); }
function cutRange() {
  const b = worldBox(selected), n = cutNormal();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p = new V3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
    const d = p.dot(n); lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  return [lo, hi, b];
}
function updateCutPlane(resetValue = false) {
  if (!selected) { cutPlane.visible = false; arrow.visible = false; clearCutPreview(); return; }
  const [lo, hi, b] = cutRange();
  if (resetValue || cut.value < lo || cut.value > hi) cut.value = (lo + hi) / 2;
  const sl = $('#cutSlider');
  sl.min = lo; sl.max = hi; sl.step = (hi - lo) / 1000 || 0.01; sl.value = cut.value;
  if (document.activeElement !== $('#cutValue')) $('#cutValue').value = (+cut.value.toFixed(2)).toString();
  const n = cutNormal(), c = b.getCenter(new V3());
  cutPlane.position.copy(c).addScaledVector(n, cut.value - c.dot(n));
  const s = b.getSize(new V3()).length() * 0.85 + 10;
  cutPlane.scale.set(s, s, 1);
  const len = Math.max(15, s * 0.22);
  arrow.position.copy(cutPlane.position);
  arrow.setDirection(n);
  arrow.setLength(len, len * 0.3, len * 0.18);
  updateCutPreview();
}
function syncCutFromPlane() {
  tiltFromPlane();
  cut.value = cutPlane.position.dot(cutNormal());
  updateCutPlane();
}
// basisrichting per as: (u, v, n0) rechtshandig; kantelen om u (hoek a) en daarna om v (hoek b)
const CUT_BASES = {
  x: [new V3(0, 1, 0), new V3(0, 0, 1), new V3(1, 0, 0), ['Y', 'Z']],
  y: [new V3(0, 0, 1), new V3(1, 0, 0), new V3(0, 1, 0), ['Z', 'X']],
  z: [new V3(1, 0, 0), new V3(0, 1, 0), new V3(0, 0, 1), ['X', 'Y']],
};
function applyCutTilt(keepPosition = true) {
  const [u, v, n0] = CUT_BASES[cut.axis];
  const a = THREE.MathUtils.degToRad(cut.tiltA || 0), b = THREE.MathUtils.degToRad(cut.tiltB || 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new V3(0, 0, 1), n0);
  q.premultiply(new THREE.Quaternion().setFromAxisAngle(u, a));
  q.premultiply(new THREE.Quaternion().setFromAxisAngle(v, b));
  const P = cutPlane.position.clone();
  cutPlane.quaternion.copy(q);
  if (keepPosition && selected) cut.value = P.dot(cutNormal());
  syncTiltFields();
  updateCutPlane();
}
function syncTiltFields() {
  const set = (id, val) => { if (document.activeElement !== $(id)) $(id).value = (+val.toFixed(1)).toString(); };
  set('#cutTiltA', cut.tiltA || 0); set('#cutTiltB', cut.tiltB || 0);
  $('#cutTiltASl').value = cut.tiltA || 0; $('#cutTiltBSl').value = cut.tiltB || 0;
  const names = CUT_BASES[cut.axis][3];
  $('#cutTiltALabel').textContent = 'Om ' + names[0]; $('#cutTiltBLabel').textContent = 'Om ' + names[1];
}
// hoeken terugrekenen na vrij draaien met de greep
function tiltFromPlane() {
  const [u, v, n0] = CUT_BASES[cut.axis];
  const n = cutNormal();
  cut.tiltA = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(-n.dot(v), -1, 1)));
  cut.tiltB = THREE.MathUtils.radToDeg(Math.atan2(n.dot(u), n.dot(n0)));
  syncTiltFields();
}
function setCutAxis(ax) {
  cut.axis = ax;
  cut.tiltA = 0; cut.tiltB = 0;
  $$('[data-cutaxis]').forEach((b) => b.classList.toggle('active', b.dataset.cutaxis === ax));
  applyCutTilt(false);
  updateCutPlane(true);
}
const tiltInput = (key, val) => { if (isFinite(val)) { cut[key] = THREE.MathUtils.clamp(val, -89, 89); applyCutTilt(); } };
$('#cutTiltA').onchange = () => tiltInput('tiltA', num('#cutTiltA'));
$('#cutTiltB').onchange = () => tiltInput('tiltB', num('#cutTiltB'));
$('#cutTiltASl').oninput = (e) => tiltInput('tiltA', parseFloat(e.target.value));
$('#cutTiltBSl').oninput = (e) => tiltInput('tiltB', parseFloat(e.target.value));
['#cutTiltA', '#cutTiltB'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(id).blur(); }));
$('#cutTiltReset').onclick = () => { cut.tiltA = 0; cut.tiltB = 0; applyCutTilt(); };
$$('[data-cutaxis]').forEach((b) => (b.onclick = () => setCutAxis(b.dataset.cutaxis)));
$('#cutSlider').oninput = (e) => { cut.value = parseFloat(e.target.value); updateCutPlane(); };
$('#cutValue').onchange = () => { const v = num('#cutValue'); if (isFinite(v)) { cut.value = v; updateCutPlane(); } };
$('#cutFree').onchange = updateGizmo;

$('#cutRun').onclick = () => {
  if (!needSelection()) return;
  busy('Knippen…', () => {
    const keep = $('input[name=cutKeep]:checked').value;
    const n = cutNormal(), P = cutPlane.position.clone();
    const [, , b] = cutRange();
    const L = b.getSize(new V3()).length() * 4 + 20;
    const box = new THREE.BoxGeometry(L, L, L);
    box.applyQuaternion(cutPlane.quaternion);
    box.translate(P.x + n.x * L / 2, P.y + n.y * L / 2, P.z + n.z * L / 2);
    const boxC = M.cleanGeometry(box, 1e-5); box.dispose();
    const A = worldGeometry(selected);
    const name = selected.userData.name, color = selected.userData.color;
    const results = [];
    if (keep === 'below' || keep === 'both') results.push({ g: csg(A, boxC, SUBTRACTION), name: name + ' (onder)', faceN: n.clone() });
    if (keep === 'above' || keep === 'both') results.push({ g: csg(A, boxC, INTERSECTION), name: name + ' (boven)', faceN: n.clone().negate() });
    pushUndo();
    removeMesh(selected);
    let last;
    results.forEach((r, i) => {
      const m = placeWorldGeometry(r.g, r.name, i === 0 ? color : palette[(objects.length + 2) % palette.length]);
      if ($('#cutFlat').checked) {
        const q = new THREE.Quaternion().setFromUnitVectors(r.faceN, new V3(0, 0, -1));
        m.quaternion.premultiply(q);
        dropToBed(m);
      }
      last = m;
    });
    if (results.length === 2 && $('#cutFlat').checked) {
      const b0 = worldBox(objects[objects.length - 2]), b1 = worldBox(last);
      last.position.x += b0.max.x - b1.min.x + 8;
    }
    select(last);
    toast(results.length === 2 ? 'Model in twee delen geknipt' : 'Model geknipt, snijvlak is dichtgemaakt', 'ok');
  });
};

// ---------------- Booleans ----------------
function refreshBoolUI() {
  const sel = $('#boolB');
  const prev = sel.value;
  sel.innerHTML = '';
  for (const o of objects) if (o !== selected) {
    const op = document.createElement('option'); op.value = o.userData.uid; op.textContent = o.userData.name; sel.appendChild(op);
  }
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  $('#boolA').textContent = selected ? selected.userData.name : '— selecteer een object —';
}
function runBool(op, label) {
  if (!needSelection()) return;
  const B = objects.find((o) => String(o.userData.uid) === $('#boolB').value);
  if (!B) return toast('Kies een tweede object (B)', 'warn');
  busy(label + '…', () => {
    const g = csg(worldGeometry(selected), worldGeometry(B), op);
    pushUndo();
    const name = selected.userData.name, color = selected.userData.color;
    removeMesh(selected);
    if (!$('#boolKeep').checked) removeMesh(B); else B.visible = false;
    select(placeWorldGeometry(g, name, color));
    toast(label + ' gelukt', 'ok');
  });
}
$('#boolUnion').onclick = () => runBool(ADDITION, 'Samenvoegen');
$('#boolSub').onclick = () => runBool(SUBTRACTION, 'Aftrekken');
$('#boolInt').onclick = () => runBool(INTERSECTION, 'Doorsnede');

// ---------------- Hol maken ----------------
$('#holRun').onclick = () => {
  if (!needSelection()) return;
  const t = num('#holThick');
  if (!(t > 0)) return toast('Vul een wanddikte in', 'warn');
  busy('Hol maken…', () => {
    const a = M.analyze(selected.geometry);
    if (!a.watertight) toast('Let op: model is niet waterdicht. Repareer het eerst voor het beste resultaat.', 'warn', 5000);
    const W = worldGeometry(selected);
    let g = M.hollow(W, t, Math.round(num('#holSmooth') || 0));
    if ($('#holDrain').checked) {
      const d = num('#holDrainD') || 3;
      g.computeBoundingBox();
      const b = g.boundingBox, c = b.getCenter(new V3());
      // laagste punt van de buitenwand zoeken (bij voorkeur dicht bij het midden)
      const P = W.attributes.position.array; let best = Infinity; const c0 = c.clone();
      for (let i = 0; i < P.length; i += 3) {
        const sc = Math.hypot(P[i] - c0.x, P[i + 1] - c0.y);
        if (P[i + 2] - b.min.z < t * 0.5 && sc < best) { best = sc; c.x = P[i]; c.y = P[i + 1]; }
      }
      const h = t * 2 + 2;
      const cyl = new THREE.CylinderGeometry(d / 2, d / 2, h, 48);
      cyl.rotateX(Math.PI / 2);
      cyl.translate(c.x, c.y, b.min.z - 1 + h / 2);
      try { const r = csg(g, M.cleanGeometry(cyl, 1e-5), SUBTRACTION); g.dispose(); const o = M.fixOrientation(r); const f = M.fillHoles(o.geometry); g = M.fixNonManifold(M.fixOrientation(f.geometry).geometry); }
      catch (e) { toast('Afvoergat lukte niet: ' + e.message, 'warn'); }
    }
    pushUndo();
    const name = selected.userData.name, color = selected.userData.color;
    removeMesh(selected);
    const m = placeWorldGeometry(g, name + ' (hol)', color);
    select(m);
    const vol0 = Math.abs(a.volume * Math.abs(m.matrixWorld.determinant())) / 1000;
    const vol1 = Math.abs(M.analyze(m.geometry).volume) / 1000;
    toast(`Hol gemaakt: materiaal ${fmt(vol0, 1)} → ${fmt(vol1, 1)} cm³`, 'ok', 4000);
  });
};

// ---------------- Tekst ----------------
const font = new FontLoader().parse(fontJSON);
let textPickMode = false;
let textAnchor = null; // { mesh, point, normal }
let textPreview = null;
const textMat = new THREE.MeshStandardMaterial({ color: 0xff8a3d, roughness: 0.5, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

function clearTextPreview() {
  if (textPreview) { scene.remove(textPreview); textPreview.geometry.dispose(); textPreview = null; }
  $('#txtApply').disabled = true;
}

function setTextAnchor(hit) {
  const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
  textAnchor = { mesh: hit.object, point: hit.point.clone(), normal: n };
  updateTextPreview();
}

// Bouw tekstgeometrie in wereldcoördinaten
function buildTextGeometry() {
  const str = $('#txtValue').value.trim();
  if (!str || !textAnchor) return null;
  const size = num('#txtSize') || 10, depth = num('#txtDepth') || 1.5;
  const engrave = $('input[name=txtMode]:checked').value === 'engrave';
  const wrap = $('#txtWrap').checked;
  const raw = new TextGeometry(str, { font, size: 10, depth: 1, curveSegments: 6, bevelEnabled: false });
  const g = M.cleanGeometry(raw, 1e-4); raw.dispose();
  g.computeBoundingBox();
  const bb = g.boundingBox;
  const scale = size / Math.max(bb.max.y - bb.min.y, 1e-6);
  const cx = (bb.min.x + bb.max.x) / 2, cy = (bb.min.y + bb.max.y) / 2;
  // naar mm in het tekstvlak; z blijft 0 (achter) of 1 (voor)
  let pos = Array.from(g.attributes.position.array);
  for (let i = 0; i < pos.length; i += 3) { pos[i] = (pos[i] - cx) * scale; pos[i + 1] = (pos[i + 1] - cy) * scale; }
  let idx = Array.from(g.index.array);
  g.dispose();
  if (wrap) ({ pos, idx } = M.refineXY(pos, idx, Math.max(0.3, Math.min(1.2, size / 10))));
  if ($('#txtMirror').checked) {
    for (let i = 0; i < pos.length; i += 3) pos[i] = -pos[i];
    for (let t = 0; t < idx.length; t += 3) { const b = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = b; }
  }
  // assenstelsel op het oppervlak
  const n = textAnchor.normal.clone();
  const up = new V3(0, 0, 1);
  if (Math.abs(up.dot(n)) > 0.9) up.set(0, 1, 0);
  up.addScaledVector(n, -up.dot(n)).normalize();
  up.applyAxisAngle(n, THREE.MathUtils.degToRad(num('#txtRot') || 0));
  const right = new V3().crossVectors(up, n).normalize();
  const P0 = textAnchor.point;
  // hoogte van het oppervlak onder elk punt (langs de normaal)
  const mesh = textAnchor.mesh;
  if (!mesh.geometry.boundsTree) mesh.geometry.computeBoundsTree();
  const rc = new THREE.Raycaster(); rc.firstHitOnly = true;
  const far = size * 3 + 50;
  const nv = pos.length / 3;
  const sh = new Float32Array(nv);
  const P = new V3(), dir = n.clone().negate();
  let sMin = 0, sMax = 0;
  const cache = new Map();
  for (let i = 0; i < nv; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1];
    const key = x.toFixed(4) + ',' + y.toFixed(4);
    let s0 = cache.get(key);
    if (s0 === undefined) {
      P.copy(P0).addScaledVector(right, x).addScaledVector(up, y).addScaledVector(n, far);
      rc.set(P, dir); rc.far = far * 2;
      const h = rc.intersectObject(mesh, false)[0];
      s0 = h ? far - h.distance : 0;
      cache.set(key, s0);
    }
    sh[i] = s0; sMin = Math.min(sMin, s0); sMax = Math.max(sMax, s0);
  }
  const embed = 0.4;
  const out = new Float32Array(pos.length);
  for (let i = 0; i < nv; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], front = pos[i * 3 + 2] > 0.5;
    let z;
    if (wrap) z = engrave ? (front ? sh[i] + embed : sh[i] - depth) : (front ? sh[i] + depth : sh[i] - embed);
    else z = engrave ? (front ? sMax + embed : -depth) : (front ? depth : sMin - embed);
    P.copy(P0).addScaledVector(right, x).addScaledVector(up, y).addScaledVector(n, z);
    out[i * 3] = P.x; out[i * 3 + 1] = P.y; out[i * 3 + 2] = P.z;
  }
  const res = M.fromArrays(out, new Uint32Array(idx));
  if (M.analyze(res).volume < 0) { M.flipIndex(res); res.computeVertexNormals(); }
  return res;
}

let textTimer = null;
function updateTextPreview() {
  clearTimeout(textTimer);
  textTimer = setTimeout(() => {
    const keepAnchor = textAnchor;
    clearTextPreview();
    textAnchor = keepAnchor;
    if (!textAnchor || tool !== 'text') return;
    if (!objects.includes(textAnchor.mesh)) { textAnchor = null; return; }
    const g = buildTextGeometry();
    if (!g) return;
    textPreview = new THREE.Mesh(g, textMat);
    textPreview.renderOrder = 3;
    scene.add(textPreview);
    $('#txtApply').disabled = false;
  }, 120);
}
['#txtValue', '#txtSize', '#txtDepth', '#txtRot'].forEach((id) => $(id).addEventListener('input', updateTextPreview));
['#txtWrap', '#txtMirror'].forEach((id) => $(id).addEventListener('change', updateTextPreview));
$$('input[name=txtMode]').forEach((r) => r.addEventListener('change', updateTextPreview));
$('#txtPlace').onclick = () => {
  if (!needSelection()) return;
  if (!$('#txtValue').value.trim()) { $('#txtValue').focus(); return toast('Typ eerst de tekst of het nummer', 'warn'); }
  textPickMode = true;
  viewport.classList.add('picking');
  toast('Klik op de plek op het model waar de tekst moet komen');
};
$('#txtApply').onclick = () => {
  if (!textAnchor || !objects.includes(textAnchor.mesh)) return;
  const engrave = $('input[name=txtMode]:checked').value === 'engrave';
  busy(engrave ? 'Graveren…' : 'Tekst toevoegen…', () => {
    const T = buildTextGeometry();
    if (!T) return;
    const mesh = textAnchor.mesh;
    const r = csg(worldGeometry(mesh), T, engrave ? SUBTRACTION : ADDITION);
    T.dispose();
    pushUndo();
    const name = mesh.userData.name, color = mesh.userData.color;
    removeMesh(mesh);
    const m = placeWorldGeometry(r, name, color);
    select(m);
    textAnchor = null; clearTextPreview();
    const a = M.analyze(r);
    toast(`Tekst ${engrave ? 'gegraveerd' : 'toegevoegd'}${a.watertight ? ', model is waterdicht ✓' : ''}`, 'ok', 3500);
  });
};

// ---------------- Sculpten ----------------
const sculpt = { brush: 'draw', radius: 5, strength: 0.4, active: false, adj: null, mesh: null, sel: new Int32Array(0), w: new Float32Array(0), stamp: null };
const brushCursor = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 64), new THREE.MeshBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
brushCursor.renderOrder = 20;
brushCursor.visible = false;
scene.add(brushCursor);

$$('[data-brush]').forEach((b) => (b.onclick = () => {
  sculpt.brush = b.dataset.brush;
  $$('[data-brush]').forEach((x) => x.classList.toggle('active', x === b));
}));
$('#scRadius').oninput = (e) => { sculpt.radius = parseFloat(e.target.value); $('#scRadiusV').textContent = fmt(sculpt.radius, 1) + ' mm'; };
$('#scStrength').oninput = (e) => { sculpt.strength = parseFloat(e.target.value); $('#scStrengthV').textContent = Math.round(sculpt.strength * 100) + '%'; };
$('#scSubdiv').onclick = () => $('#repSubdiv').click();

function sculptBegin(hit) {
  const mesh = selected;
  pushUndo();
  if (hasRotScale(mesh)) bake(mesh); else detachFromHistory(mesh);
  if (!mesh.geometry.boundsTree) mesh.geometry.computeBoundsTree();
  if (!sculpt.adj || sculpt.mesh !== mesh || sculpt.adjGeom !== mesh.geometry) {
    sculpt.adj = M.buildAdjacency(mesh.geometry); sculpt.mesh = mesh; sculpt.adjGeom = mesh.geometry;
  }
  clearOverlay(mesh); lastAnalysis = null;
  sculpt.active = true;
  sculptApply(hit);
}

function sculptApply(hit, invert = false) {
  const mesh = sculpt.mesh, g = mesh.geometry;
  const posA = g.attributes.position, pos = posA.array, nrm = g.attributes.normal.array;
  const nv = posA.count;
  const p = mesh.worldToLocal(hit.point.clone());
  const r = sculpt.radius, r2 = r * r;
  if (sculpt.sel.length < nv) { sculpt.sel = new Int32Array(nv); sculpt.w = new Float32Array(nv); }
  let k = 0;
  const an = new V3(), ac = new V3();
  for (let v = 0; v < nv; v++) {
    const dx = pos[v * 3] - p.x, dy = pos[v * 3 + 1] - p.y, dz = pos[v * 3 + 2] - p.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < r2) {
      const q = 1 - d2 / r2; const w = q * q;
      sculpt.sel[k] = v; sculpt.w[k] = w; k++;
      an.x += nrm[v * 3] * w; an.y += nrm[v * 3 + 1] * w; an.z += nrm[v * 3 + 2] * w;
      ac.x += pos[v * 3] * w; ac.y += pos[v * 3 + 1] * w; ac.z += pos[v * 3 + 2] * w;
    }
  }
  if (!k) return;
  let wsum = 0; for (let i = 0; i < k; i++) wsum += sculpt.w[i];
  an.normalize(); ac.divideScalar(wsum);
  const sgn = invert ? -1 : 1;
  const amt = sculpt.strength * r * 0.08;
  const b = sculpt.brush;
  if (b === 'draw' || b === 'dent') {
    const s = (b === 'dent' ? -1 : 1) * sgn * amt;
    for (let i = 0; i < k; i++) { const v = sculpt.sel[i], w = sculpt.w[i] * s; pos[v * 3] += an.x * w; pos[v * 3 + 1] += an.y * w; pos[v * 3 + 2] += an.z * w; }
  } else if (b === 'inflate') {
    const s = sgn * amt;
    for (let i = 0; i < k; i++) { const v = sculpt.sel[i], w = sculpt.w[i] * s; pos[v * 3] += nrm[v * 3] * w; pos[v * 3 + 1] += nrm[v * 3 + 1] * w; pos[v * 3 + 2] += nrm[v * 3 + 2] * w; }
  } else if (b === 'smooth') {
    const { off, list } = sculpt.adj;
    const f = Math.min(1, sculpt.strength * 1.2);
    const tmp = new Float32Array(k * 3);
    for (let i = 0; i < k; i++) {
      const v = sculpt.sel[i]; let x = 0, y = 0, z = 0; const s = off[v], e = off[v + 1];
      for (let j = s; j < e; j++) { const n = list[j]; x += pos[n * 3]; y += pos[n * 3 + 1]; z += pos[n * 3 + 2]; }
      const c = Math.max(1, e - s), w = sculpt.w[i] * f;
      tmp[i * 3] = pos[v * 3] + (x / c - pos[v * 3]) * w;
      tmp[i * 3 + 1] = pos[v * 3 + 1] + (y / c - pos[v * 3 + 1]) * w;
      tmp[i * 3 + 2] = pos[v * 3 + 2] + (z / c - pos[v * 3 + 2]) * w;
    }
    for (let i = 0; i < k; i++) { const v = sculpt.sel[i]; pos[v * 3] = tmp[i * 3]; pos[v * 3 + 1] = tmp[i * 3 + 1]; pos[v * 3 + 2] = tmp[i * 3 + 2]; }
  } else if (b === 'flatten') {
    const f = Math.min(1, sculpt.strength * 0.8);
    for (let i = 0; i < k; i++) {
      const v = sculpt.sel[i];
      const d = (pos[v * 3] - ac.x) * an.x + (pos[v * 3 + 1] - ac.y) * an.y + (pos[v * 3 + 2] - ac.z) * an.z;
      const w = d * sculpt.w[i] * f;
      pos[v * 3] -= an.x * w; pos[v * 3 + 1] -= an.y * w; pos[v * 3 + 2] -= an.z * w;
    }
  }
  posA.needsUpdate = true;
  g.computeVertexNormals();
  g.boundsTree?.refit();
}

function sculptEnd() {
  if (!sculpt.active) return;
  sculpt.active = false;
  const g = sculpt.mesh.geometry;
  g.computeBoundingBox(); g.computeBoundingSphere();
  refreshUI();
}

// ---------------- Muis / aanwijzer ----------------
const raycaster = new THREE.Raycaster();
raycaster.firstHitOnly = true;
const ndc = new THREE.Vector2();
function pick(e, list) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  for (const m of list) if (!m.geometry.boundsTree && m.geometry.index.count > 30000) m.geometry.computeBoundsTree();
  const hits = raycaster.intersectObjects(list.filter((o) => o.visible), false);
  return hits[0] || null;
}

let downPos = null;
viewport.addEventListener('pointerdown', (e) => {
  if (e.target !== renderer.domElement) return;
  downPos = { x: e.clientX, y: e.clientY };
  if (tool === 'sculpt' && e.button === 0 && selected && !e.shiftKey) {
    const hit = pick(e, [selected]);
    if (hit) {
      controls.enabled = false;
      renderer.domElement.setPointerCapture(e.pointerId);
      sculptBegin(hit);
      sculpt.invert = e.altKey;
    }
  }
}, true);

let moveQueued = null;
viewport.addEventListener('pointermove', (e) => {
  if (tool !== 'sculpt' || !selected) return;
  moveQueued = e;
});

function handleSculptMove() {
  const e = moveQueued; moveQueued = null;
  if (!e || tool !== 'sculpt' || !selected) return;
  const hit = pick(e, [selected]);
  if (hit) {
    const n = hit.face.normal.clone().transformDirection(selected.matrixWorld);
    brushCursor.position.copy(hit.point).addScaledVector(n, 0.05);
    brushCursor.lookAt(hit.point.clone().add(n));
    brushCursor.scale.setScalar(sculpt.radius);
    brushCursor.visible = true;
    brushCursor.material.color.set(e.altKey ? 0xffa07c : 0x7cc4ff);
    if (sculpt.active) sculptApply(hit, e.altKey);
  } else brushCursor.visible = false;
}

window.addEventListener('pointerup', (e) => {
  if (sculpt.active) { sculptEnd(); controls.enabled = true; }
  if (!downPos || e.target !== renderer.domElement) { downPos = null; return; }
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > 4 || e.button !== 0 || tc.dragging || (tc.axis && tc.object)) return;
  if (tool === 'sculpt') return;
  const hit = pick(e, objects);
  if (textPickMode) {
    textPickMode = false;
    viewport.classList.toggle('picking', false);
    if (hit && hit.object === selected) setTextAnchor(hit); else toast('Klik op het geselecteerde object', 'warn');
    return;
  }
  if (pickFaceMode) {
    pickFaceMode = false;
    if (hit && hit.object === selected) layFlat(selected, hit.face); else toast('Geen vlak van het geselecteerde object aangeklikt', 'warn');
    return;
  }
  select(hit ? hit.object : null);
});

// ---------------- Toetsenbord ----------------
window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (TAURI && mod && ['o', 's', 'z', 'd'].includes(k)) return; // de menubalk handelt dit af
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 'o') { e.preventDefault(); openDialog(); return; }
  if (mod && k === 's') { e.preventDefault(); exportSTL(!selected); return; }
  if (mod && k === 'd') { e.preventDefault(); $('#objDup').click(); return; }
  if (mod) return;
  if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelected(); }
  else if (k === 'f') frameSelected();
  else if (k === 'w') { setTool('transform'); setTransformMode('translate'); }
  else if (k === 'e') { setTool('transform'); setTransformMode('rotate'); }
  else if (k === 'r') { setTool('transform'); setTransformMode('scale'); }
  else if (k === 'b') { if (selected) { pushUndo(); dropToBed(selected); refreshUI(); } }
  else if (k === 'escape') { select(null); pickFaceMode = false; }
  else if (k === '[') { $('#scRadius').value = Math.max(0.5, sculpt.radius / 1.2); $('#scRadius').dispatchEvent(new Event('input')); }
  else if (k === ']') { $('#scRadius').value = Math.min(60, sculpt.radius * 1.2); $('#scRadius').dispatchEvent(new Event('input')); }
  else if (k === '?') $('#help').classList.toggle('show');
});

// ---------------- Weergave ----------------
$('#vFlat').onchange = (e) => { view.flat = e.target.checked; for (const o of objects) { o.material.flatShading = view.flat; o.material.needsUpdate = true; } };
$('#vWire').onchange = (e) => { view.wire = e.target.checked; for (const o of objects) o.material.wireframe = view.wire; };
$('#vBed').onchange = (e) => { view.showBed = e.target.checked; bed.visible = view.showBed; };
const bedChange = () => { view.bedX = num('#vBedX') || 220; view.bedY = num('#vBedY') || 220; buildBed(); savePrefs(); };
$('#vBedX').onchange = bedChange; $('#vDropOpen').onchange = savePrefs; $('#cutFlat').onchange = savePrefs; $('#vBedY').onchange = bedChange;
$('#vTheme').onchange = (e) => { document.documentElement.dataset.theme = e.target.value; scene.background.set(bgColor()); savePrefs(); };
function savePrefs() { try { localStorage.setItem('meshtool.prefs', JSON.stringify({ bedX: view.bedX, bedY: view.bedY, theme: $('#vTheme').value, dropOpen: $('#vDropOpen').checked, cutFlat: $('#cutFlat').checked })); } catch { } }
try {
  const p = JSON.parse(localStorage.getItem('meshtool.prefs') || 'null');
  if (p) { if ('dropOpen' in p) $('#vDropOpen').checked = p.dropOpen; if ('cutFlat' in p) $('#cutFlat').checked = p.cutFlat; $('#vBedX').value = p.bedX; $('#vBedY').value = p.bedY; $('#vTheme').value = p.theme || 'dark'; bedChange(); document.documentElement.dataset.theme = $('#vTheme').value; scene.background.set(bgColor()); }
} catch { }

$('#btnUndo').onclick = undo;
$('#btnRedo').onclick = redo;
$('#btnHelp').onclick = () => $('#help').classList.add('show');
$('#help').onclick = (e) => { if (e.target.id === 'help' || e.target.classList.contains('close')) $('#help').classList.remove('show'); };

// ---------------- UI verversen ----------------
function refreshUI() {
  refreshObjectList();
  refreshTransformFields();
  refreshBoolUI();
  $('#empty').classList.toggle('show', !objects.length);
  $$('.needsel').forEach((b) => (b.disabled = !selected));
  $$('.selname').forEach((el) => (el.textContent = selected ? selected.userData.name : 'geen selectie'));
  const st = $('#status');
  if (selected) {
    const s = worldBox(selected).getSize(new V3());
    st.innerHTML = `<b></b><span>${fmtInt(selected.geometry.index.count / 3)} driehoeken</span><span>${fmt(s.x, 1)} × ${fmt(s.y, 1)} × ${fmt(s.z, 1)} mm</span>`;
    st.querySelector('b').textContent = selected.userData.name;
  } else {
    st.innerHTML = `<span>${objects.length} object(en)</span><span>Klik op een object om het te selecteren</span>`;
  }
  if (tool === 'cut') updateCutPlane();
}

// ---------------- Render-lus ----------------
function loop() {
  requestAnimationFrame(loop);
  if (moveQueued) handleSculptMove();
  controls.update();
  renderer.render(scene, camera);
}
setTool('objects');
setTransformMode('translate');
setCutAxis('z');
updateUndoButtons();
refreshUI();
loop();

// voor testen
window.meshtool = { controls, objects: () => objects, select, M, scene, camera, get selected() { return selected; }, openFiles, undo, redo, setTool };
