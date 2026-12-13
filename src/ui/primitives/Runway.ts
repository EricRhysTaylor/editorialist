import { planDayLabel } from "../../core/planning/WorkPresentation";
import { setHoverLabel } from "./AccessibleLabel";

/** One stretch of a lane, coloured by what it is and filled as far as it has come. */
export interface RunwaySegment { from: string; to: string; tone: "goal" | "preparation" | "editing" | "questions"; fill: number }
export interface RunwayLane { title: string; detail: string; segments: RunwaySegment[]; ticks: string[]; late?: boolean }

const time = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const dayOf = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
// Month labels a side panel's axis has room for.
const MAX_MONTH_LABELS = 6;

/**
 * The last day the runway draws: `to` at least, and further when a lane runs
 * past it, so every deadline ahead is in view. The calendar's squares stop at
 * a few weeks; the runway does not stop with them.
 */
export function runwayEnd(lanes: readonly RunwayLane[], to: string): string {
	return lanes.flatMap((lane) => [...lane.segments.map((segment) => segment.to), ...lane.ticks]).reduce((end, day) => day > end ? day : end, to);
}

/**
 * What lies ahead, one lane per commitment on a shared run of dates: each
 * goal from its start to its deadline, filled as far as its words have come,
 * and each engagement's stages. A dashed line marks today. The run reaches at
 * least `to` and on to the last thing due (see runwayEnd); returns its end.
 */
export function renderRunway(parent: HTMLElement, lanes: readonly RunwayLane[], from: string, floor: string, today: string): string {
	const to = runwayEnd(lanes, floor);
	if (!lanes.length) return to;
	const span = Math.max(1, time(to) - time(from));
	const at = (day: string): number => Math.min(100, Math.max(0, ((time(day) - time(from)) / span) * 100));
	const place = (el: HTMLElement, left: number, width?: number): void => {
		el.style.setProperty("--editorialist-runway-left", `${left}%`);
		if (width !== undefined) el.style.setProperty("--editorialist-runway-width", `${width}%`);
	};
	const runway = parent.createDiv({ cls: "editorialist-runway" });
	const axis = runway.createDiv({ cls: "editorialist-runway__axis", attr: { "aria-hidden": "true" } });
	// A label for the first of each month in range, so the run of dates reads at a glance.
	const months: Date[] = [];
	for (let month = new Date(`${from}T12:00:00`); ; ) {
		month = new Date(month.getFullYear(), month.getMonth() + 1, 1, 12);
		if (dayOf(month) > to) break;
		months.push(month);
	}
	// A run of many months labels every second or third one, so the labels never touch.
	const step = Math.ceil(months.length / MAX_MONTH_LABELS);
	months.forEach((month, index) => {
		const day = dayOf(month);
		// Today's own label sits on this row; a month next to it would run into it.
		if (index % step || Math.abs(at(day) - at(today)) < 30) return;
		const year = month.getMonth() === 0 && months.length > 12 ? "numeric" : undefined;
		place(axis.createSpan({ cls: "editorialist-runway__month", text: month.toLocaleDateString(undefined, { month: "short", year }) }), at(day));
	});
	for (const lane of lanes) {
		const row = runway.createDiv({ cls: `editorialist-runway__lane${lane.late ? " is-late" : ""}` });
		const head = row.createDiv({ cls: "editorialist-runway__head" });
		head.createSpan({ cls: "editorialist-runway__title", text: lane.title });
		head.createSpan({ cls: "editorialist-runway__detail", text: lane.detail });
		const track = row.createDiv({ cls: "editorialist-runway__track", attr: { role: "img" } });
		setHoverLabel(track, `${lane.title}: ${lane.detail}`);
		for (const segment of lane.segments) {
			if (segment.to < from || segment.from > to) continue;
			const left = at(segment.from);
			const bar = track.createDiv({ cls: `editorialist-runway__segment is-${segment.tone}` });
			place(bar, left, Math.max(1, at(segment.to) - left));
			bar.style.setProperty("--editorialist-runway-fill", `${Math.round(Math.min(1, Math.max(0, segment.fill)) * 100)}%`);
			bar.createDiv({ cls: "editorialist-runway__fill" });
		}
		for (const tick of lane.ticks) if (tick >= from && tick <= to) place(track.createDiv({ cls: "editorialist-runway__tick" }), at(tick));
	}
	if (today >= from && today <= to) {
		const now = runway.createDiv({ cls: "editorialist-runway__today", attr: { "aria-hidden": "true" } });
		place(now, at(today));
		now.createSpan({ text: `Today · ${planDayLabel(today)}` });
	}
	return to;
}
