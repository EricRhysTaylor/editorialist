import { normalizePath, Notice, TFile, TFolder, type App } from "obsidian";
import { localDate } from "../core/planning/RevisionPlan";
import type { EditorialistPluginData } from "../models/ContributorProfile";
import { parseBackup, serializeBackup } from "../services/EditorialistBackup";
import { BACKUPS_FOLDER } from "../services/EditorialismService";
import { BackupRestoreSaveError, restoreBackupData } from "../services/RestoreEditorialistBackup";
import type { ReviewRegistryService } from "../services/ReviewRegistryService";
import type { ContributorDirectory } from "../state/ContributorDirectory";

export interface BackupHost {
	app: App;
	registry: Pick<ReviewRegistryService, "buildPluginData" | "load" | "getPassAssignments" | "rebuildReviewerStatsFromSignals">;
	reviewerDirectory: Pick<ContributorDirectory, "getProfiles" | "setProfiles" | "setPassAssignments">;
	syncOperationalMetadata(): Promise<void>;
	/** Creates the folder when it is missing; false when a file is in its way. */
	ensureVaultFolder(folder: string): Promise<boolean>;
	flush(): Promise<void>;
	save(): Promise<void>;
	/** Forgets review history that pointed at the data being replaced. */
	resetAfterDataRestore(): void;
	/** Drops the open session, the applied review, guided and completed sweeps, and the highlights. */
	clearReviewState(): void;
	/** Rebuilds what the open views show after saved data changed. */
	refreshViews(): Promise<void>;
}

/**
 * Backups of Editorialist's saved data, kept as files in Editorialist/Backups:
 * save one, list them, and restore one over the current data. Notes are never
 * in a backup; they are in the vault.
 */
export class BackupOrchestrator {
	constructor(private readonly host: BackupHost) {}

	// Everything Editorialist keeps in data.json, as it stands now.
	private snapshot(): EditorialistPluginData {
		return this.host.registry.buildPluginData(this.host.reviewerDirectory.getProfiles());
	}

	// Replaces the in-memory data, the contributors and their stats with `data`.
	private load(data: EditorialistPluginData): void {
		this.host.registry.load(data);
		this.host.reviewerDirectory.setProfiles(data.reviewerProfiles);
		this.host.reviewerDirectory.setPassAssignments(this.host.registry.getPassAssignments());
		this.host.registry.rebuildReviewerStatsFromSignals();
	}

	// Saves everything in data.json as a backup file in Editorialist/Backups
	// and returns its path. Notes are not in it; they are in the vault.
	async save(): Promise<string | null> {
		await this.host.syncOperationalMetadata();
		if (!(await this.host.ensureVaultFolder(BACKUPS_FOLDER))) return null;
		const vault = this.host.app.vault;
		const now = new Date();
		const stem = `Editorialist backup ${localDate(now)}`;
		let path = normalizePath(`${BACKUPS_FOLDER}/${stem}.json`);
		for (let copy = 2; vault.getAbstractFileByPath(path); copy++) path = normalizePath(`${BACKUPS_FOLDER}/${stem} ${copy}.json`);
		await vault.create(path, serializeBackup(this.snapshot(), now));
		return path;
	}

	// The backups in Editorialist/Backups, newest first.
	list(): TFile[] {
		const folder = this.host.app.vault.getAbstractFileByPath(BACKUPS_FOLDER);
		if (!(folder instanceof TFolder)) return [];
		return folder.children
			.filter((child): child is TFile => child instanceof TFile && child.extension === "json")
			.sort((a, b) => b.stat.mtime - a.stat.mtime);
	}

	// Replaces Editorialist's saved data with a backup's. Notes are untouched;
	// the scene inventory is then rebuilt from them, as on startup.
	async restore(file: TFile): Promise<boolean> {
		let data: EditorialistPluginData;
		try {
			data = parseBackup(await this.host.app.vault.read(file));
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "That backup could not be read.");
			return false;
		}
		try {
			await restoreBackupData({
				flush: () => this.host.flush(),
				snapshot: () => this.snapshot(),
				load: (next) => this.load(next),
				save: () => this.host.save(),
			}, data);
		} catch (error) {
			if (error instanceof BackupRestoreSaveError) {
				this.host.resetAfterDataRestore();
				this.host.clearReviewState();
			}
			new Notice(error instanceof Error ? error.message : "The backup could not be restored.", 10000);
			return false;
		}
		this.host.resetAfterDataRestore();
		try {
			await this.host.refreshViews();
		} catch (error) {
			console.error("Editorialist: backup restored but views could not refresh", error);
			new Notice("The backup was saved, but the open views could not refresh. Restart Editorialist to check them.", 10000);
			return true;
		}
		new Notice(`Restored Editorialist from ${file.name}.`);
		return true;
	}
}
