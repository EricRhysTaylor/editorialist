import type { App } from "obsidian";
import { editorReplyKey, type EditorResponseSceneInput } from "./review/EditorResponse";
import type { WordPlacement } from "./word/WordTrackedChanges";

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
			matches.set(body, matches.has(body) || !scene.sceneId || memo.contributor.kind !== "human" ? null : {
				sceneId: scene.sceneId, by: memo.contributor.displayName, key: editorReplyKey(scene.notePath, batch, memo),
			});
		}
	}
	const rows: WordTurn[] = [];
	for (const placement of placements) {
		const { sceneId, studioReply, original } = placement;
		const match = matches.get(original);
		if (!match || !studioReply || match.sceneId !== sceneId || placement.operation !== "memo") continue;
		rows.push({ ...match, batch, ...(placement.studioParentText ? { previous: placement.studioParentText } : {}), prompt: studioReply.prompt, quote: placement.studioPassage ?? studioReply.passage, text: studioReply.reply });
	}
	return rows;
}
