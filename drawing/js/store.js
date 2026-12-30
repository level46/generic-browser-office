/** The pictures kept in this browser (shared/db.js). */
import { StoreError, storeFor } from '../../shared/db.js';

const store = storeFor('paintings');
export { StoreError as ApiError };
export { uploadImage } from '../../texts/js/store.js';

export const listPaintings = store.list;
export const getPainting = store.get;
export const createPainting = store.create;
export const deletePainting = store.remove;
export const savePainting = store.save;
/** Earlier versions (newest first), and one of them with its contents. */
export const listVersions = store.versions;
export const getVersion = store.version;
