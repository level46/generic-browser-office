/** The presentations kept in this browser (shared/db.js). */
import { StoreError, storeFor } from '../../shared/db.js';

const store = storeFor('presentations');
export { StoreError as ApiError };
export { uploadImage } from '../../texts/js/store.js';

export const listPresentations = store.list;
export const getPresentation = store.get;
export const createPresentation = store.create;
export const deletePresentation = store.remove;
export const savePresentation = store.save;
/** Earlier versions (newest first), and one of them with its contents. */
export const listVersions = store.versions;
export const getVersion = store.version;
