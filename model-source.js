// Mantém apenas os bytes do IFC em cache. A geometria e a memória WASM são
// liberadas pelo leitor após cada modelo, independentemente deste cache.
export const MAX_IFC_BYTES = 1024 * 1024 * 1024;
export const WARN_IFC_BYTES = 100 * 1024 * 1024;

export function assertIfcSize(size, maxFileBytes = MAX_IFC_BYTES) {
  if (!hasSize(size) || Number(size) <= maxFileBytes) return;
  const mb = bytes => (bytes / (1024 * 1024)).toFixed(1).replace(".", ",");
  const error = new Error(`IFC muito pesado (${mb(Number(size))} MB). O limite por arquivo é ${mb(maxFileBytes)} MB.`);
  error.code = "IFC_TOO_LARGE";
  error.size = Number(size);
  error.maxFileBytes = maxFileBytes;
  throw error;
}

const hasSize = size => size != null && Number.isFinite(Number(size)) && Number(size) >= 0;
const matchesModel = (loaded, model) => loaded &&
  (loaded.id == null || String(loaded.id) === String(model.id)) &&
  (!model.versionId || loaded.versionId == null || String(loaded.versionId) === String(model.versionId));

export function createModelSource({ getLoadedModel, getMetadata, download, onStatus = () => {}, maxBytes = 64 * 1024 * 1024, maxFileBytes = MAX_IFC_BYTES, loadedModelTimeoutMs = 5000 }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("Limite de cache inválido.");
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) throw new Error("Limite de arquivo inválido.");
  if (!Number.isSafeInteger(loadedModelTimeoutMs) || loadedModelTimeoutMs <= 0) throw new Error("Tempo de espera do host inválido.");
  const cache = new Map();
  let totalBytes = 0;

  function keyOf(model, projectId) {
    if (!projectId || !model.id || !model.versionId) return null;
    return JSON.stringify([String(projectId), String(model.id), String(model.versionId)]);
  }

  function remove(key) {
    totalBytes -= cache.get(key).size;
    cache.delete(key);
  }

  function remember(key, blob) {
    if (!key || blob.size > maxBytes || maxBytes === 0) return;
    if (cache.has(key)) remove(key);
    while (totalBytes + blob.size > maxBytes) remove(cache.keys().next().value);
    cache.set(key, blob);
    totalBytes += blob.size;
  }

  return {
    async get(model, projectId, { signal, onDownloadProgress = null } = {}) {
      signal?.throwIfAborted();
      const key = keyOf(model, projectId);
      if (key && cache.has(key)) {
        const blob = cache.get(key);
        assertIfcSize(blob.size, maxFileBytes);
        cache.delete(key);
        cache.set(key, blob);
        onStatus("cache", model);
        const buffer = await waitFor(blob.arrayBuffer(), signal);
        return { buffer, source: "cache" };
      }

      assertIfcSize(model.size, maxFileBytes);
      if (!hasSize(model.size) && getMetadata) {
        try {
          const metadata = await waitFor(getMetadata(model, signal), signal, loadedModelTimeoutMs);
          if (matchesModel(metadata, model)) assertIfcSize(metadata.size, maxFileBytes);
        } catch (error) {
          signal?.throwIfAborted();
          if (error?.code === "IFC_TOO_LARGE") throw error;
          // Metadados opcionais podem não estar disponíveis para esta revisão.
          // O tamanho ainda será validado no conteúdo do host ou no download.
        }
      }

      if (getLoadedModel) {
        onStatus("trimble", model);
        let loadedContent = null;
        try {
          const loaded = await waitFor(getLoadedModel(model.id), signal, loadedModelTimeoutMs);
          if (matchesModel(loaded, model)) {
            assertIfcSize(loaded.file?.size, maxFileBytes);
            loadedContent = await waitFor(originalIfc(loaded.blob, maxFileBytes), signal);
          }
        } catch (error) {
          signal?.throwIfAborted();
          if (error?.code === "IFC_TOO_LARGE") throw error;
          // O host pode não fornecer o conteúdo carregado. Usa o IFC original
          // pela API de arquivos quando o blob está ausente ou indisponível.
        }
        if (loadedContent) {
          if (loadedContent.bytes) {
            const { bytes } = loadedContent;
            if (key && maxBytes > 0 && bytes.byteLength <= maxBytes) remember(key, new Blob([bytes]));
            return { buffer: bytes.buffer, source: "trimble" };
          }
          const buffer = await waitFor(loadedContent.blob.arrayBuffer(), signal);
          remember(key, loadedContent.blob);
          return { buffer, source: "trimble" };
        }
      }

      onStatus("download", model);
      signal?.throwIfAborted();
      const buffer = await waitFor(download(model, signal, onDownloadProgress), signal);
      assertIfcSize(buffer?.byteLength, maxFileBytes);
      const header = buffer instanceof ArrayBuffer ? new Blob([new Uint8Array(buffer, 0, Math.min(256, buffer.byteLength))]) : null;
      if (!header || !await waitFor(isIfc(header), signal)) {
        throw new Error(`O conteúdo recebido de "${model.name || model.id}" não é um IFC STEP válido. Confira o arquivo e tente novamente.`);
      }
      // Arquivos maiores que o orçamento não ganham uma segunda cópia em Blob.
      if (key && maxBytes > 0 && buffer.byteLength <= maxBytes) remember(key, new Blob([buffer]));
      return { buffer, source: "download" };
    },

    clear() {
      cache.clear();
      totalBytes = 0;
    },

    prune(models, projectId) {
      const current = new Set(models.map(model => keyOf(model, projectId)).filter(Boolean));
      for (const key of cache.keys()) if (!current.has(key)) remove(key);
    },
  };
}

// O RPC do host não aceita AbortSignal. Interrompe a espera e ignora a resposta
// tardia, sem manter o arquivo no cache nem iniciar um download após cancelar.
function waitFor(promise, signal, timeoutMs = 0) {
  if (!signal && !timeoutMs) return promise;
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    if (timeoutMs) timer = setTimeout(() => {
      cleanup();
      reject(new Error("Tempo esgotado consultando o IFC carregado no Trimble."));
    }, timeoutMs);
    Promise.resolve(promise).then(value => {
      cleanup();
      if (signal?.aborted) reject(signal.reason);
      else resolve(value);
    }, error => {
      cleanup();
      reject(error);
    });
    if (signal?.aborted) abort();
  });
}

async function originalIfc(content, maxFileBytes) {
  if (typeof content === "string") {
    // O Workspace API também pode devolver base64. Valida cabeçalho e tamanho estimado
    // antes de decodificar a string inteira em memória.
    let prefix = "";
    let cleanLen = 0;
    let lastNonSpace = 0;
    let secondLastNonSpace = 0;
    for (let i = 0; i < content.length; i++) {
      const ch = content.charCodeAt(i);
      if (ch === 32 || ch === 10 || ch === 13 || ch === 9) continue;
      if (prefix.length < 344) prefix += content[i];
      secondLastNonSpace = lastNonSpace;
      lastNonSpace = ch;
      cleanLen++;
    }
    if (cleanLen < 16) return null;
    let headBin;
    try {
      headBin = atob(prefix);
    } catch {
      return null;
    }
    const header = new TextDecoder().decode(Uint8Array.from(headBin.slice(0, 256), char => char.charCodeAt(0)));
    if (!/^\s*ISO-10303-21\s*;/i.test(header)) return null;
    const pad = lastNonSpace === 61 ? (secondLastNonSpace === 61 ? 2 : 1) : 0;
    const estimatedBytes = Math.floor((cleanLen * 3) / 4) - pad;
    assertIfcSize(estimatedBytes, maxFileBytes);

    const binary = atob(content);
    assertIfcSize(binary.length, maxFileBytes);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes };
  }
  if (Object.prototype.toString.call(content) === "[object Blob]" &&
    typeof content.arrayBuffer === "function" && typeof content.slice === "function" &&
    Number.isSafeInteger(content.size) && content.size >= 0) {
    if (!await isIfc(content)) return null;
    assertIfcSize(content.size, maxFileBytes);
    return { blob: content };
  }
  return null;
}

async function isIfc(blob) {
  const header = await blob.slice(0, 256).text();
  return /^\s*ISO-10303-21\s*;/i.test(header);
}
