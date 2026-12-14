// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import {
	type Arrival,
	madeUp,
	mostOf,
	type NetEqRun,
	PACKET_MS,
	PACKET_SAMPLES,
	type Piece,
	packetize,
	playNetEq,
	RATE,
	TICK_MS,
	timeline,
} from "./sim.ts";
import { describeTape, drawTape, type TapeView, tapeHeight } from "./tape.ts";
import {
	$,
	$$,
	arrow,
	cursor,
	halo,
	hover,
	ms,
	opColor,
	packetBox,
	painter,
	playButton,
	reserve,
	steady,
	stopAll,
	token,
} from "./ui.ts";

const FIRST = 65536 - 20;
const EVENT = 61;
const PACKETS = 100;
const TRANSIT_MS = 30;
const number = (seq: number) => (seq + FIRST) & 0xffff;
const WINDOW: [number, number] = [
	(EVENT - 2) * PACKET_MS + TRANSIT_MS - 10,
	(EVENT - 2) * PACKET_MS + TRANSIT_MS + 290,
];

function arrivalsWith(change: (a: Arrival & { arrival: number }) => number | undefined) {
	const arrivals: Arrival[] = [];
	for (let seq = 0; seq < PACKETS; seq++) {
		const a = { seq, sent: seq * PACKET_MS, arrival: seq * PACKET_MS + TRANSIT_MS };
		arrivals.push({ ...a, arrival: change(a) });
	}
	return arrivals;
}

export function gap(root: HTMLElement, source: Float32Array) {
	const clip = source.subarray(0, PACKETS * PACKET_SAMPLES);
	const packets = packetize(clip);
	const canvas = $("canvas", root);
	const [lateSlider, minSlider] = $$<HTMLInputElement>("input[type=range]", root);
	const lostBox = $<HTMLInputElement>("input[type=checkbox]", root);
	const playhead = cursor($(".plot", root));
	let run: NetEqRun;
	let view: TapeView;

	const paint = painter(canvas, (frame) => view && drawTape(frame, view));
	hover(canvas, (fx) => (view ? describeTape(view, fx) : null));

	const out = (name: string, text: string) => {
		$(`[data-out=${name}]`, root).textContent = text;
	};
	reserve(
		$("[data-out=verdict]", root),
		"41 is 20 ms late and still makes its turn, an on-time packet waits about 28 ms here anyway. NetEq learns from it too, and plays a bit slower for a while so packets wait longer.",
	);
	const update = () => {
		stopAll();
		const late = Number(lateSlider.value);
		const lost = lostBox.checked;
		const minDelayMs = Number(minSlider.value);
		lateSlider.disabled = lost;
		const arrivals = arrivalsWith((a) => (a.seq !== EVENT ? a.arrival : lost ? undefined : a.arrival + late));
		run = playNetEq(clip, arrivals, { packets, firstSequenceNumber: FIRST, minDelayMs });
		const pieces = timeline(run);
		view = { run, pieces, arrivals, from: WINDOW[0], to: WINDOW[1], label: number, focus: [EVENT], rows: 2 };
		canvas.style.height = `${tapeHeight(view, canvas.clientWidth || 600)}px`;

		const made = madeUp(pieces, WINDOW[0], WINDOW[1]);
		const wait = (seq: number) => {
			const start = pieces.find((p) => p.seq === seq)?.from;
			const arrival = arrivals[seq].arrival;
			return start === undefined || arrival === undefined ? undefined : start - arrival;
		};
		const played = !lost && run.packets[EVENT].decodeTick !== undefined && wait(EVENT) !== undefined;
		const before = wait(EVENT - 2) ?? 0;
		const after = wait(EVENT + 22) ?? before;

		let verdict: string;
		if (lost) {
			verdict = `41 never arrives. Expand makes up ${ms(made)}, then Merge joins it to 42.`;
			if (before - after > 2) {
				verdict += ` That's less than the 20 ms that went missing, so everything after plays ${ms(before - after)} sooner.`;
			}
		} else if (!played) {
			verdict = `41 is ${ms(late)} late. NetEq already made up ${ms(made)} and moved on to 42, so 41 gets thrown away.`;
		} else if (made > 0) {
			verdict = `41 is due and isn't here. Expand makes up ${ms(made)}, then 41 turns up and plays from its start.`;
		} else if (late > 0) {
			verdict = `41 is ${ms(late)} late and still makes its turn, an on-time packet waits about ${ms(before)} here anyway.`;
		} else {
			verdict = `Nothing is late. Every packet waits about ${ms(before)} in the buffer for its turn.`;
		}
		if (after - before > 2) {
			verdict += " NetEq learns from it too, and plays a bit slower for a while so packets wait longer.";
		}
		out("verdict", verdict);
		out("late", lost ? "lost" : ms(late));
		out("min", minDelayMs === 0 ? "none" : ms(minDelayMs));
		canvas.setAttribute("aria-label", `Packets 39 to 46 as they arrived, and what NetEq played. ${verdict}`);
		paint();
	};
	for (const control of [lateSlider, minSlider, lostBox]) {
		control.addEventListener("input", update);
	}
	const LEAD = 600;
	playButton($<HTMLButtonElement>("button.listen", root), () => {
		const from = Math.max(0, WINDOW[0] - LEAD);
		const to = Math.min(run.ticks * TICK_MS, WINDOW[1] + LEAD);
		return {
			tracks: [run.out.subarray((from * RATE) / 1000, (to * RATE) / 1000)],
			onTime: (now) => playhead.at((from + now - WINDOW[0]) / (WINDOW[1] - WINDOW[0])),
			onEnd: () => playhead.at(undefined),
		};
	});
	update();
}

export function tiny(root: HTMLElement, source: Float32Array) {
	const clip = source.subarray(0, PACKETS * PACKET_SAMPLES);
	const packets = packetize(clip);
	const [pipeCanvas, tapeCanvas] = $$("canvas", root);
	const [first, last] = WINDOW.map((t) => Math.floor(t / TICK_MS));
	let run: NetEqRun;
	let view: TapeView;
	let pieces: Piece[];
	let tick = first + 3;
	let timer: ReturnType<typeof setInterval> | undefined;

	const stage = (seq: number, t: number) => {
		const p = run.packets[seq];
		if (p.arrival === undefined || p.sent > t * TICK_MS) {
			return "unsent";
		}
		if (p.insertTick === undefined || p.insertTick > t) {
			return "wire";
		}
		if (p.decodeTick === undefined) {
			return p.insertTick === t ? "buffer" : "gone";
		}
		return p.decodeTick > t ? "buffer" : p.decodeTick === t ? "decoding" : "gone";
	};

	const paintPipe = painter(pipeCanvas, ({ g, w, h: hh }) => {
		if (!run) {
			return;
		}
		const narrow = w < 420;
		const zones = narrow
			? ({ wire: [0, 0.2], buffer: [0.24, 0.54], sync: [0.62, 0.82], speaker: [0.86, 1] } as const)
			: ({ wire: [0, 0.25], buffer: [0.31, 0.57], sync: [0.65, 0.84], speaker: [0.9, 1] } as const);
		const top = 34;
		const height = hh - top - 30;
		const left = (zone: keyof typeof zones) => zones[zone][0] * w;
		const width = (zone: keyof typeof zones) => (zones[zone][1] - zones[zone][0]) * w;
		const size = Math.max(16, Math.min(24, width("buffer") / 4 - 3));
		const titles: [keyof typeof zones, string, string][] = [
			["wire", "on the way", ""],
			["buffer", "packet buffer", "as they arrived, encoded"],
			["sync", "sync buffer", "decoded, ready to play"],
			["speaker", "Speaker", ""],
		];
		for (const [zone, title, sub] of titles) {
			g.fillStyle = zone === "wire" ? "transparent" : token("raised");
			g.beginPath();
			g.roundRect(left(zone), top, width(zone), height, 6);
			g.fill();
			g.font = `600 11px ${token("sans")}`;
			g.textAlign = zone === "speaker" ? "right" : "left";
			g.textBaseline = "top";
			g.fillStyle = token("pale");
			const at = zone === "speaker" ? w : left(zone);
			g.fillText(narrow ? title.replace(" buffer", "") : title, at, 2);
			g.font = `11px ${token("sans")}`;
			g.fillStyle = token("faint");
			g.fillText(narrow && sub ? `buffer, ${zone === "buffer" ? "encoded" : "decoded"}` : sub, at, 16);
		}
		const mid = top + height / 2;
		g.strokeStyle = token("axis");
		g.setLineDash([2, 4]);
		g.lineWidth = 1;
		g.beginPath();
		g.moveTo(0, mid);
		g.lineTo(left("buffer") - 4, mid);
		g.stroke();
		g.setLineDash([]);

		const now = tick * TICK_MS;
		const waiting: number[] = [];
		const decoding: number[] = [];
		let ahead = Number.POSITIVE_INFINITY;
		for (const p of run.packets) {
			const where = stage(p.seq, tick);
			if (where === "wire" && p.arrival !== undefined) {
				const progress = Math.min(1, (now - p.sent) / TRANSIT_MS);
				const px = Math.min(progress * (left("buffer") - size - 6), ahead - size - 2);
				ahead = px;
				packetBox(g, px, mid - size / 2, size, size, number(p.seq), { fill: token("op-normal") });
			} else if (where === "buffer") {
				waiting.push(p.seq);
			} else if (where === "decoding") {
				decoding.push(p.seq);
			}
		}
		const perRow = Math.max(1, Math.floor((width("buffer") - 8) / (size + 3)));
		waiting.forEach((seq, i) => {
			const px = left("buffer") + 6 + (i % perRow) * (size + 3);
			const py = top + 7 + Math.floor(i / perRow) * (size + 3);
			const fresh = run.packets[seq].insertTick === tick;
			packetBox(g, px, py, size, size, number(seq), {
				fill: token("lavender"),
				stroke: fresh ? token("pale") : "",
			});
		});
		if (waiting.length === 0) {
			g.font = `11px ${token("sans")}`;
			g.fillStyle = token("faint");
			g.textAlign = "center";
			g.textBaseline = "middle";
			g.fillText("empty", left("buffer") + width("buffer") / 2, mid);
		}
		const gapFrom = left("buffer") + width("buffer");
		const gapTo = left("sync");
		if (decoding.length) {
			packetBox(g, (gapFrom + gapTo - size) / 2, mid - size / 2, size, size, number(decoding[0]), {
				fill: token("pale"),
			});
			g.font = `10px ${token("sans")}`;
			g.textAlign = "center";
			g.textBaseline = "bottom";
			halo(g, "decode", (gapFrom + gapTo) / 2, mid - size / 2 - 3, token("pale"));
		} else {
			arrow(g, gapFrom + 5, mid, gapTo - 5, mid, token("axis"), { head: 4 });
		}
		const cell = mostOf(pieces, tick);
		const next = mostOf(pieces, tick + 1);
		const level = (run.decoded[tick + 1] ?? run.decoded[tick]) / (RATE / 1000);
		const full = 40;
		const barWidth = width("sync") - 14;
		g.fillStyle = token("grid");
		g.fillRect(left("sync") + 7, mid - 9, barWidth, 18);
		g.fillStyle = next?.seq === undefined ? opColor(next?.op ?? "expand") : token("lavender");
		g.fillRect(left("sync") + 7, mid - 9, barWidth * Math.min(1, level / full), 18);
		g.font = `11px ${token("mono")}`;
		g.textAlign = "center";
		g.textBaseline = "top";
		g.fillStyle = token("pale");
		g.fillText(`${Math.round(level)} ms${narrow ? "" : " left"}`, left("sync") + width("sync") / 2, mid + 14);
		arrow(g, left("sync") + width("sync") + 5, mid, left("speaker") - 5, mid, token("axis"), { head: 4 });
		const made = cell?.seq === undefined;
		const cellWidth = Math.min(width("speaker") - 6, 44);
		g.fillStyle = made ? opColor(cell?.op ?? "expand") : `${token("lavender")}66`;
		g.fillRect(left("speaker") + (width("speaker") - cellWidth) / 2, mid - 13, cellWidth, 26);
		g.font = `${made ? "600 10px" : "11px"} ${made ? token("sans") : token("mono")}`;
		g.fillStyle = made ? token("surface") : token("pale");
		g.textAlign = "center";
		g.textBaseline = "middle";
		const name = made ? "Expand" : String(number(cell?.seq ?? 0));
		g.fillText(
			g.measureText(name).width < cellWidth ? name : "✦",
			left("speaker") + width("speaker") / 2,
			mid + (made ? 0.5 : 0),
		);
		g.font = `10px ${token("mono")}`;
		g.textBaseline = "bottom";
		g.textAlign = "center";
		g.fillStyle = token("faint");
		g.textAlign = narrow ? "left" : "right";
		g.fillText("insertPacket", narrow ? 0 : left("buffer") - 4, hh - 6);
		g.textAlign = "center";
		g.fillText(narrow ? "getAudio" : "getAudio, every 10 ms", (left("buffer") + w) / 2, hh - 6);
		g.fillRect(left("buffer"), hh - 22, w - left("buffer"), 1);
	});

	const paintTape = painter(tapeCanvas, (frame) => view && drawTape(frame, { ...view, playhead: tick }));
	steady($("[data-do=play]", root), ["stop"]);
	reserve(
		$(".why", root),
		"insertPacket: 41, 42, 43, 44, 45 arrive and go into the packet buffer.\ngetAudio: only 2 ms of decoded audio are in the sync buffer, the end of 40. That's under 10 ms, so NetEq decodes 41 into it and merges it with what Expand made, which adds 20 ms. Then it plays 10 ms, a little slower than it was said, and 12 ms are left.",
	);
	hover(tapeCanvas, (fx) => (view ? describeTape(view, fx) : null));

	const list = (seqs: number[]) => seqs.map(number).join(seqs.length === 2 ? " and " : ", ");
	const explain = () => {
		const arrived = run.packets.filter((p) => p.insertTick === tick).map((p) => p.seq);
		const decoded = run.packets.filter((p) => p.decodeTick === tick).map((p) => p.seq);
		const held = Math.round(run.decoded[tick] / (RATE / 1000));
		const stays = Math.round((run.decoded[tick + 1] ?? run.decoded[tick]) / (RATE / 1000));
		const op = run.ops[tick];
		const leftover = mostOf(pieces, tick)?.seq;
		const end = leftover === undefined || held === 0 ? "" : `, the end of ${number(leftover)}`;
		const lines = [];
		if (arrived.length) {
			lines.push(
				`insertPacket: ${list(arrived)} ${arrived.length === 1 ? "arrives and goes" : "arrive and go"} into the packet buffer.`,
			);
		}
		if (op === "expand") {
			lines.push(
				"getAudio: the sync buffer is almost empty and there's nothing to decode, so Expand makes 10 ms up from the sound before.",
			);
		} else if (decoded.length) {
			const pace =
				op === "accelerate"
					? ", a little faster than it was said"
					: op === "preemptiveExpand"
						? ", a little slower than it was said"
						: "";
			lines.push(
				`getAudio: only ${held} ms of decoded audio are in the sync buffer${end}. That's under 10 ms, so NetEq decodes ${list(decoded)} into it${op === "merge" ? " and merges it with what Expand made" : ""}, which adds 20 ms. Then it plays 10 ms${pace}, and ${stays} ms are left.`,
			);
		} else {
			lines.push(
				`getAudio: the sync buffer holds ${held} ms, enough for this pull, so nothing gets decoded. It plays 10 ms and ${stays} ms are left.`,
			);
		}
		return lines;
	};
	const setTick = (t: number) => {
		tick = Math.max(first, Math.min(last - 1, t));
		$(".why", root).textContent = explain().join("\n");
		$(".clock", root).textContent = `Pull ${tick - first + 1} of ${last - first}`;
		paintPipe();
		paintTape();
	};
	const stop = () => {
		clearInterval(timer);
		timer = undefined;
		$("[data-do=play]", root).textContent = "play";
	};
	const actions: Record<string, () => void> = {
		back: () => setTick(tick - 1),
		forward: () => setTick(tick + 1),
		play() {
			if (tick >= last - 1) {
				setTick(first);
			}
			$("[data-do=play]", root).textContent = "stop";
			timer = setInterval(() => {
				if (tick >= last - 1) {
					stop();
				} else {
					setTick(tick + 1);
				}
			}, 550);
		},
	};
	for (const button of $$("[data-do]", root)) {
		button.addEventListener("click", () => {
			const running = timer !== undefined;
			stop();
			if (!(running && button.dataset.do === "play")) {
				actions[button.dataset.do ?? ""]?.();
			}
		});
	}
	const seek = (event: PointerEvent) => {
		const box = tapeCanvas.getBoundingClientRect();
		stop();
		setTick(first + Math.floor(((event.clientX - box.left) / box.width) * (last - first)));
	};
	tapeCanvas.addEventListener("pointerdown", (event) => {
		tapeCanvas.setPointerCapture(event.pointerId);
		seek(event);
	});
	tapeCanvas.addEventListener("pointermove", (event) => {
		if (event.buttons & 1) {
			seek(event);
		}
	});
	root.addEventListener("keydown", (event) => {
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			stop();
			setTick(tick + (event.key === "ArrowLeft" ? -1 : 1));
			event.preventDefault();
		}
	});

	const load = (scenario: string) => {
		stop();
		const held = (seq: number) => scenario === "burst" && seq >= EVENT && seq <= EVENT + 4;
		const arrivals = arrivalsWith((a) => (held(a.seq) ? (EVENT + 4) * PACKET_MS + TRANSIT_MS : a.arrival));
		run = playNetEq(clip, arrivals, { packets, firstSequenceNumber: FIRST });
		pieces = timeline(run);
		view = { run, pieces, arrivals, from: WINDOW[0], to: WINDOW[1], label: number, playedOnly: true };
		tapeCanvas.style.height = `${tapeHeight(view, tapeCanvas.clientWidth || 600)}px`;
		for (const b of $$("[data-scenario]", root)) {
			b.setAttribute("aria-pressed", String(b.dataset.scenario === scenario));
		}
		setTick(first + 3);
	};
	for (const b of $$("[data-scenario]", root)) {
		b.addEventListener("click", () => load(b.dataset.scenario ?? "steady"));
	}
	load("steady");
	return stop;
}
