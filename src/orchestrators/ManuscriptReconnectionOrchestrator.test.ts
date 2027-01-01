import { afterEach, describe, expect, it, vi } from "vitest";
import { folderRenameNotice, ManuscriptReconnectionOrchestrator } from "./ManuscriptReconnectionOrchestrator";
import type { ManuscriptReassociationService, ReassociationPreview } from "../services/ManuscriptReassociationService";

function makeHost(followed = true) {
	const associations = {
		busy: false,
		folders: vi.fn(() => [{ path: "Book", name: "Book", missing: false }]),
		preview: vi.fn(async () => ({}) as ReassociationPreview),
		apply: vi.fn(async () => {}),
		followRename: vi.fn(async () => followed),
	};
	const host = {
		associations: associations as unknown as ManuscriptReassociationService,
		moveReviews: vi.fn(async () => {}),
		clearReviewState: vi.fn(),
		syncOperationalMetadata: vi.fn(async () => {}),
		resyncSessionForActiveNote: vi.fn(),
		refreshReviewPanel: vi.fn(),
		refreshEditorialismPanel: vi.fn(),
		refreshPlanViews: vi.fn(async () => {}),
	};
	return { host, associations };
}

describe("reconnecting a manuscript", () => {
	afterEach(() => { vi.restoreAllMocks(); });

	it("clears the old session and refreshes review, editorialism and planning views", async () => {
		const { host } = makeHost();
		await new ManuscriptReconnectionOrchestrator(host).refreshViews();
		expect(host.clearReviewState).toHaveBeenCalledOnce();
		expect(host.syncOperationalMetadata).toHaveBeenCalledOnce();
		expect(host.resyncSessionForActiveNote).toHaveBeenCalledOnce();
		expect(host.refreshReviewPanel).toHaveBeenCalledOnce();
		expect(host.refreshEditorialismPanel).toHaveBeenCalledOnce();
		expect(host.refreshPlanViews).toHaveBeenCalledOnce();
		expect(host.clearReviewState.mock.invocationCallOrder[0]).toBeLessThan(host.syncOperationalMetadata.mock.invocationCallOrder[0]!);
	});

	it("applies a reviewed reconnect, then refreshes the views", async () => {
		const { host, associations } = makeHost();
		const preview = { change: { oldFolder: "Old", newFolder: "New", oldName: "Book", newName: "Book" } } as ReassociationPreview;
		await new ManuscriptReconnectionOrchestrator(host).apply(preview);
		expect(associations.apply).toHaveBeenCalledWith(preview);
		expect(host.moveReviews).toHaveBeenCalledWith("Old", "New");
		expect(associations.apply.mock.invocationCallOrder[0]).toBeLessThan(host.clearReviewState.mock.invocationCallOrder[0]!);
		expect(host.refreshPlanViews).toHaveBeenCalledOnce();
	});

	it("refreshes after a renamed folder only when saved work followed it", async () => {
		const followed = makeHost(true);
		await new ManuscriptReconnectionOrchestrator(followed.host).followFolderRename("Old", "New");
		expect(followed.host.moveReviews).toHaveBeenCalledWith("Old", "New");
		expect(followed.host.moveReviews.mock.invocationCallOrder[0]).toBeLessThan(followed.associations.followRename.mock.invocationCallOrder[0]!);
		expect(followed.associations.followRename).toHaveBeenCalledWith("Old", "New");
		expect(followed.host.clearReviewState).toHaveBeenCalledOnce();

		const unrelated = makeHost(false);
		await new ManuscriptReconnectionOrchestrator(unrelated.host).followFolderRename("Photos", "Pictures");
		expect(unrelated.host.clearReviewState).not.toHaveBeenCalled();
	});

	it("still moves saved work and refreshes the book before reporting a conflicted pass", async () => {
		const { host, associations } = makeHost(true);
		vi.spyOn(console, "error").mockImplementation(() => {});
		host.moveReviews.mockRejectedValueOnce(new Error("Conflicting review copies"));
		const failed = await new ManuscriptReconnectionOrchestrator(host).followFolderRename("Old", "New").catch((error: unknown) => error);
		// Saved work already moved, so there is nothing to reconnect.
		expect(folderRenameNotice(failed)).toBe("Some review files could not follow. Check sync and the Reviews folder.");
		expect(associations.followRename).toHaveBeenCalledWith("Old", "New");
		expect(host.refreshPlanViews).toHaveBeenCalledOnce();
	});

	it.each([false, true])("asks to reconnect when saved work could not move (review files failed too: %s)", async (both) => {
		const { host, associations } = makeHost();
		vi.spyOn(console, "error").mockImplementation(() => {});
		associations.followRename.mockRejectedValueOnce(new Error("The data could not be saved."));
		if (both) host.moveReviews.mockRejectedValueOnce(new Error("Conflicting review copies"));
		const failed = await new ManuscriptReconnectionOrchestrator(host).followFolderRename("Old", "New").catch((error: unknown) => error);
		expect(folderRenameNotice(failed)).toBe("Manuscript folder moved. The data could not be saved. Open the manuscript target and choose Reconnect.");
	});

	it("answers folders and busy from the saved associations", () => {
		const { host, associations } = makeHost();
		const reconnection = new ManuscriptReconnectionOrchestrator(host);
		expect(reconnection.folders()).toEqual([{ path: "Book", name: "Book", missing: false }]);
		expect(reconnection.busy).toBe(false);
		associations.busy = true;
		expect(reconnection.busy).toBe(true);
	});
});
