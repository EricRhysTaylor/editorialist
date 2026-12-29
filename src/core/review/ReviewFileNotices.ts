/** What the vault's review files need the author to look at. */
export interface ReviewFileState {
	/** At least one scene's place is disputed between devices. */
	isDisputed: boolean;
	/** For each disputed scene that has several notes: their paths. */
	clashingNotes: readonly (readonly string[])[];
	extraFiles: readonly string[];
	hasUnreadableFiles: boolean;
}

const quoted = (paths: readonly string[]): string => paths.map((path) => `“${path}”`).join(paths.length === 2 ? " and " : ", ");

/** The notices to show after the review files were read, most urgent first. */
export function reviewFileNotices({ isDisputed, clashingNotes, extraFiles, hasUnreadableFiles }: ReviewFileState): string[] {
	const notices = clashingNotes.map((notes) => `These notes have the same scene ID: ${quoted(notes)}. Their review opens again once only one of them has it.`);
	if (isDisputed && notices.length === 0) notices.push("Conflicting scene moves. Check the Reviews folder and sync before continuing.");
	if (hasUnreadableFiles) notices.push("Some review files could not be opened. Check the Reviews folder and sync.");
	if (extraFiles.length > 0) notices.push(extraFiles.length === 1 ? `Extra file in a review’s folder: ${quoted(extraFiles)}. Editorialist does not use it.` : `Extra files in the Reviews folder: ${quoted(extraFiles)}. Editorialist does not use them.`);
	return notices;
}
