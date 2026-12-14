// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { type Arrival, type NetEqRun, type Piece, received, TICK_MS } from "./sim.ts";
import { arrow, type CanvasFrame, cross, h, halo, ms, opColor, packetBox, timeAxis, tipLine, token } from "./ui.ts";

export interface TapeView {
	run: NetEqRun;
	pieces: Piece[];
	arrivals: Arrival[];
	from: number;
	to: number;
	label: (seq: number) => number;
	focus?: number[];
	copies?: number;
	playhead?: number;
	playedOnly?: boolean;
	plain?: boolean;
	rows?: number;
}

const BOX = 20;
const TAB = 13;
const CELL = 30;
const TOP = 18;
const UNDER = 8;

function layout(view: TapeView, w: number) {
	const x = (t: number) => ((t - view.from) / (view.to - view.from)) * w;
	const width = Math.max(14, Math.min(26, Math.floor(x(view.from + 20) * 0.66)));
	const levels: number[][] = [];
	const placed = new Map<number, number>();
	const there = view.arrivals
		.filter(received)
		.filter((a) => a.arrival >= view.from && x(a.arrival) + width <= w)
		.sort((a, b) => Number(a.resent ?? false) - Number(b.resent ?? false) || a.arrival - b.arrival || a.seq - b.seq);
	for (const a of there) {
		const px = x(a.arrival);
		let level = 0;
		const near = (row: number[] | undefined) => row?.some((at) => Math.abs(px - at) < width + 1) ?? false;
		while (a.resent ? level === 0 || near(levels[level]) : near(levels[level])) {
			level++;
		}
		levels[level] ??= [];
		levels[level].push(px);
		placed.set(a.seq, level);
	}
	const rowHeight = BOX + (view.copies ?? 0) * TAB + 4;
	return { x, placed, width, there, rowHeight, deepest: Math.max(0, ...placed.values()) };
}

export function tapeHeight(view: TapeView, w: number) {
	if (view.playedOnly) {
		return 24 + CELL + UNDER + 22;
	}
	const { deepest, rowHeight } = layout(view, w);
	return TOP + Math.max(deepest + 1, view.rows ?? 1) * rowHeight + 46 + CELL + UNDER + 22;
}

const typicalTransit = (arrivals: Arrival[]) =>
	Math.min(
		...arrivals
			.filter(received)
			.filter((a) => !a.resent)
			.map((a) => a.arrival - a.sent),
	);

export function drawTape({ g, w, h: hh }: CanvasFrame, view: TapeView) {
	const { run, label, pieces } = view;
	const { x, placed, width, there, rowHeight } = layout(view, w);
	const focus = new Set(view.focus ?? []);
	const cellTop = hh - 22 - UNDER - CELL;
	const copies = view.copies ?? 0;

	const starts = new Map<number, number>();
	for (const piece of pieces) {
		if (piece.to <= view.from || piece.from >= view.to) {
			continue;
		}
		const from = x(piece.from);
		const span = x(piece.to) - from;
		const made = piece.seq === undefined;
		const picked = piece.seq !== undefined && focus.has(piece.seq);
		g.fillStyle = made
			? `${opColor(piece.op)}${piece.op === "cng" ? "66" : ""}`
			: piece.copy
				? `${token("op-merge")}40`
				: picked
					? `${token("lavender")}70`
					: `${token("lavender")}26`;
		g.fillRect(from, cellTop, span, CELL);
		if (piece.seq !== undefined && !starts.has(piece.seq)) {
			starts.set(piece.seq, from);
		}
		const name = made ? (piece.op === "cng" ? "noise" : "Expand") : String(label(piece.seq ?? 0));
		g.font = `${made ? "600 " : ""}11px ${made ? token("sans") : token("mono")}`;
		g.fillStyle = made ? token("surface") : token("pale");
		g.textBaseline = "middle";
		g.textAlign = "center";
		const visible = Math.min(w, from + span) - Math.max(0, from);
		if (g.measureText(name).width <= visible - 3) {
			g.fillText(name, (Math.max(0, from) + Math.min(w, from + span)) / 2, cellTop + CELL / 2);
		}
		if (!made) {
			g.fillStyle = token("surface");
			g.fillRect(Math.round(from), cellTop, 1.5, CELL);
		}
	}
	const each = x(view.from + TICK_MS);
	const first = Math.max(0, Math.floor(view.from / TICK_MS));
	const last = Math.min(run.ticks, Math.ceil(view.to / TICK_MS));
	for (let t = first; t < last && !view.plain; t++) {
		const op = run.ops[t];
		if (op === "merge" || op === "accelerate" || op === "preemptiveExpand") {
			g.fillStyle = opColor(op);
			g.fillRect(x(t * TICK_MS) + 1, cellTop + CELL + 2, each - 2, 4);
		}
	}
	for (const [at, to] of [
		[0, 14],
		[w, w - 14],
	]) {
		const fade = g.createLinearGradient(at, 0, to, 0);
		fade.addColorStop(0, token("surface"));
		fade.addColorStop(1, `${token("surface")}00`);
		g.fillStyle = fade;
		g.fillRect(Math.min(at, to), cellTop - 1, 14, CELL + 2);
	}
	if (view.playhead !== undefined && view.playhead >= first && view.playhead < last) {
		const px = x(view.playhead * TICK_MS);
		g.fillStyle = `${token("pale")}26`;
		g.fillRect(px, cellTop, each, CELL);
		g.fillStyle = token("pale");
		g.fillRect(px, cellTop - 5, each, 3);
		g.fillRect(px, cellTop + CELL + 2, each, 3);
	}
	timeAxis(g, 0, hh - 18, w, view.from, view.to, { unit: "ms" });
	const rowName = (text: string, y: number) => {
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "bottom";
		g.textAlign = "left";
		halo(g, text, 0, y, token("muted"));
	};
	if (view.playedOnly) {
		rowName("What you hear", cellTop - 9);
		return;
	}

	const boxAt = (seq: number) => {
		const a = view.arrivals[seq];
		const level = placed.get(seq);
		return a?.arrival === undefined || level === undefined
			? undefined
			: { x: x(a.arrival), y: TOP + level * rowHeight };
	};
	for (const [seq, px] of starts) {
		const packet = run.packets[seq];
		const box = boxAt(packet?.carrier ?? seq);
		if (!box || px < 0) {
			continue;
		}
		const strong = focus.has(seq) || packet?.recovered === true;
		const tab = packet?.carrier === undefined ? 0 : packet.carrier - seq;
		arrow(
			g,
			tab ? box.x + width - 2 : box.x + width / 2,
			tab ? box.y + BOX + (tab - 0.5) * TAB : box.y + BOX + copies * TAB + 1,
			px + 1,
			px < 92 ? cellTop - 17 : cellTop - 3,
			packet?.recovered ? token("op-merge") : strong ? token("lavender") : token("axis"),
			{ width: strong ? 1.8 : 1, head: strong ? 5 : 0 },
		);
	}
	const note = (text: string, px: number, y: number, color: string) => {
		g.font = `10px ${token("sans")}`;
		g.textAlign = px + width + 4 + g.measureText(text).width > w ? "right" : "left";
		g.textBaseline = "middle";
		halo(g, text, g.textAlign === "left" ? px + width + 3 : px - 3, y, color);
	};
	for (const a of there) {
		const box = boxAt(a.seq);
		if (!box) {
			continue;
		}
		const packet = run.packets[a.seq];
		const unused = packet?.recovered === true || packet?.decodeTick === undefined;
		packetBox(g, box.x, box.y, width, BOX, label(a.seq), {
			fill: unused ? "" : focus.has(a.seq) ? token("lavender") : token("op-normal"),
			stroke: unused ? token("lost") : "",
			ink: unused ? token("lost") : token("surface"),
			dash: unused,
			font: width < 22 ? 9 : 11,
		});
		if (unused || a.resent) {
			const words = [a.resent ? "sent again" : "", unused ? "too late" : ""].filter(Boolean).join(", ");
			note(words, box.x, box.y + BOX / 2, unused ? token("lost") : token("pale"));
		}
		for (let c = 1; c <= copies; c++) {
			const used = run.packets[a.seq - c]?.carrier === a.seq;
			packetBox(g, box.x + 2, box.y + BOX + (c - 1) * TAB + 1, width - 4, TAB - 1, label(a.seq - c), {
				fill: used ? token("op-merge") : "",
				stroke: used ? "" : token("axis"),
				ink: used ? token("surface") : token("faint"),
				font: 10,
			});
		}
	}
	const transit = typicalTransit(view.arrivals);
	for (const a of view.arrivals) {
		const px = x(a.sent + transit);
		if ((a.arrival !== undefined && !a.resent) || px < 0 || px > w - width) {
			continue;
		}
		packetBox(g, px, TOP, width, BOX, label(a.seq), {
			stroke: token("lost"),
			ink: token("lost"),
			dash: true,
			font: width < 22 ? 9 : 11,
		});
		cross(g, px + width / 2, TOP + BOX + copies * TAB + 9, token("lost"), 3.5);
		g.font = `10px ${token("sans")}`;
		g.textAlign = "center";
		g.textBaseline = "top";
		halo(g, "lost", px + width / 2, TOP + BOX + copies * TAB + 15, token("lost"));
	}
	rowName("Arrived", TOP - 5);
	rowName("What you hear", cellTop - 4);
}

export function describeTape(view: TapeView, fx: number) {
	const time = view.from + fx * (view.to - view.from);
	const piece = view.pieces.find((p) => p.from <= time && time < p.to);
	if (!piece) {
		return null;
	}
	const words: Record<string, string> = {
		expand: "Expand: NetEq made this up from the sound before it.",
		codecPlc: "The codec filled this in.",
		cng: "Comfort noise.",
	};
	const op = view.run.ops[Math.floor(time / TICK_MS)];
	const pace: Record<string, string> = {
		merge: " This pull cross-faded it in after Expand (Merge).",
		accelerate: " This pull was played a little faster.",
		preemptiveExpand: " This pull was played a little slower.",
	};
	return [
		tipLine(ms(piece.to - piece.from), `from ${ms(piece.from)} into the call`),
		piece.seq === undefined
			? h("div", {}, words[piece.op] ?? "")
			: h(
					"div",
					{},
					`Audio of packet ${view.label(piece.seq)}${piece.copy ? ", from the copy in a later packet" : ""}.${pace[op] ?? ""}`,
				),
	];
}
