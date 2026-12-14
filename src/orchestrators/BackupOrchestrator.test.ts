import { describe, expect, it, vi } from "vitest";
import { TFile, TFolder, type App } from "obsidian";
import { BackupOrchestrator, type BackupHost } from "./BackupOrchestrator";
import { parseBackup, serializeBackup } from "../services/EditorialistBackup";
import { BACKUPS_FOLDER } from "../services/EditorialismService";
import { emptyPluginData } from "../services/PluginDataMigration";
import type { EditorialistPluginData } from "../models/ContributorProfile";

function file(path: string, mtime: number, extension = "json"): TFile {
	const item = new TFile();
	item.path = path;
	item.basename = path.split("/").pop()!.replace(/\.[^.]+$/, "");
	item.extension = extension;
	item.stat = { ctime: 0, mtime, size: 0 };
	return item;
}

interface HostOptions {
	files?: Record<string, unknown>;
	read?: () => Promise<string>;
	folderFree?: boolean;
	save?: () => Promise<void>;
	refreshViews?: () => Promise<void>;
}

function makeHost(options: HostOptions = {}) {
	let current: EditorialistPluginData = emptyPluginData();
	current.settings.authorName = "Before";
	const files = options.files ?? {};
	const created: Array<{ path: string; text: string }> = [];
	const vault = {
		getAbstractFileByPath: (path: string) => files[path] ?? null,
		create: vi.fn(async (path: string, text: string) => { created.push({ path, text }); files[path] = file(path, 0); }),
		read: vi.fn(options.read ?? (async () => "")),
	};
	const host = {
		app: { vault } as unknown as App,
		registry: {
			buildPluginData: () => current,
			load: vi.fn((data: EditorialistPluginData) => { current = data; }),
			getPassAssignments: () => ({ pass: "reviewer" }),
			rebuildReviewerStatsFromSignals: vi.fn(),
		},
		reviewerDirectory: { getProfiles: () => [], setProfiles: vi.fn(), setPassAssignments: vi.fn() },
		syncOperationalMetadata: vi.fn(async () => {}),
		ensureVaultFolder: vi.fn(async () => options.folderFree ?? true),
		flush: vi.fn(async () => {}),
		save: vi.fn(options.save ?? (async () => {})),
		resetAfterDataRestore: vi.fn(),
		clearReviewState: vi.fn(),
		refreshViews: vi.fn(options.refreshViews ?? (async () => {})),
	} satisfies BackupHost;
	return { host, created, current: () => current };
}

describe("saving a backup", () => {
	it("writes the saved data to Editorialist/Backups under today's date, after syncing it", async () => {
		const { host, created } = makeHost();
		const path = await new BackupOrchestrator(host).save();
		expect(host.syncOperationalMetadata).toHaveBeenCalledOnce();
		expect(host.ensureVaultFolder).toHaveBeenCalledWith(BACKUPS_FOLDER);
		expect(path).toMatch(new RegExp(`^${BACKUPS_FOLDER}/Editorialist backup \\d{4}-\\d{2}-\\d{2}\\.json$`));
		expect(created).toHaveLength(1);
		expect(parseBackup(created[0]!.text).settings.authorName).toBe("Before");
	});

	it("numbers a second backup on the same day instead of overwriting the first", async () => {
		const { host, created } = makeHost();
		const backups = new BackupOrchestrator(host);
		const first = await backups.save();
		const second = await backups.save();
		expect(second).toBe(first!.replace(/\.json$/, " 2.json"));
		expect(created.map((item) => item.path)).toEqual([first, second]);
	});

	it("saves nothing when a file is in the way of the backups folder", async () => {
		const { host, created } = makeHost({ folderFree: false });
		expect(await new BackupOrchestrator(host).save()).toBeNull();
		expect(created).toHaveLength(0);
	});
});

describe("listing backups", () => {
	it("lists the JSON files in the backups folder, newest first", () => {
		const folder = new TFolder();
		folder.children = [file(`${BACKUPS_FOLDER}/old.json`, 1), file(`${BACKUPS_FOLDER}/notes.md`, 9, "md"), file(`${BACKUPS_FOLDER}/new.json`, 5)];
		const { host } = makeHost({ files: { [BACKUPS_FOLDER]: folder } });
		expect(new BackupOrchestrator(host).list().map((item) => item.basename)).toEqual(["new", "old"]);
	});

	it("lists nothing when the folder does not exist yet", () => {
		const { host } = makeHost();
		expect(new BackupOrchestrator(host).list()).toEqual([]);
	});
});

describe("restoring a backup", () => {
	const backup = (): EditorialistPluginData => { const data = emptyPluginData(); data.settings.authorName = "Restored"; return data; };

	it("saves the restored data, invalidates review history, and refreshes open views", async () => {
		const { host, current } = makeHost({ read: async () => serializeBackup(backup(), new Date("2026-11-11")) });
		expect(await new BackupOrchestrator(host).restore(file("backup.json", 0))).toBe(true);
		expect(current().settings.authorName).toBe("Restored");
		// The contributors, their pass credits and their stats come from the backup too.
		expect(host.reviewerDirectory.setProfiles).toHaveBeenCalledWith(current().reviewerProfiles);
		expect(host.reviewerDirectory.setPassAssignments).toHaveBeenCalledWith({ pass: "reviewer" });
		expect(host.registry.rebuildReviewerStatsFromSignals).toHaveBeenCalled();
		expect(host.resetAfterDataRestore).toHaveBeenCalledOnce();
		expect(host.refreshViews).toHaveBeenCalledOnce();
		expect(host.clearReviewState).not.toHaveBeenCalled();
		expect(host.save.mock.invocationCallOrder[0]).toBeLessThan(host.refreshViews.mock.invocationCallOrder[0]!);
	});

	it("drops stale review state after a failed save and restores the previous data", async () => {
		const { host, current } = makeHost({
			read: async () => serializeBackup(backup(), new Date("2026-11-11")),
			save: async () => { throw new Error("disk full"); },
		});
		expect(await new BackupOrchestrator(host).restore(file("backup.json", 0))).toBe(false);
		expect(current().settings.authorName).toBe("Before");
		expect(host.resetAfterDataRestore).toHaveBeenCalledOnce();
		expect(host.clearReviewState).toHaveBeenCalledOnce();
		expect(host.refreshViews).not.toHaveBeenCalled();
	});

	it("changes nothing when the backup cannot be read", async () => {
		const { host, current } = makeHost({ read: async () => "not a backup" });
		expect(await new BackupOrchestrator(host).restore(file("backup.json", 0))).toBe(false);
		expect(current().settings.authorName).toBe("Before");
		expect(host.registry.load).not.toHaveBeenCalled();
		expect(host.resetAfterDataRestore).not.toHaveBeenCalled();
	});

	it("still reports the restore as done when only the refresh fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const { host, current } = makeHost({
			read: async () => serializeBackup(backup(), new Date("2026-11-11")),
			refreshViews: async () => { throw new Error("view gone"); },
		});
		expect(await new BackupOrchestrator(host).restore(file("backup.json", 0))).toBe(true);
		expect(current().settings.authorName).toBe("Restored");
		expect(error).toHaveBeenCalledOnce();
		error.mockRestore();
	});
});
