/**
 * The files an author most likely sent: documents made for sending (Word,
 * PDF and the like, as an export produces), changed lately, newest first.
 * Recording a send then starts from the file just exported instead of a
 * search through the whole vault.
 */

export interface VaultFileLike { path: string; basename: string; extension: string; stat: { mtime: number } }

/** Where Editorialist keeps a copy of each file sent, one folder per copy, inside the vault. */
export const KEPT_COPIES_FOLDER = "Editorialist/Engagement history";

/** The kinds of file sent to an editor; a note in the vault is the working document, not what was sent. */
const SENT_KINDS = new Set(["docx", "doc", "pdf", "odt", "rtf", "epub", "pages"]);
const RECENT_DAYS = 30;
const SHOWN = 3;

export function suggestSentFiles(files: readonly VaultFileLike[], now: number): string[] {
	const since = now - RECENT_DAYS * 86400000;
	return files
		// A copy kept of a file already sent is not a new export.
		.filter((file) => SENT_KINDS.has(file.extension.toLowerCase()) && file.stat.mtime >= since && !file.path.startsWith(`${KEPT_COPIES_FOLDER}/`))
		.sort((a, b) => b.stat.mtime - a.stat.mtime)
		.slice(0, SHOWN)
		.map((file) => file.path);
}
