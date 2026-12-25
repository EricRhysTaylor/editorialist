import { feedbackAgenda } from "../core/StudioFeedback";
import { findDirective, isDirective, sameEdit, studioAgenda, studioBatch, verifyStudioBatch, type StudioBridge, type StudioFeedback, type StudioReceipt, type StudioItem } from "../core/StudioReview";
import { IncompleteRollbackError } from "../core/ImportEngine";
import type { Editorialism } from "../models/Editorialism";
import type { ReviewImportBatch } from "../models/ReviewImport";
import type { ReviewSuggestion } from "../models/ReviewSuggestion";

export interface StudioHost {
	previewWord(file: File): Promise<void>;
	refresh(): Promise<void>;
	scope(): { label: string | null; sourceFolder: string | null };
	paths(): Set<string>;
	sceneId(path: string): string | undefined;
	/** Inspect a batch. `discard` takes out the contributors it added, for a send that does not go through. */
	inspect(raw: string): Promise<{ batch: ReviewImportBatch; discard: () => Promise<void> | void; keep: () => void }>;
	/** Import a batch. `onWritten` runs once its review blocks are in the scenes. */
	importBatch(batch: ReviewImportBatch, onWritten: () => void): Promise<boolean>;
	save(agenda: ReturnType<typeof studioAgenda>): Promise<{ filePath: string; cancelled?: boolean }>;
	attribute(author: string, role?: "ai-editor" | "beta-reader"): Promise<void>;
	redraw(): void;
	load(path: string): Promise<Editorialism | null>;
	candidates(): string[];
	decision(path: string, batch: string, id: string): string | undefined;
	batchStatus(batch: string): string | undefined;
	suggestions(path: string): Promise<ReviewSuggestion[]>;
	openDirective(path: string, line: number): Promise<void>;
	openEdit(path: string, id: string): Promise<void>;
}

// A path is a hint. Recover moved files by the unique mark ID, never by the
// title or the quoted words. A copied file must not win an ambiguous lookup.
async function agendas(host: StudioHost, items: StudioItem[], path?: string) {
	const direct = path ? await host.load(path) : null;
	const found = new Map<string, Editorialism | null>();
	const missing = items.filter(item => {
		if (!direct || !findDirective(direct, item)) return true;
		found.set(item.id, direct);
		return false;
	});
	if (missing.length) for (const candidate of host.candidates()) {
		if (candidate === path) continue;
		const doc = await host.load(candidate);
		if (!doc) continue;
		for (const item of missing) if (findDirective(doc, item)) {
			found.set(item.id, found.has(item.id) ? null : doc);
		}
	}
	return found;
}

function sceneReader(host: StudioHost) {
	const cache = new Map<string, Promise<ReviewSuggestion[]>>();
	return async (item: StudioItem) => {
		if (host.sceneId(item.path) !== item.sceneId) return [];
		const pending = cache.get(item.path) ?? host.suggestions(item.path);
		cache.set(item.path, pending);
		return pending;
	};
}

export function createStudioBridge(host: StudioHost): StudioBridge {
	const prepareFeedback = async (feedback: StudioFeedback, reader: boolean) => {
		await host.refresh();
		const scope = host.scope();
		const valid = () => scope.sourceFolder && scope.sourceFolder.replace(/\/$/, "") === feedback.folder.replace(/\/$/, "")
			&& host.scope().sourceFolder === scope.sourceFolder;
		if (!valid() || !scope.label) throw new Error("Select the same book in Studio and Editorialist.");
		const paths = host.paths();
		const items = feedback.items;
		if (!items.length || new Set(items.map(item => item.id)).size !== items.length || items.some(item =>
			!paths.has(item.path) || !/^scn_[a-f0-9]{8,10}$/.test(item.sceneId) || host.sceneId(item.path) !== item.sceneId)) {
			throw new Error("The scenes changed. Check the selected feedback in Studio.");
		}
		const agenda = feedbackAgenda(feedback, scope.label, reader);
		return { agenda, items, valid };
	};
	const saveFeedback = async (feedback: StudioFeedback, reader: boolean): Promise<StudioReceipt> => {
		const { agenda, items, valid } = await prepareFeedback(feedback, reader);
		// A retried save must not create a second copy of a reply.
		const previous = await agendas(host, items);
		if (previous.size) {
			const path = previous.get(items[0]!.id)?.filePath;
			if (!path || items.some(item => previous.get(item.id)?.filePath !== path)) throw new Error("Some feedback has already been saved. Check your Editorialisms.");
			return { type: "file", key: path };
		}
		if (!valid() || items.some(item => host.sceneId(item.path) !== item.sceneId)) throw new Error("Check the active book and scenes before importing.");
		const saved = await host.save(agenda);
		if (saved.cancelled) throw new Error("An Editorialism already exists with that name. Nothing was replaced.");
		await host.attribute(agenda.reviewer, reader ? "beta-reader" : "ai-editor");
		host.redraw();
		return { type: "file", key: saved.filePath };
	};
	return {
		checkFeedback: async feedback => { await prepareFeedback(feedback, false); },
		importFeedback: feedback => saveFeedback(feedback, false),
		savedReaderFeedback: async feedback => {
			const { items, valid } = await prepareFeedback(feedback, true);
			const found = await agendas(host, items);
			const paths: Record<string, string> = {};
			if (!valid()) throw new Error("Check the active book before importing.");
			for (const [id, doc] of found) {
				if (!doc) throw new Error("More than one copy of a reply was found. Check your Editorialisms.");
				paths[id] = doc.filePath;
			}
			return paths;
		},
		importReaderFeedback: feedback => saveFeedback(feedback, true),
		importWord: async (folder, file) => {
			await host.refresh();
			if (!folder || host.scope().sourceFolder?.replace(/\/$/, "") !== folder.replace(/\/$/, "")) {
				throw new Error("Select the same book in Writing Studio and Editorialist before importing replies.");
			}
			await host.previewWord(file);
		},
		isCleaned: receipt => receipt.type === "batch" && host.batchStatus(receipt.key) === "cleaned",
		send: async (pass, linked) => {
			await host.refresh();
			const scope = host.scope();
			const folder = scope.sourceFolder?.replace(/\/$/, "");
			const checkScope = () => {
				if (!folder || folder !== pass.folder.replace(/\/$/, "") || host.scope().sourceFolder !== scope.sourceFolder) {
					throw new Error("Select the same book in Writing Studio and Editorialist before sending.");
				}
			};
			checkScope();
			const files = host.paths();
			if (!scope.label || new Set(pass.items.map(item => item.id)).size !== pass.items.length || !pass.author.trim() || /[\r\n]/.test(pass.author) || !pass.items.length ||
				pass.items.some(item => !files.has(item.path) || !/^[a-f0-9-]{36}$/.test(item.id) ||
					!/^scn_[a-f0-9]{8,10}$/.test(item.sceneId) || host.sceneId(item.path) !== item.sceneId ||
					[item.quote, item.note, item.replacement, pass.author, pass.title, ...item.tags].some(value => /`{3}|~{3}|^===/m.test(value)))) {
				throw new Error("Check the book, scene IDs and review fields. Code fences and review delimiters cannot be sent.");
			}
			const edits: StudioItem[] = [];
			const notes: StudioItem[] = [];
			const recovered = new Map<string, { type: "file" | "batch"; ids: string[] }>();
			const docs = await agendas(host, pass.items.filter(isDirective));
			const read = sceneReader(host);
			// A previous send may have written the note before Studio could save its receipt.
			for (const item of pass.items) {
				let key: string | undefined;
				const type = isDirective(item) ? "file" : "batch";
				if (type === "file") {
					const doc = docs.get(item.id);
					if (doc === null) throw new Error("Multiple Editorialisms contain this mark. Check the copies before sending.");
					key = doc?.filePath;
					if (!key) notes.push(item);
				} else {
					const prior = (await read(item)).filter(s => s.source.studioId === item.id);
					key = prior[0]?.source.batchId;
					if (prior.length && (!key || prior.length > 1 || !sameEdit(prior[0]!, item))) {
						throw new Error("A conflicting Studio edit already exists. Check the scene before sending.");
					}
					if (!key) edits.push(item);
				}
				if (key) {
					const group = recovered.get(key) ?? { type, ids: [] as string[] };
					group.ids.push(item.id);
					recovered.set(key, group);
				}
			}
			const agenda = notes.length ? studioAgenda(pass, scope.label, notes) : null;
			const inspected = edits.length ? await host.inspect(studioBatch(pass, edits)) : null;
			const batch = inspected?.batch ?? null;
			try {
				if (batch) verifyStudioBatch(batch, edits, pass.author);
				checkScope();
				for (const [key, group] of recovered) await linked({ type: group.type, key }, group.ids);
				if (batch) checkScope();
			} catch (error) {
				// Until its edits are imported, a send leaves no contributor behind.
				await inspected?.discard();
				throw error;
			}
			if (batch) {
				// Review blocks left in the scenes keep their contributor: blocks
				// written before the import failed, or ones its rollback could not
				// take out. Any other failure, or a cancel, left the scenes as they were.
				let written = false;
				let imported: boolean;
				try {
					imported = await host.importBatch(batch, () => { written = true; });
				} catch (error) {
					if (!written && !(error instanceof IncompleteRollbackError)) await inspected?.discard();
					else inspected?.keep();
					throw error;
				}
				if (!imported) {
					await inspected?.discard();
					throw new Error("The edits were cancelled. No new comments or questions were sent.");
				}
				inspected?.keep();
			}
			if (batch) await linked({ type: "batch", key: batch.batchId }, edits.map(item => item.id));
			if (agenda) {
				checkScope();
				const result = await host.save(agenda);
				if (result.cancelled) throw new Error("An Editorialism with that name already exists. No file was replaced.");
				await linked({ type: "file", key: result.filePath }, notes.map(item => item.id));
				await host.attribute(pass.author);
			}
			host.redraw();
		},
		status: async (receipt, items) => {
			const result: Record<string, string> = {};
			if (receipt.type === "file") {
				const docs = await agendas(host, items, receipt.key);
				for (const item of items) {
					const doc = docs.get(item.id);
					result[item.id] = (doc && findDirective(doc, item)?.status) ?? "unavailable";
				}
				return result;
			}
			const read = sceneReader(host);
			for (const item of items) {
				const saved = host.decision(item.path, receipt.key, item.id);
				if (saved) { result[item.id] = saved; continue; }
				const cleaned = host.batchStatus(receipt.key) === "cleaned";
				const matches = cleaned ? [] : (await read(item)).filter(s => s.source.batchId === receipt.key && sameEdit(s, item));
				result[item.id] = matches.length === 1 ? matches[0]!.status : cleaned ? "cleaned" : "unavailable";
			}
			return result;
		},
		open: async (receipt, item) => {
			if (receipt.type === "file") {
				const doc = (await agendas(host, [item], receipt.key)).get(item.id);
				const row = doc && findDirective(doc, item);
				if (doc && row) return host.openDirective(doc.filePath, row.lineIndex);
			} else {
				const matches = (await sceneReader(host)(item)).filter(s => s.source.batchId === receipt.key && sameEdit(s, item));
				if (matches.length === 1) return host.openEdit(item.path, matches[0]!.id);
			}
			throw new Error("The linked review is unavailable. Check its file or pass in Editorialist.");
		},
	};
}
