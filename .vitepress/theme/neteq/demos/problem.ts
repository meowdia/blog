// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import {
	type Arrival,
	NETWORKS,
	type NetEqRun,
	network,
	PACKET_MS,
	PACKET_SAMPLES,
	playFixed,
	playNetEq,
	playQueue,
	RATE,
	received,
	TICK_MS,
} from "./sim.ts";
import {
	$,
	$$,
	type CanvasFrame,
	captions,
	cursor,
	h,
	halo,
	heard,
	hover,
	ms,
	PHRASES,
	type Phrase,
	painter,
	play,
	playButton,
	seconds,
	steps,
	stopAll,
	timeAxis,
	tipLine,
	token,
	valueLines,
	wave,
} from "./ui.ts";

interface Player {
	out: Float32Array;
	phrases: Phrase[];
	position?: Int32Array;
}
interface ProblemState {
	arrivals: Arrival[];
	minTransit: number;
	delay: number;
	from: number;
}
const TOP = 20;

export function audioBasics(root: HTMLElement) {
	const canvas = $("canvas", root);
	const buttons = $$("button", root);
	const output = $("output", root);
	const frame = new Float32Array(PACKET_SAMPLES);
	const paint = painter(canvas, ({ g, w, h }) => {
		const height = h - 20;
		g.fillStyle = token("grid");
		g.fillRect(0, height / 2, w, 1);
		g.font = `11px ${token("mono")}`;
		g.textBaseline = "top";
		for (let quarter = 0; quarter <= 4; quarter++) {
			const x = ((w - 1) * quarter) / 4;
			g.fillStyle = token("grid");
			g.fillRect(x, 0, 1, height);
			g.fillStyle = token("faint");
			g.textAlign = quarter === 0 ? "left" : quarter === 4 ? "right" : "center";
			g.fillText(`${(quarter * PACKET_MS) / 4} ms`, x, height + 4);
		}
		wave(g, frame, 0, frame.length, 0, 0, w - 1, height, token("lavender"));
	});
	const select = (button: HTMLButtonElement) => {
		const hz = Number(button.value);
		for (let i = 0; i < frame.length; i++) frame[i] = Math.sin((2 * Math.PI * hz * i) / RATE);
		const period = RATE / hz;
		const cycles = frame.length / period;
		output.textContent = `${cycles} cycles × ${period} samples each = ${frame.length} samples.`;
		canvas.setAttribute("aria-label", `A ${hz} Hz tone repeats ${cycles} times in ${PACKET_MS} ms.`);
		for (const choice of buttons) choice.setAttribute("aria-pressed", String(choice === button));
		paint();
	};
	for (const button of buttons) {
		button.addEventListener("click", () => {
			select(button);
			const tone = new Float32Array(RATE);
			const fade = (5 * RATE) / 1000;
			for (let i = 0; i < tone.length; i++) {
				const gain = 0.15 * Math.min(1, i / fade, (tone.length - 1 - i) / fade);
				tone[i] = frame[i % frame.length] * gain;
			}
			play([tone]);
		});
	}
	select(buttons[0]);
}

function silences(
	g: CanvasRenderingContext2D,
	w: number,
	hh: number,
	position: Int32Array,
	t0: number,
	t1: number,
	color = `${token("lost")}30`,
) {
	g.fillStyle = color;
	let from = -1;
	for (let t = 0; t <= position.length; t++) {
		const silent = t < position.length && position[t] < 0;
		if (silent && from < 0) {
			from = t;
		} else if (!silent && from >= 0) {
			if (from > 0 && position.subarray(0, from).some((p) => p >= 0)) {
				const x = ((from * TICK_MS - t0) / (t1 - t0)) * w;
				g.fillRect(x, TOP, ((t - from) * TICK_MS * w) / (t1 - t0), hh - TOP);
			}
			from = -1;
		}
	}
}

function drawOutput({ g, w, h: hh }: CanvasFrame, player: Player, t1: number, color: string) {
	if (player.position) {
		silences(g, w, hh, player.position, 0, t1);
	}
	captions(g, 0, 2, w, 0, t1, player.phrases);
	wave(g, player.out, 0, (t1 * RATE) / 1000, 0, TOP, w, hh - TOP, color);
}

const neteqPosition = (run: NetEqRun) => Int32Array.from(run.timestamps, (ts, t) => (t < run.firstTick ? -1 : ts));

const SCREEN = { wave: "#f6cf6a", idle: "#a48fc0", words: "#e2d5f3", rule: "#8d7aa6", gap: "#ff8a8a" };

export function hear(root: HTMLElement, source: Float32Array) {
	const arrivals = network(Math.floor(source.length / PACKET_SAMPLES), NETWORKS.wifi.net, 1);
	const queue = playQueue(source, arrivals);
	const run = playNetEq(source, arrivals);
	const players = [
		{ ...queue, phrases: heard(PHRASES, queue.position) },
		{ out: run.out, phrases: heard(PHRASES, neteqPosition(run)) },
	];
	const t1 = Math.max(queue.ticks, run.ticks) * TICK_MS;
	let choice = 0;

	const canvases = $$("canvas", root);
	const cursors = $$(".plot", root).map(cursor);
	const lanes = $$(".lane", root);
	const stall = NETWORKS.wifi.net.stalls?.[0] ?? [0, 0];
	const paints = canvases.map((canvas, i) =>
		painter(canvas, ({ g, w, h: hh }) => {
			const player = players[i];
			if ("position" in player) {
				silences(g, w, hh, player.position, 0, t1, `${SCREEN.gap}66`);
			}
			captions(g, 0, 3, w, 0, t1, player.phrases, { text: SCREEN.words, rule: SCREEN.rule });
			wave(g, player.out, 0, (t1 * RATE) / 1000, 0, TOP, w, hh - TOP - 4, i === choice ? SCREEN.wave : SCREEN.idle);
			const from = (stall[0] / t1) * w;
			const width = ((stall[1] - stall[0]) / t1) * w;
			g.fillStyle = SCREEN.words;
			g.fillRect(from, hh - 3, width, 3);
			g.font = `11px ${token("sans")}`;
			g.textAlign = "center";
			g.textBaseline = "bottom";
			g.fillText("the stall", from + width / 2, hh - 5);
		}),
	);
	const buttons: ReturnType<typeof playButton>[] = [];
	const choose = (i: number) => {
		choice = i;
		$$("[data-track]", root).forEach((b) => {
			b.setAttribute("aria-pressed", String(Number(b.dataset.track) === i));
		});
		lanes.forEach((lane, j) => {
			lane.classList.toggle("off", j !== i);
		});
		for (const button of buttons) {
			button.handle?.mix(players.map((_, j) => (j === i ? 1 : 0)));
		}
		for (const paint of paints) {
			paint();
		}
	};
	for (const b of $$("[data-track]", root)) {
		b.addEventListener("click", () => choose(Number(b.dataset.track)));
	}
	lanes.forEach((lane, j) => {
		lane.classList.add("pick");
		lane.addEventListener("click", () => choose(j));
	});
	const excerpt: Record<string, [number, number]> = { all: [0, t1], stall: [stall[0] - 500, stall[1] + 1700] };
	for (const element of $$<HTMLButtonElement>("button[data-play]", root)) {
		const [from, to] = excerpt[element.dataset.play ?? "all"];
		buttons.push(
			playButton(element, () => ({
				tracks: players.map((p) => p.out.subarray((from * RATE) / 1000, (to * RATE) / 1000)),
				gains: players.map((_, j) => (j === choice ? 1 : 0)),
				onTime: (now) => {
					for (const c of cursors) {
						c.at((from + now) / t1);
					}
				},
				onEnd: () => {
					for (const c of cursors) {
						c.at(undefined);
					}
				},
			})),
		);
	}
	const lastNormal = run.ops.lastIndexOf("normal");
	const queueEnd = queue.position.findLastIndex((p) => p >= 0);
	const behind = (tick: number, position: number) => ms(tick * TICK_MS - (position / RATE) * 1000);
	$("[data-out=silence]", root).textContent = ms(queue.silentMs);
	$("[data-out=missing]", root).textContent = ms((queue.lost + queue.dropped) * PACKET_MS);
	$("[data-out=queueEnd]", root).textContent = behind(queueEnd, queue.position[queueEnd]);
	$("[data-out=concealed]", root).textContent = ms((run.stats.concealedSamples / RATE) * 1000);
	$("[data-out=neteqEnd]", root).textContent = behind(lastNormal, run.timestamps[lastNormal]);
	choose(choice);
}

export function problem(root: HTMLElement, source: Float32Array) {
	const count = Math.floor(source.length / PACKET_SAMPLES);
	const state: ProblemState = { arrivals: [], minTransit: 0, delay: 60, from: 3200 };
	const figures = {
		flight: flight($("#fig-flight", root), state),
		queue: queueFigure($("#fig-queue", root), state, source),
		fixed: fixedFigure($("#fig-fixed", root), state, source),
	};
	const buttons = $("#problem-networks", root);
	const select = $<HTMLSelectElement>("#fig-fixed select", root);
	const choose = (key: string) => {
		stopAll();
		select.value = key;
		for (const button of $$("button", buttons)) {
			button.setAttribute("aria-pressed", String(button.value === key));
		}
		state.arrivals = network(count, NETWORKS[key].net, 1);
		const there = state.arrivals.filter(received);
		state.minTransit = Math.min(...there.map((a) => a.arrival - a.sent));
		for (const figure of Object.values(figures)) {
			figure.update();
		}
	};
	for (const [key, { label }] of Object.entries(NETWORKS)) {
		const activate = () => choose(key);
		buttons.append(h("button", { type: "button", value: key, onclick: activate }, label));
		select.append(h("option", { value: key }, label));
		for (const link of $$(`a[data-network="${key}"]`, root)) {
			link.addEventListener("click", activate);
		}
	}
	select.addEventListener("change", () => choose(select.value));
	choose("stall");
}

function flight(root: HTMLElement, state: ProblemState) {
	const canvas = $("canvas", root);
	const slider = $<HTMLInputElement>("input[type=range]", root);
	const WINDOW = 1400;
	let pointed: number | undefined;
	const layout = (w: number) => ({ send: 50, arrive: 158, x: (t: number) => ((t - state.from) / WINDOW) * w });
	const piles = (w: number) => {
		const { x } = layout(w);
		const levels: number[] = [];
		const placed = new Map<number, number>();
		for (const a of state.arrivals.filter(received).sort((p, q) => p.arrival - q.arrival || p.seq - q.seq)) {
			const px = x(a.arrival);
			let level = 0;
			while (levels[level] !== undefined && px - levels[level] < 7) {
				level++;
			}
			levels[level] = px;
			placed.set(a.seq, level);
		}
		return placed;
	};
	const paint = painter(canvas, ({ g, w, h: hh }) => {
		const { send, arrive, x } = layout(w);
		const width = (PACKET_MS / WINDOW) * w;
		const placed = piles(w);
		const room = hh - 26 - arrive;
		const step = Math.min(7, room / Math.max(1, ...placed.values()));
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "middle";
		g.fillStyle = token("muted");
		g.textAlign = "left";
		g.fillText("Sent, one every 20 ms. The numbers count the packets.", 2, 8);
		g.fillText("Arrived", 2, arrive - 14);
		g.font = `11px ${token("mono")}`;
		let newest = -1;
		const overtaken = new Set<number>();
		for (const a of state.arrivals.filter(received).sort((p, q) => p.arrival - q.arrival || p.seq - q.seq)) {
			if (a.seq < newest) {
				overtaken.add(a.seq);
			}
			newest = Math.max(newest, a.seq);
		}
		for (const a of state.arrivals) {
			const sx = x(a.sent);
			if (sx < -width || sx > w + width) {
				continue;
			}
			const lost = a.arrival === undefined;
			g.fillStyle = lost ? `${token("lost")}55` : token("op-normal");
			g.beginPath();
			g.roundRect(sx + 1, send - 9, Math.max(2, width - 2), 18, 3);
			g.fill();
			const half = g.measureText(String(a.seq)).width / 2;
			if (a.seq % 5 === 0 && width > 9 && sx + width / 2 - half >= 0 && sx + width / 2 + half <= w) {
				g.fillStyle = token("faint");
				g.textAlign = "center";
				g.fillText(String(a.seq), sx + width / 2, send - 18);
			}
			const from: [number, number] = [sx + width / 2, send + 9];
			if (a.arrival === undefined) {
				const to: [number, number] = [from[0] + 14, send + 9 + (arrive - send) * 0.45];
				g.strokeStyle = token("lost");
				g.lineWidth = 1.2;
				g.beginPath();
				g.moveTo(...from);
				g.lineTo(...to);
				g.moveTo(to[0] - 4, to[1] - 4);
				g.lineTo(to[0] + 4, to[1] + 4);
				g.moveTo(to[0] + 4, to[1] - 4);
				g.lineTo(to[0] - 4, to[1] + 4);
				g.stroke();
				continue;
			}
			const level = placed.get(a.seq) ?? 0;
			const to = [x(a.arrival), arrive + level * step];
			const late = overtaken.has(a.seq);
			const picked = a.seq === pointed;
			g.strokeStyle = late || picked ? token("pale") : `${token("lavender")}88`;
			g.lineWidth = picked ? 2.6 : late ? 1.6 : 1;
			g.beginPath();
			g.moveTo(...from);
			g.lineTo(to[0], arrive - 6);
			g.stroke();
			g.fillStyle = late || picked ? token("pale") : token("lavender");
			g.beginPath();
			g.arc(to[0], to[1], picked ? 4.5 : 3, 0, Math.PI * 2);
			g.fill();
			if (picked) {
				g.font = `11px ${token("mono")}`;
				g.textBaseline = "middle";
				g.textAlign = to[0] > w - 70 ? "right" : "left";
				const words = `${a.seq}: ${ms(a.arrival - a.sent)}`;
				halo(g, words, (from[0] + to[0]) / 2 + (g.textAlign === "left" ? 8 : -8), (send + arrive) / 2, token("pale"));
			}
		}
		const together = new Map<number, number>();
		for (const a of state.arrivals.filter(received)) {
			const level = placed.get(a.seq) ?? 0;
			const key = Math.round(x(a.arrival) / 7);
			if (level >= 3 && level >= (together.get(key) ?? 0)) {
				together.set(key, level);
			}
		}
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "middle";
		for (const [key, level] of together) {
			const px = key * 7;
			if (px > 0 && px < w) {
				g.textAlign = px > w - 130 ? "right" : "left";
				halo(
					g,
					`${level + 1} arrive together`,
					px + (g.textAlign === "left" ? 9 : -9),
					arrive + (level * step) / 2,
					token("pale"),
				);
			}
		}
		timeAxis(g, 0, hh - 18, w, state.from, state.from + WINDOW);
	});
	canvas.addEventListener("pointerleave", () => {
		pointed = undefined;
		paint();
	});
	slider.addEventListener("input", () => {
		state.from = Number(slider.value);
		paint();
	});
	hover(canvas, (fx) => {
		const t = state.from + fx * WINDOW;
		const a = state.arrivals[Math.floor(t / PACKET_MS)];
		if (pointed !== a?.seq) {
			pointed = a?.seq;
			paint();
		}
		if (!a) {
			return null;
		}
		return [
			tipLine(`packet ${a.seq}`, `sent at ${seconds(a.sent)}`),
			a.arrival === undefined
				? h("div", {}, "✕ lost on the way")
				: tipLine(
						ms(a.arrival - a.sent),
						`on the way, ${ms(a.arrival - a.sent - state.minTransit)} more than the fastest`,
					),
		];
	});
	return {
		update() {
			slider.max = String(Math.max(0, state.arrivals.length * PACKET_MS - WINDOW));
			const there = state.arrivals.filter(received);
			const lost = state.arrivals.length - there.length;
			let newest = -1;
			let reordered = 0;
			for (const a of [...there].sort((p, q) => p.arrival - q.arrival || p.seq - q.seq)) {
				if (a.seq < newest) {
					reordered++;
				}
				newest = Math.max(newest, a.seq);
			}
			const transit = there.map((a) => a.arrival - a.sent);
			$("[data-out=lost]", root).textContent = `${lost} of ${state.arrivals.length}`;
			$("[data-out=reordered]", root).textContent = String(reordered);
			$("[data-out=spread]", root).textContent = `${ms(Math.min(...transit))} to ${ms(Math.max(...transit))}`;
			paint();
		},
	};
}

function queueFigure(root: HTMLElement, state: ProblemState, source: Float32Array) {
	const [sentCanvas, outCanvas, lagCanvas] = $$("canvas", root);
	const [sentCursor, outCursor] = $$(".plot", root).map(cursor);
	let queue: ReturnType<typeof playQueue> & Player;
	let t1 = 1;
	const sent = { out: source, phrases: PHRASES };
	const paintSent = painter(sentCanvas, (c) => drawOutput(c, sent, t1, token("op-normal")));
	const paintOut = painter(outCanvas, (c) => queue && drawOutput(c, queue, t1, token("lavender")));
	const lag = () => Array.from(queue.position, (p, t) => (p < 0 ? undefined : t * TICK_MS - (p / RATE) * 1000));
	const paintLag = painter(lagCanvas, ({ g, w, h: hh }) => {
		if (!queue) {
			return;
		}
		const values = lag();
		const top = Math.max(100, ...values.filter((v) => v !== undefined)) * 1.15;
		const y = (v: number) => hh - 20 - (v / top) * (hh - 30);
		const marks = valueLines(g, w, y, steps(top, top > 450 ? 200 : 100));
		const points: [number, number, number][] = [];
		g.strokeStyle = token("lavender");
		g.lineWidth = 2;
		g.lineJoin = "round";
		g.beginPath();
		let pen = false;

		values.forEach((v, t) => {
			if (v === undefined) {
				return;
			}
			const x = ((t * TICK_MS) / t1) * w;
			if (pen) {
				g.lineTo(x, y(v));
			} else {
				g.moveTo(x, y(v));
				pen = true;
			}
			points.push([x, y(v), v]);
		});
		g.stroke();
		marks();
		const last = points.at(-1);
		if (last) {
			g.fillStyle = token("pale");
			g.beginPath();
			g.arc(last[0], last[1], 3.5, 0, Math.PI * 2);
			g.fill();
			const words = `${ms(last[2])} behind`;
			g.font = `11px ${token("mono")}`;
			const since = last[0] - 6 - g.measureText(words).width - 6;
			const high = Math.min(...points.filter((p) => p[0] >= since).map((p) => p[1]));
			g.textAlign = "right";
			g.textBaseline = "bottom";
			halo(g, words, last[0] - 6, Math.max(13, high - 5), token("pale"));
		}
		timeAxis(g, 0, hh - 18, w, 0, t1);
	});
	hover(lagCanvas, (fx) => {
		if (!queue) {
			return null;
		}
		const t = Math.min(queue.ticks - 1, Math.floor((fx * t1) / TICK_MS));
		const v = lag()[t];
		return [
			tipLine(seconds(t * TICK_MS), "into the call"),
			v === undefined ? h("div", {}, "silence") : tipLine(ms(v), "behind the speaker"),
		];
	});
	const buttons = $$("button", root);
	playButton(buttons[0], () => ({
		tracks: [source],
		onTime: (now) => sentCursor.at(now / t1),
		onEnd: () => sentCursor.at(undefined),
	}));
	playButton(buttons[1], () => ({
		tracks: [queue.out],
		onTime: (now) => outCursor.at(now / t1),
		onEnd: () => outCursor.at(undefined),
	}));
	return {
		update() {
			const playback = playQueue(source, state.arrivals);
			queue = { ...playback, phrases: heard(PHRASES, playback.position) };
			t1 = Math.max(queue.ticks * TICK_MS, (source.length / RATE) * 1000) + 100;
			const values = lag().filter((v) => v !== undefined);
			$("[data-out=silence]", root).textContent = ms(queue.silentMs);
			$("[data-out=start]", root).textContent = ms(values[0] ?? 0);
			$("[data-out=worst]", root).textContent = ms(Math.max(0, ...values));
			$("[data-out=end]", root).textContent = ms(values.at(-1) ?? 0);
			$("[data-out=dropped]", root).textContent = String(queue.dropped);
			paintSent();
			paintOut();
			paintLag();
		},
	};
}

function fixedFigure(root: HTMLElement, state: ProblemState, source: Float32Array) {
	const [histogramCanvas, outCanvas] = $$("canvas", root);
	const outCursor = cursor(outCanvas.parentElement ?? root);
	const slider = $<HTMLInputElement>("input[type=range]", root);
	const BIN = 10;
	let fixed: ReturnType<typeof playFixed> & Player;
	let t1 = 1;
	const lateness = () => state.arrivals.filter(received).map((a) => a.arrival - a.sent - state.minTransit);
	const max = Number(slider.max) + 50;
	const paintHistogram = painter(histogramCanvas, ({ g, w, h: hh }) => {
		const late = lateness();
		const bins = new Array<number>(Math.ceil(max / BIN)).fill(0);
		for (const v of late) {
			bins[Math.min(bins.length - 1, Math.floor(v / BIN))]++;
		}
		const tallest = Math.max(...bins);
		const base = hh - 22;
		const x = (v: number) => (v / max) * w;
		const y = (n: number) => base - Math.sqrt(n / tallest) * (base - 26);
		const threshold = fixed.thresholdMs;
		bins.forEach((n, i) => {
			if (n === 0) {
				return;
			}
			g.fillStyle = i * BIN >= threshold ? token("op-expand") : token("lavender");
			g.beginPath();
			g.roundRect(x(i * BIN) + 1, y(n), Math.max(1, x(BIN) - 2), base - y(n), [3, 3, 0, 0]);
			g.fill();
		});
		g.fillStyle = token("pale");
		g.fillRect(Math.round(x(threshold)), 14, 2, base - 14);
		g.font = `12px ${token("sans")}`;
		g.textBaseline = "top";
		const right = x(threshold) < w - 170;
		g.textAlign = right ? "left" : "right";
		g.fillText(`wait ${ms(state.delay)}`, x(threshold) + (right ? 7 : -5), 2);
		g.fillStyle = token("muted");
		g.fillText(right ? "too late →" : "← in time", x(threshold) + (right ? 7 : -5), 18);
		if (right && x(threshold) > 70) {
			g.textAlign = "right";
			g.fillText("← in time", x(threshold) - 5, 18);
		}
		if (w > 540) {
			const corner = x(threshold) < w / 2;
			g.textAlign = corner ? "right" : "left";
			halo(g, "delay above the fastest packet →", corner ? w - 2 : 2, 2, token("muted"));
		}
		timeAxis(g, 0, base, w, 0, max, { unit: "ms" });
	});
	hover(histogramCanvas, (fx) => {
		const from = Math.floor((fx * max) / BIN) * BIN;
		const n = lateness().filter((v) => v >= from && v < from + BIN).length;
		return [
			tipLine(String(n), n === 1 ? "packet" : "packets"),
			h("div", {}, `${from} to ${from + BIN} ms later than the fastest`),
		];
	});
	const paintOut = painter(outCanvas, (c) => {
		if (!fixed) {
			return;
		}
		const { g, w, h: hh } = c;
		for (const hole of fixed.holes) {
			g.fillStyle = hole.lost ? `${token("op-normal")}70` : `${token("op-expand")}8c`;
			const from = ((fixed.startMs + hole.seq * PACKET_MS) / t1) * w;
			g.fillRect(from, TOP, Math.max(1.5, (PACKET_MS / t1) * w), hh - TOP);
		}
		drawOutput(c, { out: fixed.out, phrases: fixed.phrases }, t1, token("lavender"));
	});
	playButton($<HTMLButtonElement>("button[data-play]", root), () => ({
		tracks: [fixed.out],
		onTime: (now) => outCursor.at(now / t1),
		onEnd: () => outCursor.at(undefined),
	}));
	const shortest = () => Math.ceil(Math.max(...lateness()) / Number(slider.step)) * Number(slider.step);
	const useShortest = $<HTMLButtonElement>("[data-do=shortest]", root);
	const update = () => {
		stopAll();
		state.delay = Number(slider.value);
		const playback = playFixed(source, state.arrivals, state.delay);
		fixed = { ...playback, phrases: heard(PHRASES, playback.position) };
		t1 = fixed.ticks * TICK_MS + 100;
		const there = state.arrivals.length - fixed.lost;
		const extra = state.delay - shortest();
		useShortest.disabled = extra === 0;
		const verdict =
			extra > 0
				? `You could play the same audio ${ms(extra)} sooner.`
				: extra < 0
					? `Another ${ms(-extra)} would save every late packet.`
					: fixed.lost
						? "Everything that arrived plays. Waiting longer won't bring back the missing packets."
						: "Every packet plays. One step to the left and some audio goes missing.";
		$("[data-out=verdict]", root).textContent = verdict;
		$("[data-out=delay]", root).textContent = ms(state.delay);
		$("[data-out=late]", root).textContent = `${fixed.late} of ${there}`;
		$("[data-out=lost]", root).textContent = String(fixed.lost);
		$("[data-out=gaps]", root).textContent = ms((fixed.late + fixed.lost) * PACKET_MS);
		$("[data-out=total]", root).textContent = ms(fixed.startMs);
		outCanvas.setAttribute(
			"aria-label",
			`The waveform a fixed buffer played, with a hole for every late or lost packet. ${verdict}`,
		);
		paintHistogram();
		paintOut();
	};
	slider.addEventListener("input", update);
	useShortest.addEventListener("click", () => {
		slider.value = String(shortest());
		update();
	});
	return { update };
}
