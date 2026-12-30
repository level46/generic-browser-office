/** The 3D models kept in this browser (shared/db.js). */
import { txt } from '../../shared/lang.js';
import { StoreError, getFile, putFile, storeFor } from '../../shared/db.js';

const store = storeFor('models');
export { StoreError as ApiError };
export { uploadImage } from '../../texts/js/store.js';

export const listModels = store.list;
export const getModel = store.get;
export const createModel = store.create;
export const deleteModel = store.remove;
export const saveModel = store.save;
/** Earlier versions (newest first), and one of them with its contents. */
export const listVersions = store.versions;
export const getVersion = store.version;

/** Keep a packed mesh (io.packMesh); returns its address. */
export const uploadMesh = (bytes) => putFile(new Blob([bytes]), 'mesh');
export async function fetchMesh(address) {
  const blob = await getFile(address);
  if (!blob) throw new StoreError(txt('Ein importiertes Teil fehlt'), 404);
  return blob.arrayBuffer();
}
