// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { dtxPlan, NETWORKS, network, PACKET_MS, packetize, playNetEq, RATE, TICK_MS } from "./sim.ts";
import {
	$,
	$$,
	cursor,
	h,
	hover,
	ms,
	OPS,
	opColor,
	painter,
	playButton,
	seconds,
	swimlane,
	timeAxis,
	tipLine,
	token,
	wave,
} from "./ui.ts";

const ROWS = ["cng", "expand", "merge"].map((key) => OPS.find((op) => op.key === key)).filter((op) => op !== undefined);
const ROW = 9;

export function silence(root: HTMLElement, source: Float32Array) {
	const packets = packetize(source);
	const plan = dtxPlan(packets);
	const arrivals = network(packets.length, NETWORKS.clean.net, 1);
	const full = playNetEq(source, arrivals, { packets });
	const runs = [
		playNetEq(source, arrivals, { packets, dtx: plan }),
		playNetEq(source, arrivals, { packets, dtx: plan, dtxAsSpeech: true }),
	];
	const t1 = Math.max(full.ticks, ...runs.map((r) => r.ticks)) * TICK_MS;

	const pauses: [number, number][] = [];
	for (let i = 0, start = -1; i <= plan.kinds.length; i++) {
		const quiet = i < plan.kinds.length && plan.kinds[i] !== "speech";
		if (quiet && start < 0) {
			start = i;
		} else if (!quiet && start >= 0) {
			pauses.push([start, i]);
			start = -1;
		}
	}

	const [sentCanvas, ...playedCanvases] = $$("canvas", root);
	const cursors = $$(".plot", root).map(cursor);

	const paintSent = painter(sentCanvas, ({ g, w, h: hh }) => {
		const x = (t: number) => (t / t1) * w;
		const height = hh - 18 - ROW - 8;
		g.fillStyle = `${token("op-normal")}24`;
		for (const [from, to] of pauses) {
			g.fillRect(x(from * PACKET_MS), 0, x((to - from) * PACKET_MS), height);
		}
		wave(g, source, 0, (t1 * RATE) / 1000, 0, 0, w, height, token("op-normal"));
		const each = x(PACKET_MS);
		const top = height + 5;
		plan.kinds.forEach((kind, i) => {
			if (kind === "speech") {
				g.fillStyle = token("op-normal");
				g.fillRect(x(i * PACKET_MS), top + 2, Math.max(1, each - 1), ROW - 4);
			}
		});
		plan.kinds.forEach((kind, i) => {
			if (kind === "dtx") {
				g.fillStyle = token("op-cng");
				g.fillRect(x(i * PACKET_MS), top - 1, Math.max(3, each - 1), ROW + 2);
			}
		});
		timeAxis(g, 0, hh - 18, w, 0, t1);
	});
	paintSent();
	hover(sentCanvas, (fx) => {
		const i = Math.floor((fx * t1) / PACKET_MS);
		const words: Record<string, string> = {
			speech: "the sender sent speech",
			dtx: "the sender sent a DTX update",
			unsent: "the sender skipped this packet during a pause",
		};
		return [tipLine(seconds(fx * t1), "into the call"), h("div", {}, words[plan.kinds[i]] ?? "the call is over")];
	});

	playedCanvases.forEach((canvas, n) => {
		const run = runs[n];
		const paint = painter(canvas, ({ g, w, h: hh }) => {
			const height = hh - 18 - ROWS.length * ROW - 6;
			const each = (TICK_MS / t1) * w;
			run.ops.forEach((op, t) => {
				if (op === "cng" || op === "expand" || op === "merge") {
					g.fillStyle = `${opColor(op)}38`;
					g.fillRect((t * TICK_MS * w) / t1, 0, each + 0.5, height);
				}
			});
			wave(g, run.out, 0, (t1 * RATE) / 1000, 0, 0, w, height, token("lavender"));
			swimlane(g, 0, height + 4, w, ROW, ROWS, run.ops, 0, t1);
			timeAxis(g, 0, hh - 18, w, 0, t1);
		});
		paint();
		hover(canvas, (fx) => {
			const t = Math.min(run.ticks - 1, Math.floor((fx * t1) / TICK_MS));
			const words: Record<string, string> = {
				cng: "the codec supplies comfort noise",
				expand: "Expand fills the gap as if a packet went missing",
				merge: "Merge blends the voice back in",
				normal: "decoded audio",
				accelerate: "decoded audio, played a little faster",
				preemptiveExpand: "decoded audio, played a little slower",
				idle: "waiting for the first packet",
			};
			return [tipLine(seconds(t * TICK_MS), "into the call"), h("div", {}, words[run.ops[t]] ?? run.ops[t] ?? "")];
		});
	});

	$$<HTMLButtonElement>("button[data-play]", root).forEach((button, n) => {
		playButton(button, () => ({
			tracks: [button.dataset.play === "source" ? source : runs[Number(button.dataset.play)].out],
			onTime: (now) => cursors[n].at(now / t1),
			onEnd: () => cursors[n].at(undefined),
		}));
	});

	const concealed = (run: ReturnType<typeof playNetEq>) => ms((run.stats.concealedSamples / RATE) * 1000);
	const noise = runs[0].ops.filter((op) => op === "cng").length * TICK_MS;
	const later = pauses
		.filter(([, to]) => to < packets.length)
		.flatMap(([, to]) => {
			const resumed = runs[0].packets[to].decodeTick;
			const reference = full.packets[to].decodeTick;
			return resumed === undefined || reference === undefined ? [] : [(resumed - reference) * TICK_MS];
		});
	const out = (name: string, text: string) => {
		$(`[data-out=${name}]`, root).textContent = text;
	};
	out("sent", `${runs[0].sent} of ${packets.length}`);
	out("pauses", ms(pauses.reduce((sum, [from, to]) => sum + (to - from) * PACKET_MS, 0)));
	out("noise", ms(noise));
	out("concealed", concealed(runs[0]));
	out("later", ms(Math.max(0, ...later.map(Math.abs))));
	out("wrong", concealed(runs[1]));
}
