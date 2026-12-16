// Extensão "Corte DXF" para o Visualizador 3D do Trimble Connect for Browser.
// Fluxo: lê o plano da tesoura -> baixa o IFC do modelo -> alinha coordenadas
//        -> corta a geometria -> monta polilinhas -> baixa o .dxf.
// Aberto fora do Trimble Connect, funciona em "modo local": IFC do computador + plano manual.

// A versão vem do index.html (app.js?v=N) e é repassada a todos os módulos,
// para que cada publicação nova não seja servida do cache do navegador.
const V = new URL(import.meta.url).search;
const [
  { createIfcSession },
  { createModelSource, assertIfcSize, WARN_IFC_BYTES },
  { makeSectionPlane },
  { computeSectionCamera, cloneCamera },
  { buildDxfBlobAsync, countLayerItems },
  { fitAlignment, alignPlane },
  { expandIfcGuid, canonGuid },
  { buildTrimbleJob },
  { readMarkedPoints, markedPointLayers, COORD_CHANNEL, hasCoordsAppSession },
] = await Promise.all([
  import(`./ifc-client.js${V}`),
  import(`./model-source.js${V}`),
  import(`./section.js${V}`),
  import(`./camera.js${V}`),
  import(`./dxf.js${V}`),
  import(`./align.js${V}`),
  import(`./guid.js${V}`),
  import(`./trimble-job.js${V}`),
  import(`./coordenadas/marked.js${V}`),
]);

// Erro médio máximo aceito no alinhamento (m). Acima disso o corte não é exportado.
const MAX_ALIGN_ERROR_M = 0.1;
// Tempo (ms) após o qual mostramos dica de performance / modo rápido.
const SLOW_HINT_MS = 20000;

const $ = (id) => document.getElementById(id);
const EMBEDDED = window.parent !== window;

let API = null;
let accessToken = null;
let tokenWaiters = [];
let project = null;
let planes = [];
let models = [];
let generation = null;
let downloadUrl = null;
let logDownloadUrl = null;
let savedCamera = null;
let viewAlignment = null;
let currentBatchPrefix = "";
let loggedModelKeys = false;
let coordsAppOpen = false;
let coordsChannel = null;
const modelChoices = new Map();
const source = createModelSource({
  getLoadedModel: id => API.viewer.getLoadedModel(id),
  getMetadata: getModelMetadata,
  download: downloadModel,
  onStatus: (origin, model) => {
    const action = { cache: "Reutilizando IFC em cache", trimble: "Consultando IFC carregado no Trimble", download: "Baixando IFC" }[origin];
    progress(`${currentBatchPrefix}${action}: ${model.name}…`);
  },
});

// ---------------- utilidades ----------------

function log(msg, data) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}` + (data !== undefined ? " " + JSON.stringify(data) : "");
  $("log").textContent = (line + "\n" + $("log").textContent).slice(0, 250000);
  console.log("[CorteDXF]", msg, data ?? "");
}

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = "badge " + kind;
}

function setProgressText(text) {
  $("progress").textContent = text;
}

function progress(text) {
  setProgressText(text);
  log(text);
}

const isMemoryOrReaderLimitError = (msg) =>
  /aborted|memory|out of bounds|unreachable|WebAssembly|Map maximum size exceeded|Invalid array length|Invalid string length|Array buffer allocation failed|allocation failed|interrompido pelo navegador/i.test(msg || "");

const nextFrame = () => new Promise((r) => setTimeout(r, 30)); // deixa a tela atualizar
const vec = (p) => (Array.isArray(p) ? p : [p.x, p.y, p.z]);

function updatePointsOption() {
  const el = $("points-option");
  if (!el) return;
  const available = EMBEDDED && (coordsAppOpen || hasCoordsAppSession(project?.id));
  el.hidden = !available;
}

function setupCoordsPresence() {
  updatePointsOption();
  window.addEventListener("focus", updatePointsOption);
  document.addEventListener("visibilitychange", updatePointsOption);
  if (typeof BroadcastChannel === "undefined") return;
  try {
    coordsChannel = new BroadcastChannel(COORD_CHANNEL);
    coordsChannel.onmessage = ({ data }) => {
      if ((data?.projectId ?? null) !== (project?.id ?? null)) return;
      if (data.type === "active") coordsAppOpen = true;
      else if (data.type === "closed") coordsAppOpen = false;
      updatePointsOption();
    };
    coordsChannel.postMessage({ type: "ping", projectId: project?.id ?? null });
  } catch {}
}

// ---------------- conexão ----------------

async function init() {
  $("version").textContent = V ? V.replace("?v=", "v") : "";
  log(`Versão ${V || "(sem número)"}`);
  $("btn-refresh").onclick = refresh;
  $("btn-generate").onclick = () => generate().catch(onError);
  $("btn-export-local").onclick = () => exportLocalJob().catch(onError);
  $("btn-export-local-warning").onclick = () => exportLocalJob().catch(onError);
  $("file").onchange = renderModels;
  $("btn-cancel").onclick = () => {
    generation?.controller.abort();
    generation?.session?.close(new DOMException("Geração cancelada.", "AbortError"));
  };
  $("btn-fast-mode").onclick = () => {
    if (generation) {
      generation.fastModeRequested = true;
      generation.controller.abort();
      generation.session?.close(new DOMException("Geração cancelada.", "AbortError"));
    }
    $("opt-depth").value = "0";
    $("slow-hint").hidden = true;
  };
  $("btn-clear-cache").onclick = () => { source.clear(); progress("Cache de IFCs limpo."); };
  $("btn-models-all").onclick = () => selectModels(true);
  $("btn-models-none").onclick = () => selectModels(false);
  $("btn-download-log").onclick = () => {
    if (logDownloadUrl) URL.revokeObjectURL(logDownloadUrl);
    const text = `Corte DXF ${V}\n${new Date().toISOString()}\n\n${$("log").textContent}`;
    logDownloadUrl = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = logDownloadUrl;
    link.download = "corte-dxf-log.txt";
    link.click();
  };

  if (!EMBEDDED) {
    setStatus("Modo local", "warn");
    $("manual-plane").hidden = false;
    $("btn-refresh").hidden = true;
    $("btn-align-view").hidden = true;
    $("btn-flip-view").hidden = true;
    $("btn-restore-view").hidden = true;
    $("local-processing").hidden = true;
    $("points-option").hidden = true; // sem Trimble não há pontos marcados
    $("planes").innerHTML = '<p class="hint">Fora do Trimble Connect: informe o plano abaixo.</p>';
    renderModels();
    return;
  }

  $("btn-align-view").hidden = false;
  $("btn-align-view").onclick = () => alignViewToSection(false).catch(onError);
  $("btn-flip-view").onclick = () => alignViewToSection(true).catch(onError);
  $("btn-restore-view").onclick = () => restorePreviousView().catch(onError);

  try {
    API = await window.TrimbleConnectWorkspace.connect(window.parent, onEvent, 30000);
    setStatus("Conectado", "ok");
  } catch (err) {
    setStatus("Não conectou", "error");
    log("Erro ao conectar", String(err));
    return;
  }

  try {
    project = await API.project.getCurrentProject();
    log("Projeto", { name: project.name, location: project.location });
  } catch (err) {
    log("Erro em getCurrentProject", String(err));
  }
  setupCoordsPresence();
  await refresh();
}

function onEvent(event, args) {
  if (/section/i.test(String(event))) log("Evento de tesoura recebido", { event });
  if (event === "extension.accessToken") onToken(args?.data);
  else if (event === "viewer.onModelStateChanged") refresh();
  else if (event === "viewer.onSectionPlanesChanged") refresh();
}

async function refresh() {
  if (!API) return;
  if (generation) { generation.refreshPending = true; return; }
  updatePointsOption();
  let nextPlanes = [], nextModels = [];
  try {
    nextPlanes = (await API.viewer.getSectionPlanes()) || [];
  } catch (err) {
    log("Erro em getSectionPlanes", String(err));
  }
  try {
    nextModels = (await API.viewer.getModels("loaded")) || [];
  } catch (err) {
    log("Erro em getModels", String(err));
  }
  if (generation) { generation.refreshPending = true; return; }
  planes = nextPlanes;
  models = nextModels;
  if (!loggedModelKeys && models.length) {
    loggedModelKeys = true;
    log("Campos do modelo no visualizador", Object.keys(models[0]));
  }
  source.prune(models, project?.id);
  renderPlanes();
  renderModels();
}

// ---------------- telas ----------------

function describePlane(p) {
  const d = [p.directionX, p.directionY, p.directionZ].map((x) => +(x ?? 0).toFixed(2));
  const pos = [p.positionX, p.positionY, p.positionZ].map((x) => Math.round(x ?? 0));
  const kind = Math.abs(d[2]) > 0.9 ? "Planta (horizontal)" : Math.abs(d[2]) < 0.1 ? "Corte (vertical)" : "Inclinado";
  return `${kind} — ponto [${pos.join(", ")}] mm, normal [${d.join(", ")}]`;
}

function renderPlanes() {
  const selected = document.querySelector('input[name="plane"]:checked')?.dataset.planeId;
  const selectedExists = planes.some((plane, i) => String(plane.id ?? i) === selected);
  const box = $("planes");
  if (!planes.length) {
    $("btn-align-view").disabled = true;
    $("btn-flip-view").hidden = true;
    viewAlignment = null;
    box.innerHTML =
      '<p class="hint">Nenhum plano de corte. Use a <strong>tesoura</strong> do visualizador ' +
      "(Plano de corte) e clique em <em>Atualizar planos</em>.</p>";
    return;
  }
  box.innerHTML = "";
  planes.forEach((p, i) => {
    const label = document.createElement("label");
    label.className = "check";
    label.innerHTML = `<input type="radio" name="plane" value="${i}" ${i === planes.length - 1 ? "checked" : ""}/> `;
    const input = label.querySelector("input");
    input.dataset.planeId = String(p.id ?? i);
    input.checked = selectedExists ? String(p.id ?? i) === selected : i === planes.length - 1;
    input.onchange = () => {
      viewAlignment = null;
      $("btn-flip-view").hidden = true;
    };
    label.append(describePlane(p));
    box.append(label);
  });
  if (EMBEDDED) $("btn-align-view").disabled = false;
}

async function alignViewToSection(toggleFlip) {
  if (!API) return;
  const checked = document.querySelector('input[name="plane"]:checked');
  const idx = Number(checked?.value);
  const tcPlane = planes[idx];
  if (!tcPlane) throw new Error("Crie um plano de corte com a tesoura e clique em Atualizar planos.");
  if (!API.viewer?.getCamera || !API.viewer?.setCamera) {
    throw new Error("Esta versão do visualizador não disponibiliza o controle de câmera pela API.");
  }
  const before = await API.viewer.getCamera();
  log("Câmera antes de alinhar", before);
  if (!savedCamera) savedCamera = cloneCamera(before);

  const planeId = checked.dataset.planeId;
  const flip = toggleFlip && viewAlignment?.planeId === planeId ? !viewAlignment.flip : false;
  const anchor = toggleFlip && viewAlignment?.planeId === planeId ? viewAlignment : null;
  const { camera, meta } = computeSectionCamera(tcPlane, before, { flip, anchor });

  log("Aplicando câmera ortogonal", { camera, lado: flip ? "invertido (+normal)" : "padrão (-normal)" });
  await API.viewer.setCamera(camera, { animationTime: 300 });
  try {
    const after = await API.viewer.getCamera();
    log("Câmera após alinhar", after);
  } catch (err) {
    log("Leitura de câmera após alinhar falhou", String(err));
  }

  viewAlignment = { planeId, flip, target: meta.target, distance: meta.distance, orthoSize: meta.orthoSize };
  $("btn-flip-view").hidden = false;
  $("btn-restore-view").hidden = false;
  progress(`Vista alinhada em projeção ortogonal (${flip ? "lado invertido" : "sentido da tesoura"}).`);
}

async function restorePreviousView() {
  if (!API || !savedCamera) return;
  await API.viewer.setCamera(savedCamera, { animationTime: 300 });
  log("Vista anterior restaurada", savedCamera);
  try {
    const after = await API.viewer.getCamera();
    log("Câmera após restaurar vista", after);
  } catch (err) {
    log("Leitura de câmera após restaurar falhou", String(err));
  }
  savedCamera = null;
  viewAlignment = null;
  $("btn-flip-view").hidden = true;
  $("btn-restore-view").hidden = true;
  progress("Vista anterior restaurada.");
}

function renderModels() {
  const box = $("models");
  const file = $("file").files?.[0];
  box.innerHTML = "";

  if (file) {
    box.innerHTML = `<p>Usando arquivo local: <strong></strong></p>`;
    box.querySelector("strong").textContent = file.name;
    if (EMBEDDED && models.length) {
      box.innerHTML += '<p class="hint">Ele será alinhado com o 1º modelo marcado abaixo.</p>';
    } else return;
  }

  if (!EMBEDDED) {
    box.innerHTML = '<p class="hint">Escolha um arquivo .ifc.</p>';
    return;
  }
  if (!models.length) {
    box.innerHTML += '<p class="hint">Nenhum modelo carregado no visualizador.</p>';
    return;
  }
  const summary = document.createElement("p");
  summary.id = "models-summary";
  summary.className = "hint";
  box.append(summary);
  const updateSummary = () => {
    const ifcs = models.filter(m => /\.ifc$/i.test(m.name || ""));
    const checkedCount = ifcs.filter(m => modelChoices.get(m.id) ?? true).length;
    summary.textContent = ifcs.length
      ? `${checkedCount} de ${ifcs.length} IFC(s) marcado(s). Desmarque modelos longe da tesoura para baixar mais rápido.`
      : "Nenhum modelo IFC carregado.";
  };
  models.forEach((m, i) => {
    const isIfc = /\.ifc$/i.test(m.name || "");
    const label = document.createElement("label");
    label.className = "check" + (isIfc ? "" : " disabled");
    label.innerHTML = `<input type="checkbox" value="${i}" ${isIfc ? "checked" : "disabled"}/> `;
    const input = label.querySelector("input");
    input.checked = isIfc && (modelChoices.get(m.id) ?? true);
    input.onchange = () => {
      modelChoices.set(m.id, input.checked);
      updateSummary();
    };
    label.append(m.name || m.id);
    if (!isIfc) label.title = "Só IFC é suportado. Exporte o modelo como IFC e envie ao projeto.";
    box.append(label);
  });
  updateSummary();
}

function selectModels(checked) {
  for (const model of models) if (/\.ifc$/i.test(model.name || "")) modelChoices.set(model.id, checked);
  renderModels();
}

// ---------------- token e download ----------------

// Um token de verdade é uma string longa; "pending", "denied" etc. são só status.
const isToken = (v) => typeof v === "string" && v.length > 30 && !/\s/.test(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function onToken(value) {
  if (value === "denied") {
    tokenWaiters.forEach((w) => w.reject(new Error("Permissão de token negada.")));
    tokenWaiters = [];
  } else if (isToken(value)) {
    accessToken = value;
    tokenWaiters.forEach((w) => w.resolve(value));
    tokenWaiters = [];
  }
}

async function getToken(force = false, signal) {
  signal?.throwIfAborted();
  if (accessToken && !force) return accessToken;
  accessToken = null;
  for (let i = 0; i < 3; i++) {
    const r = await API.extension.requestPermission("accesstoken");
    signal?.throwIfAborted();
    if (isToken(r)) return (accessToken = r);
    if (r === "denied") throw new Error("Permissão de token negada.");
    if (r === "pending") break;
    log("Status inesperado do token", r);
    await sleep(500);
    signal?.throwIfAborted();
  }
  progress("Autorize o acesso na janela do Trimble Connect…");
  return new Promise((resolve, reject) => {
    const waiter = { resolve: value => finish(null, value), reject: err => finish(err) };
    const abort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(new Error("Tempo esgotado esperando autorização.")), 120000);
    function finish(error, value) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      tokenWaiters = tokenWaiters.filter(item => item !== waiter);
      if (error) reject(error);
      else resolve(value);
    }
    tokenWaiters.push(waiter);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

const REGION_HOSTS = {
  northamerica: "https://app.connect.trimble.com/tc/api/2.0/",
  europe: "https://app21.connect.trimble.com/tc/api/2.0/",
  asia: "https://app31.connect.trimble.com/tc/api/2.0/",
  australia: "https://app32.connect.trimble.com/tc/api/2.0/",
};

function apiBase() {
  const loc = String(project?.location || "northAmerica").toLowerCase();
  return REGION_HOSTS[loc] || REGION_HOSTS.northamerica;
}

// Chamada autenticada; se vier 401 (token vencido/inválido), pede um token novo e repete uma vez.
async function authedFetch(url, signal) {
  let res = await fetch(url, { signal, headers: { Authorization: `Bearer ${await getToken(false, signal)}` } });
  if (res.status === 401) {
    log("401 — pedindo novo token");
    res = await fetch(url, { signal, headers: { Authorization: `Bearer ${await getToken(true, signal)}` } });
  }
  return res;
}

async function downloadModel(model, signal, onProgress = null) {
  const base = apiBase();
  const v = model.versionId ? `?versionId=${encodeURIComponent(model.versionId)}` : "";
  const candidates = [`${base}files/fs/${model.id}/downloadurl${v}`, `${base}files/${model.id}/downloadurl${v}`];

  let url = null;
  for (const c of candidates) {
    try {
      const res = await authedFetch(c, signal);
      if (!res.ok) {
        log(`downloadurl ${res.status}`, c);
        continue;
      }
      const body = await res.json();
      url = body.url || body.downloadUrl;
      if (url) break;
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      log("Erro em downloadurl", String(err));
    }
  }
  if (!url) throw new Error("Não consegui o link de download do modelo. Use 'Carregar IFC do computador'.");

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Falha no download do IFC (${res.status}). Use 'Carregar IFC do computador'.`);
  const totalHeader = Number(res.headers.get("Content-Length"));
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;
  try { assertIfcSize(total); }
  catch (error) { await res.body?.cancel(); throw error; }

  if (!res.body?.getReader) return res.arrayBuffer();
  const reader = res.body.getReader();
  const startMs = performance.now();
  let lastEmit = startMs;
  let loaded = 0;
  let buf = total > 0 ? new Uint8Array(total) : null;
  let chunks = buf ? null : [];
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      const nextLoaded = loaded + value.byteLength;
      assertIfcSize(nextLoaded);
      if (buf) {
        if (nextLoaded <= buf.byteLength) {
          buf.set(value, loaded);
        } else {
          chunks = [buf.subarray(0, loaded), value];
          buf = null;
        }
      } else {
        chunks.push(value);
      }
      loaded = nextLoaded;
      const now = performance.now();
      if (onProgress && now - lastEmit >= 250) {
        lastEmit = now;
        const elapsedSec = Math.max((now - startMs) / 1000, 0.05);
        onProgress({ loaded, total, mbPerSec: loaded / 1e6 / elapsedSec });
      }
    }
  } catch (err) {
    try { await reader.cancel(); } catch {}
    throw err;
  }
  if (buf) return loaded === buf.byteLength ? buf.buffer : buf.slice(0, loaded).buffer;
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const chunk of chunks) { out.set(chunk, off); off += chunk.byteLength; }
  return out.buffer;
}

async function getModelMetadata(model, signal) {
  const version = model.versionId ? `?versionId=${encodeURIComponent(model.versionId)}` : "";
  const response = await authedFetch(`${apiBase()}files/${encodeURIComponent(model.id)}${version}`, signal);
  if (!response.ok) throw new Error(`Metadados do IFC indisponíveis (${response.status}).`);
  return response.json();
}

// ---------------- alinhamento IFC <-> visualizador ----------------

/**
 * Compara caixas envolventes dos mesmos objetos no IFC (m) e no visualizador
 * para descobrir escala e deslocamento: viewer = s * ifc + t.
 */
async function calibrate(modelId, ifcModel, signal) {
  const samples = await ifcModel.sampleBoxes(40);
  signal?.throwIfAborted();
  if (!samples.length) throw new Error("sem amostras");

  // A documentação pede o GUID descompactado; o compactado fica como reserva.
  const formats = [
    ["descompactado", (g) => expandIfcGuid(g) || g],
    ["descompactado maiúsculo", (g) => (expandIfcGuid(g) || g).toUpperCase()],
    ["compactado", (g) => g],
  ];
  let runtimeIds = [];
  let hits = -1;
  for (const [name, fmt] of formats) {
    let r = [];
    try {
      r = (await API.viewer.convertToObjectRuntimeIds(modelId, samples.map((s) => fmt(s.guid)))) || [];
      signal?.throwIfAborted();
    } catch (err) {
      signal?.throwIfAborted();
      log(`convertToObjectRuntimeIds (${name}) falhou`, String(err));
    }
    const h = r.filter((x) => x != null).length;
    log(`GUIDs ${name}: ${h}/${samples.length} encontrados`);
    if (h > hits) [runtimeIds, hits] = [r, h];
    if (h === samples.length) break;
  }
  const byRuntime = new Map();
  runtimeIds.forEach((rid, i) => rid != null && byRuntime.set(rid, samples[i]));
  if (!byRuntime.size) throw new Error("GUIDs do IFC não encontrados no visualizador");

  const vboxes = await API.viewer.getObjectBoundingBoxes(modelId, [...byRuntime.keys()]);
  signal?.throwIfAborted();
  const pairs = [];
  for (const vb of vboxes || []) {
    const s = byRuntime.get(vb.id);
    const box = vb.boundingBox;
    if (!s || !box?.min || !box?.max) continue;
    pairs.push({ ifc: { min: s.min, max: s.max }, v: { min: vec(box.min), max: vec(box.max) } });
  }
  if (!pairs.length) throw new Error("caixas do visualizador indisponíveis");

  return fitAlignment(pairs); // escala (potência de 10), rotação em Z e deslocamento
}

// ---------------- gerar ----------------

function withAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function exportLocalJob() {
  if (generation) return;
  if (!API) throw new Error("Conecte ao Trimble antes de exportar a configuração.");
  const plane = planes[Number(document.querySelector('input[name="plane"]:checked')?.value)];
  if (!plane) throw new Error("Escolha o plano da tesoura.");
  const checked = [...document.querySelectorAll('#models input[type="checkbox"]:checked')].map(c => models[Number(c.value)]);
  const options = {
    depth: Number($("opt-depth").value), direction: $("opt-depth-reverse").checked ? 1 : -1,
    units: $("opt-units").value, mirror: $("opt-mirror").checked,
    grid: $("opt-grid").checked, hatching: $("opt-hatch").checked,
    onlySelected: $("opt-selected").checked,
  };
  if (!$("opt-depth").value.trim()) throw new Error("Informe a profundidade em metros.");
  const run = { controller: new AbortController(), session: null, refreshPending: false };
  generation = run;
  const controls = [...document.querySelectorAll("main input, main select, main button")];
  const disabled = controls.map(c => c.disabled);
  controls.forEach(c => { c.disabled = true; });
  $("btn-cancel").hidden = false; $("btn-cancel").disabled = false;
  try {
    progress("Consultando referências de alinhamento para o processamento local…");
    const job = await buildTrimbleJob({ project: { ...project, region: project?.location }, plane, options, models: checked, api: API, signal: run.controller.signal });
    run.controller.signal.throwIfAborted();
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    offerDownload(new Blob([JSON.stringify(job, null, 2)], { type: "application/json" }), "corte-trimble.json");
    for (const warning of job.warnings) log("Processamento local", warning);
    progress(`Configuração exportada: ${job.models.length} modelo(s). Abra no Corte DXF Local e escolha os IFCs da mesma revisão.` +
      (job.warnings.length ? " Há referências a conferir; veja o Log." : ""));
  } catch (error) {
    if (run.controller.signal.aborted) progress("Exportação cancelada.");
    else throw error;
  } finally {
    controls.forEach((c, i) => { c.disabled = disabled[i]; });
    $("btn-cancel").hidden = true; generation = null;
    if (run.refreshPending) refresh();
  }
}

async function generate() {
  if (generation) return;
  const run = { controller: new AbortController(), session: null, refreshPending: false };
  generation = run;
  const signal = run.controller.signal;
  const controls = [...document.querySelectorAll("main input, main select, main button")];
  const disabled = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  $("btn-cancel").hidden = false;
  $("btn-cancel").disabled = false;
  $("download").innerHTML = "";
  $("skipped-files").replaceChildren();
  $("warnings").hidden = true;
  $("local-hint").hidden = true;
  $("slow-hint").hidden = true;
  if (downloadUrl) { URL.revokeObjectURL(downloadUrl); downloadUrl = null; }
  let currentFile = "", stage = "opções";
  let slowTimer = null;
  try {
    const opts = {
      onlySelected: $("opt-selected").checked, mirror: $("opt-mirror").checked,
      units: $("opt-units").value, depth: Number($("opt-depth").value),
      direction: $("opt-depth-reverse").checked ? 1 : -1,
      grid: $("opt-grid").checked, hatching: $("opt-hatch").checked,
      hatchNative: $("opt-hatch").checked,
    };
    updatePointsOption();
    const includePoints = EMBEDDED && !$("points-option").hidden && $("opt-points").checked;
    if (!$("opt-depth").value.trim() || !Number.isFinite(opts.depth) || opts.depth < 0) {
      throw new Error("Informe uma profundidade em metros, maior ou igual a zero.");
    }
    slowTimer = setTimeout(() => {
      if (!generation || signal.aborted) return;
      $("slow-hint").hidden = false;
      $("btn-fast-mode").hidden = !(opts.depth > 0);
      $("btn-fast-mode").disabled = false;
    }, SLOW_HINT_MS);
    log("Profundidade da vista", { metros: opts.depth, sentido: opts.direction });
    const scale = opts.units === "m" ? 1 : 1000;
    const file = $("file").files?.[0];
    let tcPlane = null;
    if (EMBEDDED) {
      const i = Number(document.querySelector('input[name="plane"]:checked')?.value);
      tcPlane = planes[i];
      if (!tcPlane) throw new Error("Crie um plano de corte com a tesoura e clique em Atualizar planos.");
    }
    const manualPlane = {
      point: ["px", "py", "pz"].map(id => Number($(id).value) / 1000),
      normal: ["nx", "ny", "nz"].map(id => Number($(id).value)),
    };
    const basePlane = EMBEDDED
      ? { point: [tcPlane.positionX / 1000, tcPlane.positionY / 1000, tcPlane.positionZ / 1000],
          normal: [tcPlane.directionX, tcPlane.directionY, tcPlane.directionZ] }
      : manualPlane;
    // Base 2D comum no espaço do visualizador (m): mantém modelos movidos/girados e pontos alinhados entre si.
    const drawingPlane = makeSectionPlane(basePlane.point, basePlane.normal, { mirror: opts.mirror });
    const checked = [...document.querySelectorAll('#models input[type="checkbox"]:checked')].map(c => models[Number(c.value)]);
    const jobs = file
      ? [{ label: file.name, modelId: checked[0]?.id, getBuffer: async () => {
          assertIfcSize(file.size);
          return { buffer: await file.arrayBuffer(), source: "local" };
        } }]
      : checked.map(m => ({ label: m.name, modelId: m.id, getBuffer: (onDownloadProgress) => source.get(m, project?.id, { signal, onDownloadProgress }) }));
    if (!jobs.length) throw new Error(EMBEDDED ? "Marque ao menos um modelo IFC." : "Escolha um arquivo .ifc.");

    // Resolva a seleção antes de baixar: modelos sem objetos selecionados são dispensados.
    if (EMBEDDED && opts.onlySelected) {
      stage = "seleção de objetos";
      const selection = await withAbort(API.viewer.getSelection(), signal);
      for (let i = jobs.length - 1; i >= 0; i--) {
        const job = jobs[i];
        const entry = selection?.find(item => item.modelId === job.modelId);
        if (!entry?.objectRuntimeIds?.length) { jobs.splice(i, 1); continue; }
        currentFile = job.label;
        try {
          const ids = await withAbort(API.viewer.convertToObjectIds(job.modelId, entry.objectRuntimeIds), signal);
          job.filterGuids = new Set((ids || []).map(canonGuid).filter(Boolean));
          if (!job.filterGuids.size) throw new Error("Não consegui identificar os objetos selecionados neste modelo.");
        } catch (error) {
          if (signal.aborted) throw error;
          job.selectionError = error;
        }
      }
      if (!jobs.length) throw new Error("Nenhum objeto selecionado nos modelos IFC marcados.");
    }
    log("Lote", { arquivos: jobs.length });
    const layers = new Map();
    const skipped = [];
    let completed = 0;
    let total = 0, sectionTotal = 0, viewTotal = 0, unverified = false;
    for (const [index, job] of jobs.entries()) {
      signal.throwIfAborted();
      currentFile = job.label;
      currentBatchPrefix = `[${index + 1}/${jobs.length}] `;
      stage = job.selectionError ? "seleção de objetos" : "obtenção do IFC";
      let result;
      const timings = {};
      try {
        if (job.selectionError) throw job.selectionError;
        const tFetch = performance.now();
        progress(`${currentBatchPrefix}Obtendo ${job.label}…`);
        const onDownloadProgress = ({ loaded, total: totalBytes, mbPerSec }) => {
          const loadedMb = (loaded / 1e6).toFixed(1);
          const speed = mbPerSec.toFixed(1);
          if (totalBytes > 0) {
            const totalMb = (totalBytes / 1e6).toFixed(1);
            const pct = Math.min(100, Math.round((loaded * 100) / totalBytes));
            setProgressText(`${currentBatchPrefix}Baixando ${job.label} — ${loadedMb} / ${totalMb} MB (${pct}%, ${speed} MB/s)…`);
          } else {
            setProgressText(`${currentBatchPrefix}Baixando ${job.label} — ${loadedMb} MB (${speed} MB/s)…`);
          }
        };
        let { buffer, source: origin } = await withAbort(job.getBuffer(onDownloadProgress), signal);
        timings.obtencaoMs = Math.round(performance.now() - tFetch);
        signal.throwIfAborted();
        const fileSize = buffer.byteLength;
        const mb = (fileSize / 1e6).toFixed(1);
        log("Origem do IFC", { arquivo: job.label, origem: origin, MB: +mb, obtencaoMs: timings.obtencaoMs });
        const heavyWarning = fileSize >= WARN_IFC_BYTES;
        if (heavyWarning) {
          log("IFC grande no navegador", {
            arquivo: job.label,
            MB: +mb,
            dica: "Para arquivos muito pesados, você pode usar profundidade 0, desativar hachura ou exportar para o Corte DXF Local.",
          });
        }

        let cutStart = performance.now();
        const formatProgress = (info) => {
          const sec = Math.round((performance.now() - cutStart) / 1000);
          const prefix = `[${index + 1}/${jobs.length}] ${job.label}`;
          if (info.phase === "sample") {
            setProgressText(`${prefix} — amostrando referências (${info.done}/${info.total}, ${sec}s)…`);
          } else if (info.phase === "cut") {
            setProgressText(`${prefix} — processando malhas (${info.meshes} malhas, ${info.elements} elementos, ${sec}s)…`);
          } else if (info.phase === "hatch") {
            setProgressText(`${prefix} — gerando hachura (${info.pieces} peças, ${sec}s)…`);
          } else if (info.phase === "chain") {
            setProgressText(`${prefix} — montando polilinhas (${info.types} camada(s), ${sec}s)…`);
          }
        };

        stage = "leitura do IFC";
        progress(`[${index + 1}/${jobs.length}] Lendo ${job.label} (${mb} MB)…` +
          (heavyWarning ? " Arquivo grande: pode demorar. Se travar, use profundidade 0 ou o Corte DXF Local." : ""));
        const tOpen = performance.now();
        run.session = createIfcSession({ onProgress: formatProgress });
        await run.session.open(buffer);
        buffer = null; // o ArrayBuffer foi transferido para o worker
        timings.aberturaMs = Math.round(performance.now() - tOpen);

        stage = "alinhamento";
        const tAlign = performance.now();
        let calib = null;
        if (EMBEDDED && job.modelId) {
          try {
            calib = await withAbort(calibrate(job.modelId, run.session, signal), signal);
            log("Alinhamento", { escala: calib.s, rotacaoGraus: +calib.thetaDeg.toFixed(3),
              deslocamento_m: calib.shift.map((v) => +v.toFixed(3)),
              erroMedio_m: +calib.residual.toFixed(3), objetosUsados: `${calib.n}/${calib.total}` });
          } catch (err) {
            if (signal.aborted || err.readerFailure) throw err;
            unverified = true;
            log("Sem alinhamento automático, usando coordenadas do IFC", String(err));
          }
          if (calib && calib.residual > MAX_ALIGN_ERROR_M) {
            throw new Error(`Alinhamento não confiável (erro médio de ${(calib.residual * 100).toFixed(0)} cm). Confira as coordenadas no Log.`);
          }
        }
        timings.alinhamentoMs = Math.round(performance.now() - tAlign);
        signal.throwIfAborted();

        stage = "corte e projeção";
        cutStart = performance.now();
        progress(`[${index + 1}/${jobs.length}] Gerando corte de ${job.label}…`);
        const plane = EMBEDDED ? alignPlane(drawingPlane, calib) : drawingPlane;
        result = await run.session.cut(plane, { ...opts, scale, filterGuids: job.filterGuids || null });
        timings.corteMs = Math.round(performance.now() - cutStart);
        log("Tempos do arquivo", { arquivo: job.label, ...timings });
      } catch (err) {
        if (signal.aborted) throw err;
        const memoryLimit = isMemoryOrReaderLimitError(err?.message);
        const reason = memoryLimit
          ? "IFC muito pesado ou incompatível com o leitor." : (err?.message || String(err));
        skipped.push(job.label);
        const item = document.createElement("li");
        item.textContent = `${job.label} — ${reason}`;
        $("skipped-files").append(item);
        $("warnings").hidden = false;
        // Arquivo acima do limite do navegador: leva direto ao processamento local.
        if (err?.code === "IFC_TOO_LARGE" || memoryLimit) {
          $("local-hint").hidden = false;
          $("local-processing").open = true;
        } else $("log-box").open = true;
        log("IFC ignorado", { arquivo: job.label, etapa: stage, motivo: reason,
          mensagem: err?.message || String(err), elemento: err.ifcContext, stack: err.stack });
        continue;
      } finally {
        run.session?.close();
        run.session = null;
      }
      // Só incorpora um modelo depois que todo o trabalho do leitor terminou.
      stage = "agregação do desenho";
      for (const [name, layerData] of result.layers) {
        if (!layers.has(name)) layers.set(name, { chunks: [] });
        layers.get(name).chunks.push(layerData);
        log(`Camada ${name}: ${countLayerItems(layerData)} linhas`);
      }
      total += result.elementCount;
      sectionTotal += result.sectionElementCount;
      viewTotal += result.viewElementCount;
      completed++;
    }
    currentFile = "";
    stage = "gravação do DXF";
    if (!completed) throw new Error("Nenhum IFC pôde ser processado. Confira os arquivos ignorados abaixo.");
    if (!total && !layers.has("EIXOS")) {
      throw new Error(opts.depth > 0
        ? "Nenhum contorno encontrado nessa profundidade. Aumente a distância ou inverta o sentido da profundidade."
        : "O plano não cortou nenhum elemento. Confira a posição da tesoura.");
    }
    let pointCount = 0, pointsFailed = false;
    if (includePoints && !API.markup?.getSinglePointMarkups) {
      log("Pontos marcados: esta versão do Trimble Connect não oferece as marcações pela API.");
    } else if (includePoints) {
      stage = "pontos marcados";
      try {
        const marked = await withAbort(readMarkedPoints(API, project?.id), signal);
        if (marked.length) {
          // Os pontos já vêm em metros no espaço do visualizador — mesmo referencial do drawingPlane.
          for (const [name, lines] of markedPointLayers(marked, { plane: drawingPlane, scale })) layers.set(name, lines);
          pointCount = marked.length;
          log("Pontos marcados no DXF", {
            alinhado: !unverified,
            pontos: marked.map(p => {
              const d = (p.x - drawingPlane.point[0]) * drawingPlane.normal[0] +
                (p.y - drawingPlane.point[1]) * drawingPlane.normal[1] +
                (p.z - drawingPlane.point[2]) * drawingPlane.normal[2];
              return { nome: p.name, m: [p.x, p.y, p.z], distanciaDoPlano_m: +d.toFixed(3) };
            }),
          });
        }
      } catch (err) {
        if (signal.aborted) throw err;
        pointsFailed = true;
        log("Pontos marcados não incluídos", String(err?.message || err));
      }
    }
    progress("Montando DXF…");
    await nextFrame();
    signal.throwIfAborted();
    const layerCount = layers.size;
    const tDxf = performance.now();
    const dxf = await buildDxfBlobAsync(layers, {
      units: opts.units,
      signal,
      onProgress: (done, totalItems) => {
        if (totalItems > 0) {
          const pct = Math.min(100, Math.round((done * 100) / totalItems));
          setProgressText(`Montando DXF (${pct}%)…`);
        }
      },
    });
    log("DXF montado", { dxfMs: Math.round(performance.now() - tDxf), MB: +(dxf.size / 1e6).toFixed(2) });
    layers.clear();
    const name = `corte_${skipped.length ? 'parcial_' : ''}${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}.dxf`;
    offerDownload(dxf, name);
    progress(`Pronto: ${completed} arquivo(s), ${total} elemento(s), ${sectionTotal} no plano, ${viewTotal} em vista, ${layerCount} camada(s).` +
      (pointCount ? ` ${pointCount} ponto(s) marcado(s) na camada PONTOS.` : "") +
      (pointsFailed ? " Os pontos marcados não entraram; veja o Log." : "") +
      (skipped.length ? ` DXF parcial: ${skipped.length} IFC(s) ignorado(s), listados abaixo.` : "") +
      (unverified ? " Atenção: alinhamento não verificado, confira as coordenadas no CAD." : ""));
  } catch (err) {
    if (signal.aborted) {
      progress(run.fastModeRequested
        ? "Modo rápido ativado (profundidade 0). Clique em Gerar DXF para gerar somente a linha de corte."
        : "Geração cancelada.");
      return;
    }
    const detail = err?.message || String(err);
    log("Detalhes da falha", { arquivo: currentFile, etapa: stage, mensagem: detail,
      elemento: err.ifcContext, stack: err.stack });
    const memoryLimit = isMemoryOrReaderLimitError(detail);
    if (memoryLimit) {
      $("local-hint").hidden = false;
      $("local-processing").open = true;
    }
    const explanation = memoryLimit
      ? "O leitor IFC atingiu o limite de memória do navegador ou encontrou geometria incompatível. Tente profundidade 0, menos modelos por vez ou use o Corte DXF Local."
      : detail;
    const element = err.ifcContext
      ? ` Elemento #${err.ifcContext.expressID}${err.ifcContext.type ? ' (' + err.ifcContext.type + ')' : ''}.` : "";
    throw new Error(`${currentFile ? 'Arquivo “' + currentFile + '” — ' : ''}${stage}: ${explanation}${element} Use “Baixar Log” para obter os detalhes completos.`);
  } finally {
    if (slowTimer) clearTimeout(slowTimer);
    $("slow-hint").hidden = true;
    currentBatchPrefix = "";
    run.session?.close();
    controls.forEach((control, index) => { control.disabled = disabled[index]; });
    $("btn-cancel").hidden = true;
    generation = null;
    if (run.refreshPending) refresh();
  }
}

function offerDownload(text, name) {
  downloadUrl = URL.createObjectURL(text);
  const a = document.createElement("a");
  a.href = downloadUrl;
  a.download = name;
  a.textContent = `Baixar ${name}`;
  a.className = "download";
  $("download").innerHTML = "";
  $("download").append(a);
  a.click();
}

function onError(err) {
  progress("Erro: " + (err?.message || err));
  $("log-box").open = true;
  console.error(err);
}

init();
