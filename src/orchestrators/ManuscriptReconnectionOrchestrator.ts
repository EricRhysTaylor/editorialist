import { Notice } from "obsidian";
import type { ManuscriptReassociation } from "../core/ManuscriptReassociation";
import type { ManuscriptReassociationService, ReassociationPreview } from "../services/ManuscriptReassociationService";

export interface ManuscriptReconnectionHost {
	associations: ManuscriptReassociationService;
	moveReviews?(from: string, to: string): Promise<void>;
	/** Drops the open session, the applied review, guided and completed sweeps, and the highlights. */
	clearReviewState(): void;
	syncOperationalMetadata(): Promise<void>;
	resyncSessionForActiveNote(): void;
	refreshReviewPanel(): void;
	refreshEditorialismPanel(): void;
	refreshPlanViews(): Promise<void>;
}

/**
 * Moving saved work to the folder a manuscript lives in now: the author's
 * reconnect (preview, then apply), a manuscript folder renamed in the vault,
 * and the refresh every open view needs once saved data changed underneath
 * it. A restored backup uses the same refresh.
 */
export class ManuscriptReconnectionOrchestrator {
	constructor(private readonly host: ManuscriptReconnectionHost) {}

	/** The manuscript folders saved work knows, with their names and whether each still exists. */
	folders(): { path: string; name: string; missing: boolean }[] {
		return this.host.associations.folders();
	}

	/** True while a reconnect is writing; the inventory rescan waits for it. */
	get busy(): boolean {
		return this.host.associations.busy;
	}

	preview(change: ManuscriptReassociation): Promise<ReassociationPreview> {
		return this.host.associations.preview(change);
	}

	async apply(preview: ReassociationPreview): Promise<void> {
		await this.host.associations.apply(preview);
		const { oldFolder, newFolder } = preview.change;
		if (oldFolder && newFolder && oldFolder !== newFolder && this.host.moveReviews) {
			try {
				await this.host.moveReviews(oldFolder, newFolder);
			} catch {
				await this.refreshViews();
				throw new Error("The book reconnected, but some review files could not follow. Check sync and the Reviews folder.");
			}
		}
		await this.refreshViews();
		new Notice("Manuscript reconnected. Saved work now follows its folder.");
	}

	/** A folder renamed in the vault: saved work follows it when it was a manuscript's. */
	async followFolderRename(oldPath: string, newPath: string): Promise<void> {
		try {
			await this.host.moveReviews?.(oldPath, newPath);
		} finally {
			// The vault already moved the folder. Follow it even if one pass
			// needs conflict resolution, then let the caller report the error.
			if (await this.host.associations.followRename(oldPath, newPath)) await this.refreshViews();
		}
	}

	/** Rebuilds what the open views show after saved data changed underneath them. */
	async refreshViews(): Promise<void> {
		this.host.clearReviewState();
		await this.host.syncOperationalMetadata();
		this.host.resyncSessionForActiveNote();
		this.host.refreshReviewPanel();
		this.host.refreshEditorialismPanel();
		await this.host.refreshPlanViews();
	}
}
