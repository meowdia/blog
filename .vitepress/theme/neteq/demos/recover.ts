// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import {
	type Arrival,
	madeUp,
	type NetEqRun,
	nack,
	network,
	PACKET_MS,
	packetize,
	playNetEq,
	RATE,
	timeline,
} from "./sim.ts";
import { describeTape, drawTape, type TapeView, tapeHeight } from "./tape.ts";
import { $, $$, cursor, hover, ms, painter, playButton, reserve, stopAll } from "./ui.ts";

type Method = "none" | "nack" | "fec" | "red";
const METHODS: Method[] = ["none", "nack", "fec", "red"];
const NAMED = 41;
const SETTLED_MS = 1500;

const list = (names: (number | string)[]) =>
	names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export function recover(root: HTMLElement, source: Float32Array) {
	const packets = packetize(source);
	const rttSlider = $<HTMLInputElement>("input[name=rtt]", root);
	const copiesSlider = $<HTMLInputElement>("input[name=copies]", root);
	const rows = METHODS.map((method) => $(`[data-lane=${method}]`, root));
	const canvas = $("canvas", root);
	const playhead = cursor($(".plot", root));
	let burst = Number($('[data-burst][aria-pressed="true"]', root).dataset.burst);
	let shown: Method = "nack";
	let views: TapeView[] = [];
	let tallest = 250;
	let runs: NetEqRun[] = [];

	reserve(
		$("[data-out=how]", root),
		"42 and 43 are played from the copies in 44. 41 is gone, and NetEq makes up 30 ms here. The copy of 41 was in 42, which was lost too.",
	);
	const view = () => views[METHODS.indexOf(shown)];
	const paint = painter(canvas, (frame) => view() && drawTape(frame, view()));
	hover(canvas, (fx) => (view() ? describeTape(view(), fx) : null));

	const show = () => {
		const v = view();
		if (!v) {
			return;
		}
		rows.forEach((row, i) => {
			row.classList.toggle("chosen", METHODS[i] === shown);
			$("th button", row).setAttribute("aria-pressed", String(METHODS[i] === shown));
		});
		const focus = v.focus ?? [];
		const name = (seq: number) => v.label(seq);
		const copied = focus.filter((seq) => v.run.packets[seq].recovered);
		const again = focus.filter((seq) => v.arrivals[seq].resent && v.run.packets[seq].decodeTick !== undefined);
		const gone = focus.filter((seq) => !copied.includes(seq) && !again.includes(seq));
		const made = ms(madeUp(v.pieces, v.from, v.to));
		const parts = [];
		if (copied.length) {
			const from = [...new Set(copied.map((seq) => name(v.run.packets[seq].carrier ?? seq)))];
			parts.push(
				`${list(copied.map(name))} ${copied.length === 1 ? "is" : "are"} played from the ${copied.length === 1 ? "copy" : "copies"} in ${list(from)}.`,
			);
		}
		if (again.length) {
			const waited = Math.max(...again.map((seq) => (v.arrivals[seq].arrival ?? 0) - v.arrivals[seq].sent)) - 30;
			parts.push(
				`The second ${again.length === 1 ? "copy" : "copies"} of ${list(again.map(name))} ${again.length === 1 ? "gets" : "get"} here about ${ms(waited)} late, and NetEq is playing far enough behind to use ${again.length === 1 ? "it" : "them"}.`,
			);
		}
		if (gone.length) {
			const late = shown === "nack" ? " The second copy came after its turn had passed." : "";
			const why =
				shown === "fec" && burst > 1
					? ` The copy of ${name(gone[0])} was in ${name(gone[0] + 1)}, which was lost too.`
					: shown === "red" && burst > Number(copiesSlider.value)
						? " The copies don't go back that far."
						: late;
			parts.push(
				`${list(gone.map(name))} ${gone.length === 1 ? "is" : "are"} gone, and NetEq makes up ${made} here.${why}`,
			);
		}
		$("[data-out=how]", root).textContent = parts.join(" ");
		const drawn: Record<string, boolean> = {
			again: again.length > 0,
			copy: copied.length > 0,
			expand: madeUp(v.pieces, v.from, v.to) > 0,
		};
		for (const item of $$("[data-key]", root)) {
			item.classList.toggle("off", !drawn[item.dataset.key ?? ""]);
		}
		tallest = Math.max(tallest, ...views.map((each) => tapeHeight(each, canvas.clientWidth || 600)));
		canvas.style.height = `${tallest}px`;
		canvas.setAttribute(
			"aria-label",
			`The packets around the loss of ${list(focus.map(name))} as they arrived, and what NetEq played. ${parts.join(" ")}`,
		);
		paint();
	};

	const cell = (row: HTMLElement, name: string, text: string) => {
		$(`[data-out=${name}]`, row).textContent = text;
	};
	const compute = () => {
		stopAll();
		const rtt = Number(rttSlider.value);
		const copies = Number(copiesSlider.value);
		const arrivals = network(packets.length, { base: 30, jitter: 3, loss: 0.08 / burst, burst }, 1);
		const lost = arrivals.filter((a) => a.arrival === undefined);
		const clear = (a: Arrival) =>
			a.sent >= SETTLED_MS &&
			arrivals[a.seq - 1]?.arrival !== undefined &&
			arrivals.slice(a.seq + burst, a.seq + burst + 6).every((b) => b.arrival !== undefined) &&
			arrivals.slice(a.seq - 4, a.seq).every((b) => b.arrival !== undefined);
		const chosen = lost.find(clear) ?? lost[0];
		const first = (NAMED - chosen.seq) & 0xffff;
		const label = (seq: number) => (seq + first) & 0xffff;
		const focus = Array.from({ length: burst }, (_, i) => chosen.seq + i);
		const from = (chosen.seq - 2) * PACKET_MS;
		const to = from + Math.max(300, rtt + burst * PACKET_MS + 160);
		const inputs: [Arrival[], number][] = [
			[arrivals, 0],
			[nack(arrivals, rtt), 0],
			[arrivals, 1],
			[arrivals, copies],
		];
		runs = inputs.map(([given, n]) =>
			playNetEq(source, given, { packets, copies: n, firstSequenceNumber: first, endWithAudio: true }),
		);
		views = runs.map((run, i) => ({
			run,
			pieces: timeline(run),
			arrivals: inputs[i][0],
			from,
			to,
			label,
			focus,
			copies: inputs[i][1],
			plain: true,
		}));
		$("[data-out=which]", root).textContent = list(focus.map(label));
		$("[data-out=lost]", root).textContent = `${lost.length} of ${arrivals.length}`;
		runs.forEach((run, i) => {
			const method = METHODS[i];
			const behind = run.playout.slice(run.firstTick);
			cell(rows[i], "back", `${method === "nack" ? run.resent : run.recovered} of ${lost.length}`);
			cell(rows[i], "madeUp", ms((run.stats.concealedSamples / RATE) * 1000));
			cell(rows[i], "behind", ms(behind.reduce((a, b) => a + b, 0) / behind.length));
		});
		cell(rows[1], "sent", `${lost.length} packets, again`);
		cell(rows[3], "sent", copies === 1 ? "a copy in every packet" : `${copies} copies in every packet`);
		show();
	};
	let pending: ReturnType<typeof setTimeout> | undefined;
	const soon = () => {
		$("[data-out=rtt]", root).textContent = ms(Number(rttSlider.value));
		$("[data-out=copies]", root).textContent = copiesSlider.value;
		clearTimeout(pending);
		pending = setTimeout(compute, 40);
	};
	rttSlider.addEventListener("input", () => {
		shown = "nack";
		soon();
	});
	copiesSlider.addEventListener("input", () => {
		shown = "red";
		soon();
	});
	for (const button of $$("[data-burst]", root)) {
		button.addEventListener("click", () => {
			burst = Number(button.dataset.burst);
			for (const b of $$("[data-burst]", root)) {
				b.setAttribute("aria-pressed", String(b === button));
			}
			compute();
		});
	}
	rows.forEach((row, i) => {
		$("th button", row).addEventListener("click", () => {
			stopAll();
			shown = METHODS[i];
			show();
		});
		playButton($<HTMLButtonElement>("td button", row), () => {
			shown = METHODS[i];
			show();
			const v = views[i];
			return {
				tracks: [runs[i].out],
				onTime: (now) => playhead.at((now - v.from) / (v.to - v.from)),
				onEnd: () => playhead.at(undefined),
			};
		});
	});
	soon();
	clearTimeout(pending);
	compute();
	return () => clearTimeout(pending);
}
