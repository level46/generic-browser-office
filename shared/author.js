/** The name written to comments and tracked changes (also in Word and PowerPoint files); set on the start page. */
const KEY = 'gbof.author';
export function author() { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } }
export function setAuthor(name) { try { localStorage.setItem(KEY, name.trim().slice(0, 60)); } catch { /* private window */ } }
