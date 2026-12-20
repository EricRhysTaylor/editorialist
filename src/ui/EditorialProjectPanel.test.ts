// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { TFile } from "obsidian";
import { addDays } from "../core/planning/PlanProgress";
import { createEditorialProject } from "../core/planning/EditorialProject";
import { emptyRevisionPlan, localDate } from "../core/planning/RevisionPlan";
import { planDayLabel } from "../core/planning/WorkPresentation";
import { EditorialProjectPanel, type ProjectPanelHost, type QueueHead } from "./EditorialProjectPanel";
import type { TrackTarget } from "../core/planning/EngagementTrack";

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));
// Planner logic depends on the weekday, the week boundary and the date itself, so pin the clock
// (Date only; timers stay real) to an ordinary mid-week noon instead of whenever the suite runs.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("opens a target's collapsed section in another window", () => {
	const foreignWindow = new Window();
	const doc = foreignWindow.document;
	const root = doc.createElement("div"), details = doc.createElement("details"), row = doc.createElement("div");
	row.setAttribute("data-task-id", "task-1");
	details.appendChild(row); root.appendChild(details); doc.body.appendChild(root);
	Object.defineProperty(details, "instanceOf", { value: () => true });
	Object.defineProperty(row, "scrollIntoView", { value: vi.fn() });
	Object.defineProperty(row, "removeClass", { value: (name: string) => row.classList.remove(name) });
	Object.defineProperty(row, "addClass", { value: (name: string) => row.classList.add(name) });
	const panel = new EditorialProjectPanel({} as ProjectPanelHost);
	// Happy DOM shares constructors between windows; model the main window's separate class.
	vi.stubGlobal("HTMLDetailsElement", class MainWindowDetails {});
	// SAFE: verify the track's navigation into a target rendered in an Obsidian pop-out.
	(panel as unknown as { revealTarget(root: HTMLElement, target: TrackTarget): void }).revealTarget(root as unknown as HTMLElement, { kind: "task", id: "task-1", title: "Draft", done: false });
	expect(details instanceof HTMLDetailsElement).toBe(false);
	expect(details.open).toBe(true);
	expect(row.scrollIntoView).toHaveBeenCalledOnce();
	root.remove();
});

function nextUp(day: string): HTMLElement {
	let id = 0;
	const project = createEditorialProject("Morgan Lee", "2026-11-30", () => String(++id));
	const head: QueueHead = { title: "Revise the series overview", kindLabel: "Engagement task", detail: "Developmental edit", taskId: null, day, open: null };
	const host = { app: {}, plan: { ...emptyRevisionPlan(), project }, deliveries: [], busy: false, getReviewers: () => [], nextInQueue: () => head, wordCounts: {} };
	const root = document.createElement("div");
	// SAFE: the overview reaches the host only through the members stubbed above.
	new EditorialProjectPanel(host as unknown as ProjectPanelHost).renderOverview(root);
	return root.querySelector<HTMLElement>(".editorialist-project__next")!;
}

function engagement(sent = true, files: TFile[] = [], letterDay = "2026-11-09"): { root: HTMLElement; save: ReturnType<typeof vi.fn>; archiveFile: ReturnType<typeof vi.fn> } {
	let id = 0;
	const project = createEditorialProject("Morgan Lee", "2026-11-30", () => String(++id));
	project.milestones.push({ id: "letter", title: "Query letter drafted", day: letterDay }, { id: "call", title: "Call with Morgan", day: "2020-01-06" });
	project.materials.push({ id: "query", title: "Query letter", kind: "document", required: false, source: "Publisher/Query Letter.md", exportPath: "", milestoneId: "letter", requirements: [], approvedDigest: null, check: null, uploads: [] });
	project.tasks.push({ id: "draft", title: "Draft query letter", materialId: "query", milestoneId: null, done: true }, { id: "upload", title: "Upload files", materialId: null, milestoneId: null, done: false });
	if (sent) project.records.push({ id: "sent", day: "2026-11-09", kind: "sent", description: "Sent to Morgan Lee", filenames: "", referencePath: "", archive: { copy: "Editorialist/Engagement history/x/Query letter.docx", digest: "a".repeat(64) }, materialId: "query" });
	const save = vi.fn(async (_expected: unknown, _next: unknown) => {});
	const archiveFile = vi.fn(async () => ({ copy: "Editorialist/Engagement history/kept.docx", digest: "b".repeat(64) }));
	const app = { vault: { getFiles: () => files, getAbstractFileByPath: (path: string) => files.find((file) => file.path === path) ?? null } };
	const host = { app, plan: { ...emptyRevisionPlan(), project }, deliveries: [], busy: false, save, service: { archiveFile }, getReviewers: () => [], nextInQueue: () => null, wordCounts: {} };
	const root = document.createElement("div");
	// SAFE: the overview reaches the host only through the members stubbed above.
	new EditorialProjectPanel(host as unknown as ProjectPanelHost).renderOverview(root);
	return { root, save, archiveFile };
}
const overview = (): HTMLElement => engagement().root;
const lastDialog = (): HTMLElement => [...document.querySelectorAll<HTMLElement>(".editorialist-project-dialog")].pop()!;

// The dialog last opened, and its field by label.
function dialogField(label: string): HTMLInputElement {
	const dialogs = document.querySelectorAll(".editorialist-project-dialog");
	const field = [...dialogs[dialogs.length - 1]!.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label));
	return field!.querySelector("input")!;
}

describe("Recording that a document was sent", () => {
	it("records the newly chosen filename when editing an older activity", async () => {
		const project = createEditorialProject("Morgan Lee", "2026-11-30", () => "project-1");
		const record = { id: "old", day: "2026-11-09", kind: "sent" as const, description: "Sent the draft", filenames: "Old draft.docx", referencePath: "" };
		project.records.push(record);
		const save = vi.fn(async (_expected: unknown, _next: unknown) => {});
		const keepCopy = vi.fn(async () => ({ copy: "Editorialist/Engagement history/new.docx", digest: "a".repeat(64) }));
		const host = { app: { vault: { getFiles: () => [] } }, plan: { ...emptyRevisionPlan(), project }, service: { keepCopy }, save };
		const panel = new EditorialProjectPanel(host as unknown as ProjectPanelHost);
		(Reflect.get(panel, "recordActivity") as (value: typeof record) => void).call(panel, record);
		const form = dialogField("File names").closest("form")!;
		const input = form.querySelector<HTMLInputElement>('input[type="file"]')!;
		const file = new File(["new content"], "New draft.docx");
		Object.defineProperty(input, "files", { value: [file], configurable: true });
		input.dispatchEvent(new Event("change"));
		form.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
		const next = save.mock.calls[0]![1] as { project: { records: Array<{ filenames: string }> } };
		expect(next.project.records[0]?.filenames).toBe("New draft.docx");
	});

	it("keeps edits to typed filenames when the file selection is unchanged", async () => {
		const project = createEditorialProject("Morgan Lee", "2026-11-30", () => "project-2");
		const record = { id: "old", day: "2026-11-09", kind: "sent" as const, description: "Sent the draft", filenames: "Old draft.docx", referencePath: "" };
		project.records.push(record);
		const save = vi.fn(async (_expected: unknown, _next: unknown) => {});
		const host = { app: { vault: { getFiles: () => [] } }, plan: { ...emptyRevisionPlan(), project }, save };
		const panel = new EditorialProjectPanel(host as unknown as ProjectPanelHost);
		(Reflect.get(panel, "recordActivity") as (value: typeof record) => void).call(panel, record);
		const names = dialogField("File names"); names.value = "Corrected name.docx";
		names.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
		const next = save.mock.calls[0]![1] as { project: { records: Array<{ filenames: string }> } };
		expect(next.project.records[0]?.filenames).toBe("Corrected name.docx");
	});
	it("says plainly that an unsent document is not sent yet, with a way to record it", () => {
		const card = engagement(false, [], "2099-01-05").root.querySelector<HTMLElement>(".editorialist-project__document")!;
		// Its only task is done, so the one step left is sending it.
		expect(card.dataset.documentState).toBe("ready");
		expect(card.querySelector(".editorialist-project__document-head .editorialist-project__row-deadline")?.textContent).toBe("Ready to send · due Jan 5");
		expect(card.querySelector(".editorialist-project__document-status")?.getAttribute("aria-label")).toBe("Ready to send");
		expect(card.querySelector(".editorialist-project__send.is-unsent")?.textContent).toContain("Not sent yet");
		expect(card.querySelector(".editorialist-project__send.is-unsent button")?.textContent).toBe("Record sending…");
	});

	it("says a ready document past its due date is overdue, in words and to a screen reader", () => {
		// Due Nov 9, 2026, every task done, not sent.
		const card = engagement(false).root.querySelector<HTMLElement>(".editorialist-project__document")!;
		expect(card.querySelector(".editorialist-project__document-head")?.classList.contains("is-overdue")).toBe(true);
		expect(card.querySelector(".editorialist-project__document-head .editorialist-project__row-deadline")?.textContent).toBe("Ready to send · due Nov 9 · overdue");
		expect(card.querySelector(".editorialist-project__document-status")?.getAttribute("aria-label")).toBe("Ready to send, overdue");
	});

	it("records the send in a form of its own: the day, today unless changed, and the file", async () => {
		const { root, save } = engagement(false);
		root.querySelector<HTMLButtonElement>(".editorialist-project__send.is-unsent button")!.click();
		const day = dialogField("Sent to Morgan Lee on");
		const dialog = lastDialog();
		expect(dialog.querySelector(".editorialist-dialog__bar .modal-title")?.textContent).toBe("Record sending “Query letter”");
		expect([...dialog.querySelectorAll("label")].map((item) => item.firstChild?.textContent)).toEqual(["Sent to Morgan Lee on", "File you sent"]);
		expect(day.value).toBe(localDate(new Date()));
		day.value = "2026-11-10";
		day.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(save).toHaveBeenCalled());
		const next = save.mock.calls[0]![1] as { project: { records: { kind: string; day: string; materialId?: string; description: string }[] } };
		expect(next.project.records).toEqual([expect.objectContaining({ kind: "sent", day: "2026-11-10", materialId: "query", description: "Sent to Morgan Lee" })]);
	});

	it("shows a file chosen from the computer by name in the field, and removes it on request", () => {
		const { root } = engagement(false);
		root.querySelector<HTMLButtonElement>(".editorialist-project__send.is-unsent button")!.click();
		const dialog = lastDialog();
		const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
		Object.defineProperty(input, "files", { value: [new File(["text"], "Query letter Nov 28.docx")], configurable: true });
		input.dispatchEvent(new Event("change"));
		const picked = dialog.querySelector<HTMLElement>(".editorialist-project__file-picked")!;
		expect(picked.hidden).toBe(false);
		expect(picked.textContent).toContain("Query letter Nov 28.docx");
		expect(picked.textContent).toContain("from your computer");
		expect(dialogField("File you sent").hidden).toBe(true);
		picked.querySelector<HTMLButtonElement>(".editorialist-project__file-remove")!.click();
		expect(picked.hidden).toBe(true);
		expect(dialogField("File you sent").hidden).toBe(false);
	});

	it("records a recent export picked with one click, keeping a copy of it", async () => {
		const exported = Object.assign(new TFile(), { path: "Export/Query letter Nov 28.docx", basename: "Query letter Nov 28", extension: "docx", stat: { mtime: Date.now() } });
		const { root, save, archiveFile } = engagement(false, [exported]);
		root.querySelector<HTMLButtonElement>(".editorialist-project__send.is-unsent button")!.click();
		const dialog = lastDialog();
		expect(dialog.querySelector(".editorialist-project__file-suggestions-label")?.textContent).toBe("Recent exports");
		dialog.querySelector<HTMLButtonElement>(".editorialist-project__file-suggestion:not(.editorialist-project__file-browse)")!.click();
		expect(dialog.querySelector(".editorialist-project__file-picked-name")?.textContent).toBe("Query letter Nov 28.docx");
		expect(dialog.querySelector(".editorialist-project__file-note")?.textContent).toBe("When you save, a copy of Query letter Nov 28.docx is kept in Editorialist/Engagement history.");
		dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(save).toHaveBeenCalled());
		expect(archiveFile).toHaveBeenCalledWith(expect.any(String), "Export/Query letter Nov 28.docx");
		const next = save.mock.calls[0]![1] as { project: { records: { referencePath: string; archive?: { copy: string } }[] } };
		expect(next.project.records[0]).toEqual(expect.objectContaining({ referencePath: "Export/Query letter Nov 28.docx", archive: expect.objectContaining({ copy: "Editorialist/Engagement history/kept.docx" }) }));
	});

	// Record activity may be a file received from the editor, not one the author exported.
	it("offers recent files in Record activity without calling them exports", () => {
		const returned = Object.assign(new TFile(), { path: "Inbox/Query letter - Morgan's notes.docx", basename: "Query letter - Morgan's notes", extension: "docx", stat: { mtime: Date.now() } });
		const host = { app: { vault: { getFiles: () => [returned], getAbstractFileByPath: () => returned } }, plan: { ...emptyRevisionPlan(), project: createEditorialProject("Morgan Lee", "2026-11-30", () => "project-3") }, save: vi.fn() };
		const panel = new EditorialProjectPanel(host as unknown as ProjectPanelHost);
		(Reflect.get(panel, "recordActivity") as () => void).call(panel);
		const dialog = lastDialog();
		expect(dialog.querySelector(".editorialist-project__file-suggestions-label")?.textContent).toBe("Recent files");
		expect(dialog.querySelector(".editorialist-project__file-suggestion:not(.editorialist-project__file-browse)")?.textContent).toContain("Morgan's notes");
	});

	it("keeps the document's own form to the document, with no send fields", async () => {
		const { root, save } = engagement(false);
		root.querySelector<HTMLButtonElement>("[data-plan-section='materials'] .editorialist-project__add")!.click();
		dialogField("Document title").value = "Synopsis";
		expect(lastDialog().textContent).not.toContain("Sent to");
		const source = dialogField("Working document");
		source.value = "Missing/Synopsis.md";
		const form = source.closest("form")!;
		form.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(lastDialog().querySelector(".editorialist-dialog__footer [role='alert']")?.textContent).toContain("Choose an existing file"));
		source.value = "";
		form.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		const next = save.mock.calls[0]![1] as { project: { materials: { title: string }[] } };
		expect(next.project.materials.map((item) => item.title)).toEqual(["Query letter", "Synopsis"]);
	});

	it("records a revised send beside the earlier one", async () => {
		const { root, save } = engagement();
		root.querySelector<HTMLButtonElement>(".editorialist-project__send-again button")!.click();
		expect(lastDialog().querySelector(".editorialist-dialog__bar .modal-title")?.textContent).toBe("Record another send of “Query letter”");
		const day = dialogField("Sent to Morgan Lee on");
		day.value = "2026-11-10";
		day.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		const again = save.mock.calls[0]![1] as { project: { records: { day: string }[] } };
		expect(again.project.records.map((item) => item.day)).toEqual(["2026-11-09", "2026-11-10"]);
	});

	it("edits a send in the same form, showing its file, and takes it back only from its own button", async () => {
		const { root, save } = engagement();
		root.querySelector<HTMLButtonElement>(".editorialist-project__send .editorialist-project__row-actions button:last-child")!.click();
		const dialog = lastDialog();
		expect(dialog.querySelector(".editorialist-dialog__bar .modal-title")?.textContent).toBe("Edit sending “Query letter”");
		expect(dialogField("Sent to Morgan Lee on").value).toBe("2026-11-09");
		expect(dialog.querySelector(".editorialist-project__file-picked")?.textContent).toContain("Query letter.docx");
		expect(dialog.querySelector(".editorialist-project__file-picked")?.textContent).toContain("copy kept");
		[...dialog.querySelectorAll("button")].find((item) => item.textContent === "Take back this send")!.click();
		await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		const taken = save.mock.calls[0]![1] as { project: { records: unknown[] } };
		expect(taken.project.records).toEqual([]);
	});

	it("keeps a task's form to the task", () => {
		const { root } = engagement();
		root.querySelector<HTMLButtonElement>(".editorialist-project__document-tasks .editorialist-project__row-actions button")!.click();
		expect(lastDialog().querySelector(".editorialist-dialog__bar .modal-title")?.textContent).toBe("Edit engagement task");
		expect(lastDialog().textContent).not.toContain("Sent to");
		expect(lastDialog().textContent).not.toContain("Working document");
	});
});

describe("Documents, tasks and milestones on the engagement overview", () => {
	it("shows a document once, with its task and the file it was sent as", () => {
		const root = overview();
		const cards = root.querySelectorAll<HTMLElement>(".editorialist-project__document");
		expect(cards).toHaveLength(1);
		expect(cards[0]!.dataset.documentState).toBe("sent");
		expect(cards[0]!.querySelector(".editorialist-project__document-tasks")?.textContent).toContain("Draft query letter");
		const send = cards[0]!.querySelector(".editorialist-project__send")!;
		expect(send.querySelector(".editorialist-project__row-title")?.textContent).toBe("Sent to Morgan Lee");
		expect(send.querySelector(".editorialist-project__row-meta")?.textContent).toBe(`${planDayLabel("2026-11-09")} · Query letter.docx, copy kept`);
	});

	it("shows a document as one closed line saying when it went out, with the rest inside", () => {
		const card = overview().querySelector<HTMLDetailsElement>("details.editorialist-project__document")!;
		expect(card.open).toBe(false);
		expect(card.getAttribute("name")).toBe("editorialist-documents");
		const line = card.querySelector(":scope > summary")!;
		expect(line.querySelector(".editorialist-project__row-title")?.textContent).toBe("Query letter");
		expect(line.querySelector(".editorialist-project__row-meta")?.textContent).toBe(`Sent ${planDayLabel("2026-11-09")}`);
		// The tasks, sends and the document's own controls are inside, not on the line.
		expect(line.querySelector("button")).toBeNull();
		expect(card.querySelector(".editorialist-project__document-body .editorialist-project__document-tasks")).not.toBeNull();
	});

	it("gives an unsent document's due date on its line, without open tasks it does not have", () => {
		const line = engagement(false).root.querySelector(".editorialist-project__document > summary .editorialist-project__row-meta")!;
		expect(line.textContent).toContain(planDayLabel("2026-11-09"));
		expect(line.textContent).not.toMatch(/Sent|task/);
	});

	it("keeps the editor card to its own details, with no collaboration link set", () => {
		const actions = overview().querySelector(".editorialist-project__hero > .editorialist-project__actions")!;
		expect([...actions.querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Engagement details"]);
		expect(overview().querySelector(".editorialist-project__return")).toBeNull();
	});

	it("lists only tasks without a document under other tasks", () => {
		const tasks = overview().querySelector<HTMLElement>("[data-plan-section='tasks']")!;
		expect(tasks.textContent).toContain("Other tasks");
		expect(tasks.textContent).toContain("Upload files");
		expect(tasks.textContent).not.toContain("Draft query letter");
	});

	it("reads a milestone as done from what is due on it, with no circle of its own", () => {
		const milestones = overview().querySelector<HTMLElement>("[data-plan-section='milestones']")!;
		const [call, letter] = milestones.querySelectorAll(".editorialist-project__milestone");
		expect(letter!.classList.contains("is-done")).toBe(true);
		expect(letter!.textContent).toContain(`${planDayLabel("2026-11-09")} · Done`);
		expect(milestones.querySelector(".editorialist-project__check")).toBeNull();
		// A bare date that has gone by is past, not done.
		expect(call!.classList.contains("is-passed")).toBe(true);
		expect(call!.classList.contains("is-done")).toBe(false);
		expect(call!.textContent).toContain("Passed, nothing attached");
	});
});

describe("Next up on the engagement overview", () => {
	it("marks a session whose day has passed as overdue, as Today and the queue do", () => {
		const yesterday = addDays(localDate(new Date()), -1);
		const card = nextUp(yesterday);
		expect(card.classList.contains("is-overdue")).toBe(true);
		expect(card.querySelector(".editorialist-project__next-overdue")?.textContent).toBe(`Overdue · ${planDayLabel(yesterday)}`);
		expect(card.textContent).not.toContain("Scheduled");
	});

	it("keeps a session still to come as scheduled", () => {
		const card = nextUp(addDays(localDate(new Date()), 2));
		expect(card.classList.contains("is-overdue")).toBe(false);
		expect(card.querySelector(".editorialist-project__next-overdue")).toBeNull();
		expect(card.querySelector(".editorialist-project__next-meta")?.textContent).toContain("Scheduled");
	});
});
