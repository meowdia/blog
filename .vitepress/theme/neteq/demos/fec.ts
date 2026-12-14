// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { NETWORKS, network, packetize, playNetEq, RATE, TICK_MS } from "./sim.ts";
import {
	$,
	$$,
	cursor,
	h,
	hover,
	ms,
	OPS,
	painter,
	playButton,
	seconds,
	swimlane,
	timeAxis,
	tipLine,
	token,
	wave,
} from "./ui.ts";

export function redundancy(root: HTMLElement, source: Float32Array) {
	const packets = packetize(source);
	const arrivals = network(packets.length, NETWORKS.loss.net, 1);
	const runs = [playNetEq(source, arrivals, { packets }), playNetEq(source, arrivals, { packets, fec: true })];
	const t1 = Math.max(...runs.map((r) => r.ticks)) * TICK_MS;
	const canvases = $$("canvas", root);
	const cursors = $$(".plot", root).map(cursor);
	const ROWS = OPS.slice(0, 2);

	canvases.forEach((canvas, i) => {
		const run = runs[i];
		const paint = painter(canvas, ({ g, w, h: hh }) => {
			const height = hh - 18 - ROWS.length * 9 - 6;
			wave(g, run.out, 0, (t1 * RATE) / 1000, 0, 0, w, height, token("lavender"));
			swimlane(g, 0, height + 4, w, 9, ROWS, run.ops, 0, t1);
			timeAxis(g, 0, hh - 18, w, 0, t1);
		});
		paint();
		hover(canvas, (fx) => {
			const t = Math.min(run.ticks - 1, Math.floor((fx * t1) / TICK_MS));
			const words: Record<string, string> = {
				expand: "Expand fills in the missing audio",
				merge: "Merge blends the voice back in",
				normal: "decoded audio",
				idle: "waiting for the first packet",
			};
			return [tipLine(seconds(t * TICK_MS), "into the call"), h("div", {}, words[run.ops[t]] ?? run.ops[t] ?? "")];
		});
	});
	for (const button of $$<HTMLButtonElement>("button[data-play]", root)) {
		const i = Number(button.dataset.play);
		playButton(button, () => ({
			tracks: [runs[i].out],
			onTime: (now) => cursors[i].at(now / t1),
			onEnd: () => cursors[i].at(undefined),
		}));
	}
	const concealed = (run: ReturnType<typeof playNetEq>) => ms((run.stats.concealedSamples / RATE) * 1000);
	$("[data-out=lost]", root).textContent = `${runs[0].lost} of ${arrivals.length}`;
	$("[data-out=without]", root).textContent = concealed(runs[0]);
	$("[data-out=with]", root).textContent = concealed(runs[1]);
	$("[data-out=recovered]", root).textContent = `${runs[1].recovered} of ${runs[1].lost}`;
}
