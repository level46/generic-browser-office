/** The films kept in this browser (shared/db.js). */
import { StoreError, list, get, storeFor } from '../../shared/db.js';

const store = storeFor('movies');
export { StoreError as ApiError };
export { uploadImage } from '../../texts/js/store.js';

export const listMovies = store.list;
export const getMovie = store.get;
export const createMovie = store.create;
export const deleteMovie = store.remove;
export const saveMovie = store.save;
/** Earlier versions (newest first), and one of them with its contents. */
export const listVersions = store.versions;
export const getVersion = store.version;
/** The other documents, to take pictures, videos and sounds from (see "Aus Office hinzufügen" in main.js). */
export const listKind = list;
export const getKind = get;
