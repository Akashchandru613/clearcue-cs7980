// 3D characters: the built-in Rocketbox patients plus custom ones the user
// creates from a photo (rebuilt from the stored photo on load) or uploads as a
// GLB with ARKit blendshapes. Metadata lives in app state (localStorage);
// photos and GLB files live in IndexedDB (store.js), per browser.

import { CHARACTERS } from './avatar3d.js';
import { blobStore } from './store.js';

export function characterOptions(customs = []) {
  return [
    ...Object.values(CHARACTERS).map((c) => [c.id, c.label]),
    ...customs.map((c) => [c.id, `${c.name} · ${c.kind === 'photo' ? `from photo, ${CHARACTERS[c.base]?.sex ?? ''} body` : '3D model upload'}`]),
  ];
}

async function loadImage(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

/** Downscale a user photo for storage (long side ≤ 1280 px) and return a JPEG data URL. */
export async function preparePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { dataUrl: c.toDataURL('image/jpeg', 0.92), width: c.width, height: c.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Load character `id` into `avatar3d`.
 * @returns {Promise<{ info: object, report?: object }>}
 */
export async function loadCharacter(avatar3d, id, customs = [], onProgress = () => {}) {
  if (CHARACTERS[id]) {
    onProgress(`Loading ${CHARACTERS[id].label}…`);
    return { info: await avatar3d.load(CHARACTERS[id]) };
  }
  const custom = customs.find((c) => c.id === id);
  if (!custom) return loadCharacter(avatar3d, 'maria', customs, onProgress);

  if (custom.kind === 'glb') {
    const buffer = await blobStore.get(`glb:${id}`);
    if (!buffer) throw new Error(`The 3D model for “${custom.name}” is not stored in this browser any more. Upload it again.`);
    const url = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
    try {
      onProgress(`Loading ${custom.name}…`);
      return { info: await avatar3d.load({ kind: 'glb', url }) };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // photo character: base body + face rebuilt from the stored photo
  const photo = await blobStore.get(`photo:${id}`);
  if (!photo) throw new Error(`The photo for “${custom.name}” is not stored in this browser any more. Create it again.`);
  onProgress(`Loading the ${CHARACTERS[custom.base]?.sex ?? ''} base body…`);
  // the plain base body: the built-in patients' own styling (Maria's outfit and bob) is not reused
  await avatar3d.load({ kind: 'rocketbox', model: (CHARACTERS[custom.base] ?? CHARACTERS.maria).model });
  const { buildFaceFromPhoto } = await import('./face-transfer.js');
  const { report } = await buildFaceFromPhoto(avatar3d, await loadImage(photo), { ...custom.options, onProgress });
  return { info: avatar3d.info(), report };
}

export async function saveCustomCharacter(meta, { photoDataUrl, glbBuffer }) {
  if (photoDataUrl) await blobStore.put(`photo:${meta.id}`, photoDataUrl);
  if (glbBuffer) await blobStore.put(`glb:${meta.id}`, glbBuffer);
  return meta;
}

export async function deleteCustomCharacter(id) {
  await blobStore.delete(`photo:${id}`);
  await blobStore.delete(`glb:${id}`);
}
