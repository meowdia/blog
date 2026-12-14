// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import {
	type NetEqRun,
	network,
	PACKET_MS,
	packetize,
	playNetEq,
	RATE,
	type StretchKind,
	stretch,
	TICK_MS,
	TICK_SAMPLES,
} from "./sim.ts";
import {
	$,
	$$,
	cursor,
	h,
	halo,
	hover,
	ms,
	opColor,
	type PlaybackHandle,
	painter,
	play,
	playButton,
	reserve,
	seconds,
	steady,
	stopAll,
	timeAxis,
	tipLine,
	token,
	wave,
} from "./ui.ts";

export function conceal(root: HTMLElement, source: Float32Array) {
	const packets = packetize(source);
	const [lostSlider, whereSlider] = $$<HTMLInputElement>("input[type=range]", root);
	const most = Number(lostSlider.max);
	steady($("[data-out=lost]", root), [`${most}, or ${ms(most * PACKET_MS)}`]);
	const [sentCanvas, outCanvas] = $$("canvas", root);
	const cursors = $$(".plot", root).map(cursor);
	let run: NetEqRun;
	let silent: NetEqRun;
	let from = 0;
	let to = 1;
	let gap: [number, number] = [0, 0];
	const at = (t: number) => (run.timestamps[t] / RATE) * 1000;

	const paintSent = painter(sentCanvas, ({ g, w, h: hh }) => {
		const x = (t: number) => ((t - from) / (to - from)) * w;
		g.fillStyle = `${token("lost")}2c`;
		g.fillRect(x(gap[0]), 0, x(gap[1]) - x(gap[0]), hh - 18);
		wave(g, source, (from * RATE) / 1000, (to * RATE) / 1000, 0, 0, w, hh - 18, token("op-normal"));
		g.strokeStyle = token("lost");
		g.lineWidth = 1;
		for (let t = gap[0]; t <= gap[1]; t += PACKET_MS) {
			g.beginPath();
			g.moveTo(Math.round(x(t)) + 0.5, 0);
			g.lineTo(Math.round(x(t)) + 0.5, hh - 18);
			g.stroke();
		}
		g.font = `12px ${token("sans")}`;
		g.textBaseline = "top";
		g.textAlign = "center";
		const n = (gap[1] - gap[0]) / PACKET_MS;
		halo(g, `✕ ${n === 1 ? "1 packet" : `${n} packets`} lost`, (x(gap[0]) + x(gap[1])) / 2, 3, token("pale"));
		timeAxis(g, 0, hh - 18, w, from, to);
	});
	const paintOut = painter(outCanvas, ({ g, w, h: hh }) => {
		if (!run) {
			return;
		}
		const x = (t: number) => ((t - from) / (to - from)) * w;
		const height = hh - 18;
		wave(g, source, (from * RATE) / 1000, (to * RATE) / 1000, 0, 0, w, height, `${token("op-normal")}59`);
		let previousLabel = "";
		for (let t = run.firstTick; t < run.ticks; t++) {
			const start = at(t);
			if (start + TICK_MS < from || start > to) {
				continue;
			}
			const op = run.ops[t];
			const made = op === "expand" || op === "merge";
			if (made) {
				g.fillStyle = `${opColor(op)}26`;
				g.fillRect(x(start), 0, x(start + TICK_MS) - x(start) + 0.5, height);
				if (previousLabel !== op) {
					previousLabel = op;
					g.fillStyle = token("pale");
					g.font = `12px ${token("sans")}`;
					g.textBaseline = "top";
					g.textAlign = "left";
					g.fillText(op === "expand" ? "filled in" : "blended", x(start) + 3, op === "expand" ? 3 : 18);
				}
			}
			const px = x(start);
			const pw = x(start + TICK_MS) - px;
			wave(
				g,
				run.out,
				t * TICK_SAMPLES,
				(t + 1) * TICK_SAMPLES,
				px,
				0,
				pw,
				height,
				made ? opColor(op) : token("lavender"),
			);
		}
		timeAxis(g, 0, hh - 18, w, from, to);
	});
	hover(outCanvas, (fx) => {
		if (!run) {
			return null;
		}
		const time = from + fx * (to - from);
		for (let t = run.firstTick; t < run.ticks; t++) {
			if (at(t) <= time && time < at(t) + TICK_MS) {
				const words: Record<string, string> = {
					expand: "Expand continues the last sound.",
					merge: "Merge fades the decoded voice back in.",
					normal: "Normal plays the decoded audio.",
				};
				return [tipLine(seconds(time), "in the clip"), h("div", {}, words[run.ops[t]] ?? run.ops[t])];
			}
		}
		return null;
	});

	const update = () => {
		stopAll();
		const lost = Number(lostSlider.value);
		const start = Math.round(Number(whereSlider.value) / PACKET_MS) * PACKET_MS;
		gap = [start, start + lost * PACKET_MS];
		const arrivals = network(packets.length, { base: 20, jitter: 0, outages: [gap] }, 1);
		run = playNetEq(source, arrivals, { packets });
		silent = playNetEq(source, arrivals, { packets, silentPlc: true });
		const pad = Math.max(140, lost * PACKET_MS * 0.7);
		from = Math.max(0, gap[0] - pad);
		to = Math.min((source.length / RATE) * 1000, gap[1] + pad * 1.3);
		const count = (op: string) => run.ops.filter((o) => o === op).length * TICK_MS;
		$("[data-out=lost]", root).textContent = `${lost}, or ${ms(lost * PACKET_MS)}`;
		$("[data-out=expand]", root).textContent = ms(count("expand"));
		$("[data-out=merge]", root).textContent = ms(count("merge"));
		paintSent();
		paintOut();
	};
	lostSlider.addEventListener("input", update);
	whereSlider.addEventListener("input", update);
	whereSlider.max = String(Math.floor((source.length / RATE) * 1000) - 700);

	const excerpt = (result: NetEqRun) => {
		const first = Math.max(
			0,
			result.timestamps.findIndex((ts) => (ts / RATE) * 1000 >= gap[0] - 700),
		);
		const last = result.timestamps.findIndex((ts) => (ts / RATE) * 1000 >= gap[1] + 700);
		return [first, last < 0 ? result.ticks : last];
	};
	const listen = (button: HTMLButtonElement, result: () => NetEqRun, plot: ReturnType<typeof cursor>) =>
		playButton(button, () => {
			const [a, b] = excerpt(result());
			const first = at(a);
			return {
				tracks: [result().out.subarray(a * TICK_SAMPLES, b * TICK_SAMPLES)],
				onTime: (now) => plot.at((first + now - from) / (to - from)),
				onEnd: () => plot.at(undefined),
			};
		});
	const buttons = $$("button", root);
	listen(buttons[0], () => run, cursors[1]);
	listen(buttons[1], () => silent, cursors[1]);
	update();
}

const WINDOW_MS = 30;
const WINDOW = (WINDOW_MS * RATE) / 1000;
const HALF = WINDOW / 2;

export function stretching(root: HTMLElement, source: Float32Array) {
	const pcm = Int16Array.from(source, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
	const total = (source.length / RATE) * 1000;
	const [overview, detail] = $$("canvas", root);
	reserve($("[data-out=verdict]", root), [
		"Correlation 0.93, over the 0.90 bar, so NetEq played one period twice.",
		"Quiet enough to count as background, so NetEq played one period twice without checking the match.",
	]);
	let kind: StretchKind = "accelerate";
	let start = 0;
	let position = 0;
	let playback: PlaybackHandle | undefined;
	let active: HTMLButtonElement | undefined;
	let dragging = false;
	let found: ReturnType<typeof stretch>;
	const maps: Partial<Record<StretchKind, ReturnType<typeof stretch>["returnCode"][]>> = {};
	const map = () => {
		const mode = kind;
		maps[mode] ??= Array.from({ length: Math.floor((source.length - WINDOW) / TICK_SAMPLES) + 1 }, (_, t) => {
			const r = stretch(mode, pcm.subarray(t * TICK_SAMPLES, t * TICK_SAMPLES + WINDOW));
			return r.returnCode;
		});
		return maps[mode];
	};
	const color = () => opColor(kind);

	const paintOverview = painter(overview, ({ g, w, h: hh }) => {
		const height = hh - 18 - 14;
		wave(g, source, 0, source.length, 0, 0, w, height, token("op-normal"));
		const codes = map();
		const width = Math.max(1, (TICK_MS / total) * w);
		codes.forEach((code, t) => {
			if (code === "success" || code === "successLowEnergy") {
				g.fillStyle = code === "success" ? color() : `${color()}66`;
				g.fillRect((t * TICK_MS * w) / total, height + 3, width + 0.5, 9);
			}
		});
		const x = (start / total) * w;
		g.fillStyle = token("pale");
		g.fillRect(Math.round(x), 0, Math.max(2, (WINDOW_MS / total) * w), height + 14);
		timeAxis(g, 0, hh - 18, w, 0, total);
	});
	const inspect = (time: number) => {
		const next = Math.max(0, Math.min(total - WINDOW_MS, time));
		if (next === start) return;
		start = next;
		update();
	};
	const seek = (time: number) => {
		inspect(time);
		position = start;
		playback?.seek(active === stretchedButton ? comparison.toOutput(position) : position);
	};
	overview.addEventListener("pointerdown", (event) => {
		if (!event.isPrimary || event.button !== 0) return;
		overview.setPointerCapture(event.pointerId);
		dragging = true;
	});
	overview.addEventListener("lostpointercapture", () => {
		dragging = false;
	});
	overview.addEventListener("keydown", (event) => {
		const step = playback ? 500 : 5;
		if (event.key === "ArrowLeft") seek(start - step);
		else if (event.key === "ArrowRight") seek(start + step);
		else if (event.key === "Home") seek(0);
		else if (event.key === "End") seek(total);
		else if (event.key === " ") {
			if (!event.repeat) toggle(active ?? buttons[0]);
		} else return;
		event.preventDefault();
	});
	hover(overview, (fx) => {
		const time = Math.max(0, Math.min(total, fx * total));
		const windowStart = Math.round((time - WINDOW_MS / 2) / 5) * 5;
		if (dragging) seek(windowStart);
		else if (!playback) inspect(windowStart);
		if (playback) return tipLine(seconds(time), "click or drag to seek");
		const words = {
			success: "would stretch here",
			successLowEnergy: "quiet enough to stretch without a pitch match",
			noStretch: "would leave this alone",
			error: "",
		};
		return tipLine(seconds(start), words[found.returnCode]);
	});

	const paintDetail = painter(detail, ({ g, w, h: hh }) => {
		if (!found || !("period" in found)) {
			return;
		}
		const out = found.output;
		const span = Math.max(WINDOW, out.length);
		const x = (i: number) => (i / span) * w;
		const row = (hh - 36) / 2;
		const period = found.period;
		const stretched = found.returnCode === "success" || found.returnCode === "successLowEnergy";
		g.font = `12px ${token("sans")}`;
		g.textBaseline = "top";
		const input = Float32Array.from(found.input, (v) => v / 32768);
		g.fillStyle = `${token("op-normal")}2b`;
		g.fillRect(x(HALF - period), 16, x(period), row - 20);
		g.fillStyle = `${color()}30`;
		g.fillRect(x(HALF), 16, x(period), row - 20);
		wave(g, input, 0, input.length, 0, 16, x(input.length), row - 20, token("lavender"), 1.6);
		g.textAlign = "left";
		halo(g, "30 ms going in", 2, 0, token("muted"));
		g.textAlign = "right";
		halo(g, "one pitch period", x(HALF) - 5, row - 2, token("muted"));
		g.textAlign = "left";
		halo(g, "the next one", x(HALF) + 5, row - 2, token("muted"));
		g.fillStyle = token("axis");
		g.fillRect(Math.round(x(HALF)), 12, 1, row - 14);
		const y = row + 18;
		const output = Float32Array.from(out, (v) => v / 32768);
		if (stretched) {
			g.fillStyle = `${color()}30`;
			const blendFrom = kind === "accelerate" ? HALF - period : HALF;
			g.fillRect(x(blendFrom), y + 16, x(period), row - 20);
		}
		wave(
			g,
			output,
			0,
			output.length,
			0,
			y + 16,
			x(output.length),
			row - 20,
			stretched ? token("pale") : token("op-normal"),
			1.6,
		);
		g.textAlign = "left";
		const change = ms((period / RATE) * 1000);
		halo(
			g,
			stretched ? `${ms((out.length / RATE) * 1000)} coming out` : "30 ms coming out, unchanged",
			2,
			y,
			token("muted"),
		);
		if (stretched) {
			const words = kind === "accelerate" ? "the two, faded into one" : "the first one again, fading into the second";
			const half = g.measureText(words).width / 2 + 2;
			const blendMid = kind === "accelerate" ? HALF - period / 2 : HALF + period / 2;
			g.textAlign = "center";
			halo(g, words, Math.min(w - half, Math.max(half, x(blendMid))), y + row - 2, token("muted"));
			g.textAlign = "right";
			halo(g, kind === "accelerate" ? `${change} shorter` : `${change} longer`, w - 2, y, token("pale"));
		}
		overview.setAttribute("aria-valuenow", String(start / 1000));
		overview.setAttribute("aria-valuetext", seconds(start));
		const periodMs = (found.period / RATE) * 1000;
		const verdict = $("[data-out=verdict]", root);
		const verb = kind === "accelerate" ? "cut one period" : "played one period twice";
		if (!found.activeSpeech) {
			verdict.textContent = `Quiet enough to count as background, so NetEq ${verb} without checking the match.`;
		} else if (found.returnCode === "success") {
			verdict.textContent = `Correlation ${found.alike.toFixed(2)}, over the 0.90 bar, so NetEq ${verb}.`;
		} else {
			verdict.textContent = `Correlation ${found.alike.toFixed(2)}, under the 0.90 bar, so these 30 ms play as they are.`;
		}
		$("[data-out=period]", root).textContent = `${periodMs.toFixed(1)} ms`;
		$("[data-out=pitch]", root).textContent = found.activeSpeech ? `${Math.round(1000 / periodMs)} Hz` : "none";
		$("[data-out=alike]", root).textContent = found.activeSpeech ? found.alike.toFixed(2) : "not checked";
	});

	const update = () => {
		const from = Math.round((start * RATE) / 1000);
		found = stretch(kind, pcm.subarray(from, from + WINDOW));
		paintOverview();
		paintDetail();
	};

	const prepareComparison = () => {
		const pieces = [];
		const tail = pcm.length % WINDOW;
		let length = tail;
		for (let i = 0; i + WINDOW <= pcm.length; i += WINDOW) {
			const { output } = stretch(kind, pcm.subarray(i, i + WINDOW));
			pieces.push(output);
			length += output.length;
		}
		const out = new Float32Array(length);
		const offsets = [0];
		let at = 0;
		for (const piece of pieces) {
			for (let i = 0; i < piece.length; i++) {
				out[at + i] = piece[i] / 32768;
			}
			at += piece.length;
			offsets.push((at / RATE) * 1000);
		}
		out.set(source.subarray(pcm.length - tail), at);
		const durationMs = (length / RATE) * 1000;
		const playbackRate = source.length / length;
		$("[data-out=length]", root).textContent =
			`Original ${seconds(total)} · Both edits ${seconds(durationMs)} (${playbackRate.toFixed(2)}×)`;
		const codes = map();
		const ok = codes.filter((c) => c === "success" || c === "successLowEnergy").length;
		$("[data-out=share]", root).textContent = `${Math.round((ok / codes.length) * 100)}%`;
		const toOutput = (time: number) => {
			const i = Math.floor(time / WINDOW_MS);
			const offset = time - i * WINDOW_MS;
			const span = i + 1 < offsets.length ? offsets[i + 1] - offsets[i] : WINDOW_MS;
			return offsets[i] + (offset * span) / WINDOW_MS;
		};
		const toInput = (time: number) => {
			const end = offsets.findIndex((offset) => offset > time);
			if (end === -1) return total - (durationMs - time);
			const from = offsets[end - 1];
			return (end - 1 + (time - from) / (offsets[end] - from)) * WINDOW_MS;
		};
		return { out, playbackRate, toOutput, toInput };
	};
	let comparison = prepareComparison();
	for (const button of $$("[data-kind]", root)) {
		button.addEventListener("click", () => {
			const selected = button.dataset.kind;
			if (selected !== "accelerate" && selected !== "preemptiveExpand") return;
			kind = selected;
			for (const b of $$("[data-kind]", root)) {
				b.setAttribute("aria-pressed", String(b === button));
			}
			stopAll();
			comparison = prepareComparison();
			update();
		});
	}

	const buttons = $$<HTMLButtonElement>("button.listen", root);
	const [, speedButton, stretchedButton] = buttons;
	const labels = buttons.map((button) => button.textContent);
	const showControls = () => {
		buttons.forEach((button, i) => {
			const action = button === active ? (playback ? "pause" : "resume") : "play";
			button.textContent = button === active ? action : labels[i];
			button.setAttribute("aria-label", `${action} ${labels[i]}`);
		});
	};
	const toggle = (button: HTMLButtonElement) => {
		const pause = playback && active === button;
		playback?.stop();
		if (pause) return;
		active = button;
		const stretched = button === stretchedButton;
		const track = stretched ? comparison.out : source;
		const inputTime = (now: number) => (stretched ? comparison.toInput(now) : now);
		playback = play([track], {
			fromMs: stretched ? comparison.toOutput(position) : position,
			playbackRate: button === speedButton ? comparison.playbackRate : 1,
			onTime(now) {
				if (!dragging) inspect(Math.floor(inputTime(now) / WINDOW_MS) * WINDOW_MS);
			},
			onEnd(now) {
				playback = undefined;
				if (now >= (track.length / RATE) * 1000) {
					active = undefined;
					position = 0;
				} else {
					position = inputTime(now);
				}
				showControls();
			},
		});
		showControls();
	};
	for (const button of buttons) {
		steady(button, ["pause", "resume"]);
		button.addEventListener("click", () => toggle(button));
	}
	showControls();
	overview.setAttribute("aria-valuemax", String((total - WINDOW_MS) / 1000));

	for (const link of $$<HTMLAnchorElement>('a[href^="#stretch-"]', root)) {
		const button = $<HTMLButtonElement>(link.hash, root);
		link.addEventListener("click", (event) => {
			if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			button.click();
			button.scrollIntoView({ block: "nearest" });
		});
	}

	const codes = map();
	let best = 0;
	let energy = 0;
	codes.forEach((code, t) => {
		if (code !== "success") {
			return;
		}
		let e = 0;
		for (let i = t * TICK_SAMPLES; i < t * TICK_SAMPLES + WINDOW; i += 4) {
			e += source[i] * source[i];
		}
		if (e > energy) {
			energy = e;
			best = t;
		}
	});
	start = best * TICK_MS;
	update();
}
