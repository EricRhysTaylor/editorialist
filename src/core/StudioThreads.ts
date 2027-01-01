import type { App } from "obsidian";
import { isPathInFolderScope } from "./VaultScope";
import { editorReplyKey, GENERAL_COMMENTS_TITLE, type EditorResponseSceneInput } from "./review/EditorResponse";
import type { WordPlacement } from "./word/WordTrackedChanges";

// Batch records span books. Never infer ownership from the active dialog or
// the scene ID alone, even if just one comment in the batch has a reply.
export function wordFolder(folder: string | null, imported: readonly string[], scenes: readonly { notePath: string; title?: string }[],
	isTarget: (path: string) => boolean): string | undefined {
	if (!folder || !imported.length || !scenes.length) return;
	const paths = new Set(imported);
	// composeEditorResponse groups shared memos under a synthetic heading.
	for (const scene of scenes) {
		if (scene.notePath === "" && scene.title === GENERAL_COMMENTS_TITLE) continue;
		if (!paths.has(scene.notePath)) return;
	}
	for (const path of paths) if (!isPathInFolderScope(path, folder) || !isTarget(path)) return;
	return folder;
}

interface WordTurn {
	sceneId: string;
	batch: string;
	key: string;
	by: string;
	prompt: string;
	quote: string;
	previous?: string;
	text: string;
}

interface Threads {
	open(folder: string, key: string): Promise<void>;
	receive(folder: string, rows: WordTurn[]): Promise<number>;
	respond(folder: string, replies: { key: string; text: string; batch: string }[]): Promise<number>;
}

export function studioThreads(app: App): Threads | undefined {
	// SAFE: Obsidian does not type its loaded-plugin registry.
	const host = app as App & { plugins?: { plugins?: Record<string, { studioThreadsV1?: Threads }> } };
	return host?.plugins?.plugins?.["radial-timeline"]?.studioThreadsV1;
}

// A Word preview can contain unplaced memos. Require one actual, persisted
// human memo in this batch and scene, with a unique response key.
export function wordTurns(batch: string, placements: WordPlacement[], scenes: EditorResponseSceneInput[]): WordTurn[] {
	const matches = new Map<string, { sceneId: string; key: string; by: string } | null>();
	for (const scene of scenes) {
		for (const memo of scene.memos) {
			if (memo.source.batchId !== batch || memo.kind !== "memo" || !memo.body) continue;
			const body = memo.body;
			const identity = JSON.stringify([memo.source.wordCommentId, body]);
			matches.set(identity, matches.has(identity) || !scene.sceneId || memo.contributor.kind !== "human" ? null : {
				sceneId: scene.sceneId, by: memo.contributor.displayName, key: editorReplyKey(scene.notePath, batch, memo),
			});
		}
	}
	const rows: WordTurn[] = [];
	for (const placement of placements) {
		const { sceneId, studioReply, original } = placement;
		const match = matches.get(JSON.stringify([placement.commentIds[0], original])) ?? matches.get(JSON.stringify([undefined, original]));
		if (!match || !studioReply || match.sceneId !== sceneId || placement.operation !== "memo") continue;
		rows.push({ ...match, batch, ...(placement.studioParentText ? { previous: placement.studioParentText } : {}), prompt: studioReply.prompt, quote: placement.studioPassage ?? studioReply.passage, text: studioReply.reply });
	}
	return rows;
}
