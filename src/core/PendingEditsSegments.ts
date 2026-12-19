import { inquirySource } from "./PendingEditDisplay";
import { saveOpenEditors } from "../services/SaveOpenEditors";
import type { App, TFile } from "obsidian";
import type {
	PendingEditSegment,
	PendingEditsSceneItem,
} from "../models/PendingEditSegment";

export const PENDING_EDITS_FRONTMATTER_KEY = "Pending Edits";

export function isInquiryLine(line: string): boolean {
	return Boolean(inquirySource(line));
}

export function extractInquiryBriefLinkTarget(segment: PendingEditSegment): string | null {
	return segment.kind === "inquiry" ? inquirySource(segment.text)?.target ?? null : null;
}

export function splitFieldLines(raw: string): string[] {
	if (!raw) {
		return [];
	}

	return raw.split(/\r?\n/);
}

export function detectNewline(raw: string): string {
	return raw.includes("\r\n") ? "\r\n" : "\n";
}

export function parsePendingEditsField(
	scenePath: string,
	sceneTitle: string,
	sceneOrder: number,
	rawField: string,
): PendingEditSegment[] {
	const trimmedField = rawField?.trim() ?? "";
	if (!trimmedField) {
		return [];
	}

	const lines = splitFieldLines(rawField);
	const humanLines: string[] = [];
	const inquiryLines: string[] = [];

	for (const line of lines) {
		if (!line.trim()) {
			continue;
		}

		if (isInquiryLine(line)) {
			inquiryLines.push(line);
		} else {
			humanLines.push(line);
		}
	}

	const segments: PendingEditSegment[] = [];

	if (humanLines.length > 0) {
		segments.push({
			id: `${scenePath}::human`,
			kind: "human",
			scenePath,
			sceneTitle,
			sceneOrder,
			text: humanLines.join("\n"),
			lines: [...humanLines],
		});
	}

	inquiryLines.forEach((line, index) => {
		segments.push({
			id: `${scenePath}::inquiry::${index}`,
			kind: "inquiry",
			scenePath,
			sceneTitle,
			sceneOrder,
			text: line,
			lines: [line],
		});
	});

	return segments;
}

export function hasPendingEdits(rawField: unknown): boolean {
	return typeof rawField === "string" && rawField.trim().length > 0;
}

export function readPendingEditsField(app: App, file: TFile): string {
	const cache = app.metadataCache.getFileCache(file);
	const raw: unknown = cache?.frontmatter?.[PENDING_EDITS_FRONTMATTER_KEY];
	return typeof raw === "string" ? raw : "";
}

export interface DrainResult {
	outcome: "written" | "skipped" | "not_found";
	nextValue: string;
}

export function computeFieldAfterDrain(
	rawField: string,
	segment: PendingEditSegment,
): DrainResult {
	const newline = detectNewline(rawField);
	const lines = splitFieldLines(rawField);

	if (segment.kind === "human") {
		const remaining = lines.filter((line) => !line.trim() || isInquiryLine(line));
		const next = remaining.join(newline).trim();
		if (next === (rawField ?? "").trim()) {
			return { outcome: "skipped", nextValue: rawField ?? "" };
		}
		return { outcome: "written", nextValue: next };
	}

	const [targetLine] = segment.lines;
	if (!targetLine) {
		return { outcome: "not_found", nextValue: rawField ?? "" };
	}

	const indexToRemove = lines.findIndex((line) => line === targetLine);
	if (indexToRemove === -1) {
		return { outcome: "not_found", nextValue: rawField ?? "" };
	}

	const remaining = lines.slice(0, indexToRemove).concat(lines.slice(indexToRemove + 1));
	const next = remaining.join(newline).trim();
	return { outcome: "written", nextValue: next };
}

export async function drainSegmentFromFrontmatter(
	app: App,
	file: TFile,
	segment: PendingEditSegment,
): Promise<DrainResult> {
	let result: DrainResult = { outcome: "skipped", nextValue: "" };

	await saveOpenEditors(app, file.path);
	await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
		const currentRaw = typeof frontmatter[PENDING_EDITS_FRONTMATTER_KEY] === "string"
			? frontmatter[PENDING_EDITS_FRONTMATTER_KEY]
			: "";
		result = computeFieldAfterDrain(currentRaw, segment);
		if (result.outcome === "written") {
			frontmatter[PENDING_EDITS_FRONTMATTER_KEY] = result.nextValue;
		}
	});

	return result;
}

export function buildSceneItems(
	sceneInputs: Array<{ path: string; title: string; order: number; rawField: string }>,
): PendingEditsSceneItem[] {
	// Deduplicate by scenePath. Upstream sources (e.g. radial-timeline's getSceneData)
	// can occasionally emit the same scene more than once; without this guard the queue
	// would contain duplicate segment IDs and Next would appear stuck because findIndex
	// always returns the first match.
	const byPath = new Map<string, PendingEditsSceneItem>();
	for (const input of sceneInputs) {
		if (byPath.has(input.path)) {
			continue;
		}
		const segments = parsePendingEditsField(input.path, input.title, input.order, input.rawField);
		if (segments.length === 0) {
			continue;
		}
		byPath.set(input.path, {
			scenePath: input.path,
			sceneTitle: input.title,
			sceneOrder: input.order,
			rawField: input.rawField,
			segments,
		});
	}
	return Array.from(byPath.values()).sort((a, b) => a.sceneOrder - b.sceneOrder);
}
