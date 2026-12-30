/** The texts kept in this browser (shared/db.js), and the pictures in all documents. */
import { StoreError, putFile, storeFor } from '../../shared/db.js';
import { isDefaultPage } from './page.js';

const store = storeFor('documents');
export { StoreError as ApiError };

export const listDocuments = store.list;
export const getDocument = store.get;
/**
 * What is stored for a text: its HTML; its page format unless it is plain A4 portrait; and, if
 * there are any, header and footer, styles, comments, and whether changes are tracked (model.js).
 */
export function docData(html, page, extra = {}) {
  const d = { v: 1, html };
  if (page && !isDefaultPage(page)) d.page = page;
  if (extra.hf) d.hf = extra.hf;
  if (extra.styles) d.styles = extra.styles;
  if (extra.comments?.length) d.comments = extra.comments;
  if (extra.track) d.track = true;
  return d;
}
export const createDocument = (name, html, page = null, extra = {}) => store.create(name, docData(html, page, extra));
export const deleteDocument = store.remove;
export const saveDocument = store.save;
/** Earlier versions of a text (newest first), and one of them with its contents. */
export const listVersions = store.versions;
export const getVersion = store.version;

/** Keep a picture; returns its address (../files/img/<uuid>). */
export const uploadImage = (blob) => putFile(blob, 'img');
