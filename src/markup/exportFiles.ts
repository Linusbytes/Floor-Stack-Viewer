import { Zip, ZipPassThrough } from 'fflate';

// Counts refer to the individual outputs, even when delivered in one ZIP.
type Result = { saved: number; requested: number; cancelled: boolean; error?: string };
type Produce = (index: number) => Promise<Uint8Array>;
type Pickers = {
  showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle>;
};

function validate(names: string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    // Names must be single, portable path components, including inside the ZIP.
    if (!name.trim() || /[\x00-\x1f\\/:*?"<>|]|[. ]$/.test(name) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
      throw new Error(`Invalid output name “${name}”.`);
    }
    const key = name.normalize().toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate output name “${name}”.`);
    seen.add(key);
  }
}

const conflict = () => new Error('This name already exists. Choose another folder.');

async function checkAvailable(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    await dir.getFileHandle(name, { create: false });
  } catch (err) {
    if ((err as DOMException)?.name === 'NotFoundError') return;
    if ((err as DOMException)?.name !== 'TypeMismatchError') throw err;
  }
  throw conflict();
}

function mime(name: string): string {
  return /\.xfdf$/i.test(name) ? 'application/vnd.adobe.xfdf' : 'application/pdf';
}

async function write(handle: FileSystemFileHandle, parts: AsyncIterable<Blob> | Blob[], fresh = false): Promise<void> {
  // Older browsers ignore mode. Request an exclusive writer where available.
  const options = { keepExistingData: false, mode: 'exclusive' };
  const stream = await handle.createWritable(options);
  try {
    if (fresh && (await handle.getFile()).size) throw conflict();
    for await (const part of parts) await stream.write(part);
    await stream.close();
  } catch (err) {
    try { await stream.abort(); } catch { /* retain the original error */ }
    throw err;
  }
}

// ZipPassThrough stores already-compressed PDFs verbatim. Drain each entry
// before producing the next so the save picker can stream directly to disk.
async function* archive(names: string[], produce: Produce): AsyncGenerator<Blob> {
  const chunks: BlobPart[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const [i, name] of names.entries()) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(await produce(i), true);
    yield new Blob(chunks.splice(0), { type: 'application/zip' });
  }
  zip.end();
  yield new Blob(chunks, { type: 'application/zip' });
}

function download(name: string, blob: Blob): void {
  const link = document.createElement('a');
  link.download = name;
  const url = URL.createObjectURL(blob);
  link.href = url;
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

/** Call directly from the export click. Only a successful close confirms a save. */
export async function saveOutputs(names: string[], produce: Produce, onSaved: (index: number) => void): Promise<Result> {
  const result: Result = { saved: 0, requested: 0, cancelled: false };
  if (!names.length) return result;
  names = names.slice();
  const multiple = names.length > 1;
  const target = multiple ? 'Drawings.zip' : names[0];
  const type = multiple ? 'application/zip' : mime(target);
  const pickers = window as Pickers;
  let dir: FileSystemDirectoryHandle | undefined;
  let file: FileSystemFileHandle | undefined;
  try {
    validate(names);
    if (multiple && pickers.showDirectoryPicker) {
      dir = await pickers.showDirectoryPicker({ mode: 'readwrite' });
    } else if (pickers.showSaveFilePicker) {
      file = await pickers.showSaveFilePicker({
        suggestedName: target,
        types: [{ description: target, accept: { [type]: [target.slice(target.lastIndexOf('.'))] } }],
      });
    }
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') result.cancelled = true;
    else result.error = err instanceof Error ? err.message : String(err);
    return result;
  }

  let current = target;
  const bytes = async (i: number) => {
    current = names[i];
    const data = await produce(i);
    if (!data.byteLength) throw new Error('The export is empty.');
    if (!dir) current = target;
    return data;
  };
  try {
    if (dir) {
      for (const name of names) {
        current = name;
        await checkAvailable(dir, name);
      }
      for (const [i, name] of names.entries()) {
        const data = await bytes(i);
        // There is no atomic create-only flag. Re-check after potentially slow PDF generation.
        await checkAvailable(dir, name);
        const handle = await dir.getFileHandle(name, { create: true });
        await write(handle, [new Blob([data as BlobPart], { type: mime(name) })], true);
        result.saved++;
        onSaved(i);
      }
    } else {
      const parts = multiple ? archive(names, bytes) : [new Blob([await bytes(0) as BlobPart], { type })];
      if (file) {
        await write(file, parts);
        result.saved = names.length;
        names.forEach((_, i) => onSaved(i));
      } else {
        const blobs: Blob[] = [];
        for await (const part of parts) blobs.push(part);
        download(target, multiple ? new Blob(blobs, { type }) : blobs[0]);
        result.requested = names.length;
      }
    }
  } catch (err) {
    result.error = `${current}: ${err instanceof Error ? err.message : err}`;
  }
  return result;
}
