// Persisted review-decision keying / lookup / application, extracted
// verbatim from ReviewRegistryService. Stateless: the service still OWNS
// the `reviewDecisionIndex` map and all persistence decisions — it passes
// the live index into each method and persists when the method reports a
// mutation. Note-identity resolution (vault/workspace coupled) is injected
// so this module stays free of Obsidian. Behavior — including the legacy
// fallback key, the in-place key migration when only the key shape changed,
// and the dedupe of identical key shapes — is byte-identical, with one
// deliberate later change: a record's `sessionId` is now the batch of the
// suggestion's OWN review block (see resolveSuggestionBatchId) rather than the note-level
// batch, because resetBatchHistory deletes by that field.
//
// The protecting tests are the Pass-2 service invariants
// (ReviewRegistryService.invariants.test.ts: every decision key resolves
// to a session suggestion; re-persisting same status is idempotent;
// load->build->load round-trip), the state-machine golden traces, plus
// direct unit tests in ReviewDecisionIndex.test.ts.

import type { AppliedChange } from "../../core/AppliedChange";
import { getLegacyContributorSignatureKind } from "../../core/ContributorIdentity";
import { getSuggestionSignatureParts } from "../../core/OperationSupport";
import { resolveSuggestionBatchId } from "../../core/review/BatchAttribution";
import type { PersistedReviewDecisionRecord } from "../../models/ContributorProfile";
import type { ReviewSession, ReviewSuggestion } from "../../models/ReviewSuggestion";

export interface ReviewDecisionIndexDeps {
	// Note-identity is vault-coupled (the service may add a `scene:<id>` head
	// when a scene id resolves). Injected so this module owns no vault access.
	noteIdentitiesOf(notePath: string): string[];
	now?: () => number;
}

type Index = Record<string, PersistedReviewDecisionRecord>;

export class ReviewDecisionIndex {
	private readonly now: () => number;

	constructor(private readonly deps: ReviewDecisionIndexDeps) {
		this.now = deps.now ?? (() => Date.now());
	}

	// Pure key derivation. Two key shapes per note identity:
	//   1. Canonical: raw contributor fields (rawName / rawType / rawProvider / rawModel)
	//   2. Legacy fallback: displayName + legacy contributor-kind signature
	// Duplicate shapes are collapsed (some suggestions produce identical
	// canonical+legacy strings); preserves the original `filter(indexOf)` dedupe.
	// (was ReviewRegistryService.createPersistedReviewDecisionKeys)
	// A suggestion whose payload matching replaced also has the keys of its own
	// words (`parsedParts`).
	keysFor(notePath: string, suggestion: ReviewSuggestion): string[] {
		const { studioId, batchId } = suggestion.source;
		if (studioId && batchId) return this.studioKeys(notePath, batchId, studioId);
		const keys = this.keysForParts(notePath, suggestion, getSuggestionSignatureParts(suggestion));
		return suggestion.parsedParts ? [...new Set([...keys, ...this.keysForParts(notePath, suggestion, suggestion.parsedParts)])] : keys;
	}

	private keysForParts(notePath: string, suggestion: ReviewSuggestion, parts: string[]): string[] {
		const keys: string[] = [];
		for (const noteIdentity of this.deps.noteIdentitiesOf(notePath)) {
			keys.push(
				[
					noteIdentity,
					suggestion.operation,
					suggestion.executionMode,
					suggestion.contributor.raw.rawName ?? "",
					suggestion.contributor.raw.rawType ?? "",
					suggestion.contributor.raw.rawProvider ?? "",
					suggestion.contributor.raw.rawModel ?? "",
					...parts,
					suggestion.why ?? "",
				].join("::"),
			);
			keys.push(
				[
					noteIdentity,
					suggestion.operation,
					suggestion.executionMode,
					suggestion.contributor.displayName,
					getLegacyContributorSignatureKind(suggestion.contributor),
					...parts,
					suggestion.why ?? "",
				].join("::"),
			);
		}

		return keys.filter((key, index) => keys.indexOf(key) === index);
	}

	// A Studio mark has a stable identity even after its review block is cleaned.
	studioKeys(notePath: string, batchId: string, studioId: string): string[] {
		return this.deps.noteIdentitiesOf(notePath).map(note => [note, "studio", batchId, studioId].join("::"));
	}

	// An acceptance belongs to one entry of one review pass, so its key adds both
	// to the entry's own words: another pass, or a second entry with the same
	// words, has its own. A Studio mark's key already names one entry. A raw
	// block belongs to no pass, so nothing says later whose acceptance it was:
	// it has no key.
	private acceptanceKeys(notePath: string, suggestion: ReviewSuggestion): string[] {
		const { studioId, batchId, twin } = suggestion.source;
		if (!batchId) return [];
		if (studioId) return this.studioKeys(notePath, batchId, studioId);
		return this.keysForParts(notePath, suggestion, suggestion.parsedParts ?? getSuggestionSignatureParts(suggestion))
			.map((key) => this.acceptanceKey(key, batchId, twin));
	}

	private acceptanceKey(key: string, batchId: string | undefined, twin = 0): string {
		return [key, "accepted", batchId, twin].join("::");
	}

	// An acceptance saved without its pass and entry in the key still says its
	// pass when it has a sessionId. One without is taken as it always was.
	private isOwn(record: PersistedReviewDecisionRecord, { studioId, batchId, twin }: ReviewSuggestion["source"]): boolean {
		return record.status !== "accepted" || Boolean(studioId) || !record.sessionId || !batchId || (record.sessionId === batchId && !twin);
	}

	private ownKeys(index: Index, notePath: string, suggestion: ReviewSuggestion): string[] {
		const shared = this.keysFor(notePath, suggestion).filter((key) => {
			const record = index[key];
			return !record || this.isOwn(record, suggestion.source);
		});
		return [...new Set([...this.acceptanceKeys(notePath, suggestion), ...shared])];
	}

	// (was ReviewRegistryService.getPersistedReviewDecisionRecord)
	getRecord(
		index: Index,
		notePath: string,
		suggestion: ReviewSuggestion,
	): PersistedReviewDecisionRecord | undefined {
		for (const key of this.ownKeys(index, notePath, suggestion)) {
			const record = index[key];
			if (record) {
				return record;
			}
		}

		return undefined;
	}

	// (was ReviewRegistryService.applyPersistedReviewState)
	applyTo(index: Index, session: ReviewSession): ReviewSession {
		return {
			...session,
			suggestions: session.suggestions.map((suggestion) => {
				const record = this.getRecord(index, session.notePath, suggestion);
				// The engine has already weighed an acceptance against the note's text.
				// One made in a raw block has no record, but it names its change.
				const isRawAccepted = !suggestion.source.batchId && suggestion.status === "accepted" && suggestion.acceptedChange;
				if (!record || record.status === "accepted" || isRawAccepted) {
					return suggestion;
				}

				return {
					...suggestion,
					status: record.status,
				};
			}),
		};
	}

	// One-time repair of batch attribution for the decisions of a single note,
	// run against a session parsed from the note as it stands now (so every
	// suggestion carries the batch of the block it actually came from).
	// Mutates `index` in place; returns how many records were re-stamped.
	//
	// The key is deliberately untouched: unlike the reviewer-signal key, the
	// decision key carries no batch segment and needs none — nothing rewrites a
	// record's sessionId on re-sync (persist only writes a fresh stamp when the
	// author's decision actually CHANGES, and hydration is read-only), so a
	// correctly stamped record cannot drift onto another batch.
	//
	// Three refusals, all in service of never losing an authored decision:
	//   - it never creates a record. Only records that already exist are moved.
	//   - it never changes a status, an updatedAt or a key.
	//   - it never stamps a record that carried NO batch id. Such a record is
	//     immune to every batch erase today; giving it a batch would make it
	//     deletable, which is precisely the data loss this fix exists to stop.
	//     Same reason a suggestion with no batch stamp of its own is skipped
	//     rather than filled in from the note-level fallback — that would be a
	//     guess, and a guess here deletes an author's work.
	//
	// Records whose blocks have been cleaned out of the note are never visited
	// (no session suggestion resolves to them), so they keep their old stamp.
	//
	// Idempotent: after the first pass every visited record already carries its
	// own batch, so a second pass re-stamps nothing.
	restampSessionBatchAttribution(index: Index, session: ReviewSession): number {
		let restamped = 0;
		for (const suggestion of session.suggestions) {
			const batchId = suggestion.source.batchId;
			if (!batchId) {
				continue;
			}

			const record = this.getRecord(index, session.notePath, suggestion);
			if (!record || !record.sessionId || record.sessionId === batchId) {
				continue;
			}

			index[record.key] = {
				...record,
				sessionId: batchId,
			};
			restamped += 1;
		}

		return restamped;
	}

	// Mutates `index` in place; returns whether the caller should persist.
	// Three branches preserved exactly:
	//   - no key derivable -> no-op (false)
	//   - an entry of a raw block accepted -> only its earlier decision goes
	//   - same status already at the canonical key -> no-op (false)
	//   - same status at a stale (legacy) key -> migrate to canonical (true)
	//   - real change -> drop legacy variants, write canonical record (true)
	// (was ReviewRegistryService.persistReviewDecision body)
	persist(
		index: Index,
		notePath: string,
		suggestion: ReviewSuggestion,
		status: PersistedReviewDecisionRecord["status"],
		options?: { sessionId?: string; sessionStartedAt?: number; applied?: AppliedChange },
	): boolean {
		const changed = this.persistFirst(index, notePath, suggestion, status, options);
		// A note filed under its path first has another id beside an empty one: save it there too.
		const [first, second] = this.deps.noteIdentitiesOf(notePath);
		const key = (status === "accepted" ? this.acceptanceKeys(notePath, suggestion) : this.keysFor(notePath, suggestion))[0];
		const record = key ? index[key] : undefined;
		if (!key || !record || first !== notePath || !second) return changed;
		const copyKey = second + key.slice(first.length), copy = index[copyKey];
		if (copy && (!this.isOwn(copy, suggestion.source) || (!changed && copy.isCopy))) return changed;
		index[copyKey] = { ...record, key: copyKey, isCopy: true };
		return true;
	}

	private persistFirst(
		index: Index,
		notePath: string,
		suggestion: ReviewSuggestion,
		status: PersistedReviewDecisionRecord["status"],
		options?: { sessionId?: string; sessionStartedAt?: number; applied?: AppliedChange },
	): boolean {
		if (status === "accepted" && !suggestion.source.batchId) {
			const earlier = this.keysFor(notePath, suggestion).filter((each) => index[each]);
			for (const each of earlier) delete index[each];
			return earlier.length > 0;
		}
		const key = (status === "accepted" ? this.acceptanceKeys(notePath, suggestion) : this.keysFor(notePath, suggestion))[0];
		if (!key) {
			return false;
		}
		// Another pass's acceptance may hold this key. It moves to its own.
		const held = index[key];
		if (held && !this.isOwn(held, suggestion.source)) {
			const own = this.acceptanceKey(key, held.sessionId);
			index[own] ??= { ...held, key: own };
			delete index[key];
		}
		const keys = this.ownKeys(index, notePath, suggestion);
		const existing = keys
			.map((candidate) => index[candidate])
			.find((record): record is PersistedReviewDecisionRecord => Boolean(record));
		if (existing?.status === status) {
			if (existing.key !== key) {
				delete index[existing.key];
				index[key] = {
					...existing,
					key,
					isCopy: undefined,
					applied: options?.applied,
				};
				return true;
			}
			// Accepted again after an undo: only the latest change can be undone.
			if (JSON.stringify(existing.applied) === JSON.stringify(options?.applied)) return false;
			index[key] = { ...existing, applied: options?.applied };
			return true;
		}

		for (const candidate of keys) {
			const record = index[candidate];
			// Accepting here does not end another pass's decision on the same words.
			const isOthers = status === "accepted" && record?.status !== "accepted" && record?.sessionId && record.sessionId !== suggestion.source.batchId;
			if (candidate !== key && !isOthers) {
				delete index[candidate];
			}
		}

		index[key] = {
			key,
			status,
			updatedAt: this.now(),
			sessionId: resolveSuggestionBatchId(suggestion, options?.sessionId),
			sessionStartedAt: options?.sessionStartedAt,
			...(options?.applied ? { applied: options.applied } : {}),
		};
		return true;
	}

	// Ends an acceptance whose change was undone, an older one filed under the
	// entry's words alone included. Any other decision there stays: it may be
	// another pass's. What was accepted in a raw block has no record to end.
	// Mutates `index` in place; returns whether anything was removed (so the
	// caller knows to persist).
	clearAcceptance(index: Index, notePath: string, suggestion: ReviewSuggestion): boolean {
		if (!suggestion.source.batchId) return false;
		const accepted = this.ownKeys(index, notePath, suggestion).filter((key) => index[key]?.status === "accepted");
		for (const key of accepted) delete index[key];
		return accepted.length > 0;
	}

	/** Capture only this suggestion's records so a failed decision restores its exact prior state. */
	captureRollback(index: Index, notePath: string, suggestion: ReviewSuggestion): () => void {
		const keys = [...new Set([...this.acceptanceKeys(notePath, suggestion), ...this.keysFor(notePath, suggestion)])];
		const before = keys.map((key) => ({ key, record: index[key] ? { ...index[key] } : undefined }));
		return () => {
			for (const { key, record } of before) {
				if (record) index[key] = { ...record };
				else delete index[key];
			}
		};
	}
}
