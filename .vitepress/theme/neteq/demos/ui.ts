// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { RATE, TICK_MS } from "./sim.ts";

type Tag = keyof HTMLElementTagNameMap;
export function $<K extends Tag>(selector: K, root?: ParentNode): HTMLElementTagNameMap[K];
export function $<E extends HTMLElement = HTMLElement>(selector: string, root?: ParentNode): E;
export function $(selector: string, root: ParentNode = document) {
	const element = root.querySelector<HTMLElement>(selector);
	if (!element) throw new Error(`Missing figure element: ${selector}`);
	return element;
}
export function $$<K extends Tag>(selector: K, root?: ParentNode): HTMLElementTagNameMap[K][];
export function $$<E extends HTMLElement = HTMLElement>(selector: string, root?: ParentNode): E[];
export function $$(selector: string, root: ParentNode = document) {
	return [...root.querySelectorAll<HTMLElement>(selector)];
}
type Child = Node | string | number | boolean | null | undefined;
type Props = Record<string, string | boolean | number | EventListener>;
export interface Phrase {
	from: number;
	to: number;
	text: string;
}
export interface PlaybackHandle {
	stop(): void;
	seek(ms: number): void;
	mix(values: number[]): void;
}
interface PlaybackOptions {
	fromMs?: number;
	playbackRate?: number;
	onTime?: (ms: number) => void;
	onEnd?: (ms: number) => void;
	gains?: number[];
}
export type CanvasFrame = ReturnType<typeof fit>;

export function h<K extends Tag>(tag: K, props: Props = {}, ...children: (Child | Child[])[]) {
	const element = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (key === "class") {
			element.className = String(value);
		} else if (key === "style") {
			element.style.cssText = String(value);
		} else if (key.startsWith("on") && typeof value === "function") {
			element.addEventListener(key.slice(2), value);
		} else if (key in element && key !== "list") {
			Reflect.set(element, key, value);
		} else {
			element.setAttribute(key, String(value));
		}
	}
	element.append(
		...children
			.flat()
			.filter((c) => c !== null && c !== undefined && c !== false)
			.map((c) => (c instanceof Node ? c : String(c))),
	);
	return element;
}

const tokens = new Map<string, string>();
const paints = new WeakMap<Element, () => void>();
let sizes: ResizeObserver;

export function mountCanvasTools(figure: HTMLElement) {
	const styles = getComputedStyle(figure);
	for (const property of styles) {
		if (property.startsWith("--")) {
			tokens.set(property.slice(2), styles.getPropertyValue(property).trim());
		}
	}
	sizes = new ResizeObserver((entries) => {
		for (const { target } of entries) {
			paints.get(target)?.();
		}
	});
	return () => {
		sizes.disconnect();
		tokens.clear();
		stopAll();
		if (context) {
			void context.close();
			context = undefined;
		}
	};
}

export const token = (name: string) => tokens.get(name) ?? "";

export const OPS = [
	{ key: "expand", name: "Expand", gloss: "conceal" },
	{ key: "merge", name: "Merge", gloss: "blend back" },
	{ key: "accelerate", name: "Accelerate", gloss: "play faster" },
	{ key: "preemptiveExpand", name: "PreemptiveExpand", gloss: "play slower" },
	{ key: "cng", name: "Comfort noise", gloss: "sender is silent" },
];
export const opKey = (op: string) => (op === "codecPlc" ? "expand" : op === "codecInternalCng" ? "cng" : op);
export const opColor = (op: string) => token(`op-${opKey(op)}`) || token("op-normal");

export function fit(canvas: HTMLCanvasElement) {
	const ratio = window.devicePixelRatio || 1;
	const w = canvas.clientWidth;
	const hh = canvas.clientHeight;
	if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(hh * ratio)) {
		canvas.width = Math.round(w * ratio);
		canvas.height = Math.round(hh * ratio);
	}
	const g = canvas.getContext("2d");
	if (!g) throw new Error("Canvas 2D context unavailable");
	g.setTransform(ratio, 0, 0, ratio, 0, 0);
	g.clearRect(0, 0, w, hh);
	return { g, w, h: hh };
}

export function painter(canvas: HTMLCanvasElement, draw: (frame: CanvasFrame) => void) {
	let queued = false;
	const paint = () => {
		queued = false;
		if (canvas.isConnected && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
			draw(fit(canvas));
		}
	};
	const request = () => {
		if (!queued) {
			queued = true;
			requestAnimationFrame(paint);
		}
	};
	paints.set(canvas, request);
	sizes.observe(canvas);
	return request;
}

export function wave(
	g: CanvasRenderingContext2D,
	samples: ArrayLike<number>,
	from: number,
	to: number,
	x: number,
	y: number,
	w: number,
	hh: number,
	color: string,
	gain = 1,
) {
	const span = to - from;
	const mid = y + hh / 2;
	const scale = (hh / 2) * 0.94 * gain;
	g.fillStyle = color;
	g.strokeStyle = color;
	if (span <= w * 6) {
		g.lineWidth = 1.4;
		g.lineJoin = "round";
		g.beginPath();
		for (let i = 0; i <= span; i++) {
			const px = x + (i / span) * w;
			const py = mid - (samples[from + i] ?? 0) * scale;
			if (i === 0) {
				g.moveTo(px, py);
			} else {
				g.lineTo(px, py);
			}
		}
		g.stroke();
		return;
	}
	for (let px = 0; px < w; px++) {
		const a = Math.max(0, Math.floor(from + (px / w) * span));
		const b = Math.min(samples.length, Math.floor(from + ((px + 1) / w) * span));
		let lo = 0;
		let hi = 0;
		for (let i = a; i < b; i++) {
			const v = samples[i];
			if (v < lo) {
				lo = v;
			} else if (v > hi) {
				hi = v;
			}
		}
		g.fillRect(x + px, mid - hi * scale, 1, Math.max(1, (hi - lo) * scale));
	}
}

export function halo(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
	g.lineJoin = "round";
	g.lineWidth = 4;
	g.strokeStyle = token("surface");
	g.strokeText(text, x, y);
	g.fillStyle = color;
	g.fillText(text, x, y);
}

export function packetBox(
	g: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	hh: number,
	label: string | number,
	{ fill = "", stroke = "", ink = token("surface"), dash = false, font = 11 } = {},
) {
	g.beginPath();
	g.roundRect(x, y, w, hh, Math.min(5, hh / 3));
	if (fill) {
		g.fillStyle = fill;
		g.fill();
	}
	if (stroke) {
		g.setLineDash(dash ? [3, 3] : []);
		g.lineWidth = 1.5;
		g.strokeStyle = stroke;
		g.stroke();
		g.setLineDash([]);
	}
	const text = String(label);
	g.font = `600 ${font}px ${token("mono")}`;
	if (text && g.measureText(text).width <= w - 2) {
		g.fillStyle = ink;
		g.textAlign = "center";
		g.textBaseline = "middle";
		g.fillText(text, x + w / 2, y + hh / 2 + 0.5);
	}
}

export function arrow(
	g: CanvasRenderingContext2D,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	color: string,
	{ width = 1.2, dash = false, head = 5 } = {},
) {
	const angle = Math.atan2(y1 - y0, x1 - x0);
	g.strokeStyle = color;
	g.fillStyle = color;
	g.lineWidth = width;
	g.setLineDash(dash ? [3, 3] : []);
	g.beginPath();
	g.moveTo(x0, y0);
	g.lineTo(x1, y1);
	g.stroke();
	g.setLineDash([]);
	if (head > 0) {
		g.beginPath();
		g.moveTo(x1, y1);
		g.lineTo(x1 - head * Math.cos(angle - 0.45), y1 - head * Math.sin(angle - 0.45));
		g.lineTo(x1 - head * Math.cos(angle + 0.45), y1 - head * Math.sin(angle + 0.45));
		g.closePath();
		g.fill();
	}
}

export function cross(g: CanvasRenderingContext2D, x: number, y: number, color: string, size = 4) {
	g.strokeStyle = color;
	g.lineWidth = 1.6;
	g.beginPath();
	g.moveTo(x - size, y - size);
	g.lineTo(x + size, y + size);
	g.moveTo(x + size, y - size);
	g.lineTo(x - size, y + size);
	g.stroke();
}

export function valueLines(g: CanvasRenderingContext2D, w: number, y: (value: number) => number, values: number[]) {
	g.fillStyle = token("grid");
	for (const v of values) {
		g.fillRect(0, Math.round(y(v)), w, 1);
	}
	return () => {
		g.font = `11px ${token("mono")}`;
		g.textBaseline = "bottom";
		g.textAlign = "left";
		for (const v of values) {
			if (v > 0) {
				halo(g, `${v} ms`, 2, y(v) - 2, token("faint"));
			}
		}
	};
}

export function histogram(
	{ g, w, h: hh }: CanvasFrame,
	shares: ArrayLike<number>,
	{
		buckets,
		bucketMs,
		targetMs,
		cover,
		landed,
		words = "",
	}: { buckets: number; bucketMs: number; targetMs: number; cover: number; landed?: number; words?: string },
) {
	const base = hh - 38;
	const top = 8;
	const width = w / buckets;
	const chosen = targetMs / bucketMs - 1;
	const y = (share: number) => base - share * (base - top);
	let any = false;
	for (let i = 0; i < buckets; i++) {
		const share = shares[i] ?? 0;
		if (share > 0) {
			any = true;
			g.fillStyle = i > chosen ? token("op-expand") : token("lavender");
			g.beginPath();
			g.roundRect(i * width + 2, Math.min(base - 2, y(share)), width - 4, Math.max(2, base - y(share)), [3, 3, 0, 0]);
			g.fill();
		}
	}
	const px = Math.min(w - 1, (chosen + 1) * width);
	if (any) {
		g.strokeStyle = token("muted");
		g.setLineDash([4, 4]);
		g.lineWidth = 1;
		g.beginPath();
		g.moveTo(0, Math.round(y(cover)) + 0.5);
		g.lineTo(w, Math.round(y(cover)) + 0.5);
		g.stroke();
		g.setLineDash([]);
		g.strokeStyle = token("pale");
		g.lineWidth = 2;
		g.lineJoin = "round";
		g.beginPath();
		g.moveTo(0, base);
		let total = 0;
		for (let i = 0; i < buckets; i++) {
			g.lineTo((i + 1) * width, y(total));
			total = Math.min(1, total + (shares[i] ?? 0));
			g.lineTo((i + 1) * width, y(total));
		}
		g.stroke();
		const percent = Math.round(cover * 100);
		const rule =
			w < 420
				? `target: where the total reaches ${percent}%`
				: `the target goes where the running total reaches ${percent}%`;
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "top";
		const room = g.measureText(rule).width + 12;
		g.textAlign = w - px > room ? "right" : "left";
		halo(
			g,
			w - px > room || px > room ? rule : `${percent}%`,
			g.textAlign === "right" ? w - 2 : 2,
			y(cover) + 4,
			token("muted"),
		);
	}
	g.fillStyle = token("pale");
	g.fillRect(Math.round(px) - 1, top, 2, base - top);
	g.font = `600 12px ${token("sans")}`;
	g.textBaseline = "middle";
	const leftSide = px > w - 110;
	g.textAlign = leftSide ? "right" : "left";
	halo(g, `target ${Math.round(targetMs)} ms`, px + (leftSide ? -6 : 6), (top + base) / 2 + 16, token("pale"));
	g.fillStyle = token("axis");
	g.fillRect(0, base, w, 1);
	g.font = `11px ${token("mono")}`;
	g.textBaseline = "top";
	for (let i = 0; i <= buckets; i++) {
		g.fillStyle = token("axis");
		g.fillRect(Math.min(w - 1, Math.round(i * width)), base, 1, 4);
		g.fillStyle = token("faint");
		g.textAlign = i === 0 ? "left" : i === buckets ? "right" : "center";
		if (width > 44 || i % 2 === 0) {
			g.fillText(i === buckets ? `${i * bucketMs} ms` : String(i * bucketMs), i * width, base + 6);
		}
	}
	if (landed !== undefined && words) {
		const middle = Math.min(buckets - 1, landed) * width + width / 2;
		g.fillStyle = token("pale");
		g.beginPath();
		g.moveTo(middle - 5, base + 30);
		g.lineTo(middle + 5, base + 30);
		g.lineTo(middle, base + 22);
		g.fill();
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "middle";
		g.textAlign = middle > w - g.measureText(words).width - 14 ? "right" : "left";
		g.fillText(words, middle + (g.textAlign === "left" ? 9 : -9), base + 27);
	}
	return any;
}

export function steps(top: number, step: number) {
	const values = [];
	for (let v = 0; v <= top; v += step) {
		values.push(v);
	}
	return values;
}

export function timeAxis(
	g: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	t0: number,
	t1: number,
	{ unit = "s" } = {},
) {
	const span = t1 - t0;
	const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000];
	const step = steps.find((s) => span / s <= Math.max(3, w / 90)) ?? 60000;
	g.fillStyle = token("faint");
	g.strokeStyle = token("axis");
	g.lineWidth = 1;
	g.font = `11px ${token("mono")}`;
	g.textBaseline = "top";
	g.textAlign = "left";
	g.beginPath();
	g.moveTo(x, y + 0.5);
	g.lineTo(x + w, y + 0.5);
	g.stroke();
	for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
		const px = x + ((t - t0) / span) * w;
		g.fillRect(Math.round(px), y, 1, 4);
		const label = unit === "ms" || step < 1000 ? `${t} ms` : `${t / 1000} s`;
		if (px + 4 + g.measureText(label).width < x + w) {
			g.fillText(label, px + 4, y + 5);
		}
	}
}

export function swimlane(
	g: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	rowHeight: number,
	rows: typeof OPS,
	ops: string[],
	t0: number,
	t1: number,
) {
	const span = t1 - t0;
	g.fillStyle = token("grid");
	for (let r = 0; r <= rows.length; r++) {
		g.fillRect(x, Math.round(y + r * rowHeight), w, 1);
	}
	const first = Math.max(0, Math.floor(t0 / TICK_MS));
	const last = Math.min(ops.length, Math.ceil(t1 / TICK_MS));
	const width = Math.max(1.5, (TICK_MS / span) * w);
	rows.forEach((row, r) => {
		g.fillStyle = opColor(row.key);
		for (let t = first; t < last; t++) {
			if (opKey(ops[t]) === row.key) {
				g.fillRect(x + ((t * TICK_MS - t0) / span) * w, y + r * rowHeight + 2, width, rowHeight - 3);
			}
		}
	});
}

export function captions(
	g: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	t0: number,
	t1: number,
	phrases: Phrase[],
	{ text = token("muted"), rule = token("axis") } = {},
) {
	g.font = `12px ${token("sans")}`;
	g.textBaseline = "top";
	g.textAlign = "left";
	for (const p of phrases) {
		const from = x + ((p.from - t0) / (t1 - t0)) * w;
		const to = x + ((p.to - t0) / (t1 - t0)) * w;
		if (to < x || from > x + w) {
			continue;
		}
		g.fillStyle = rule;
		g.fillRect(from, y + 15, Math.max(2, to - from), 1);
		g.fillRect(from, y + 12, 1, 4);
		g.fillStyle = text;
		let words = p.text;
		while (words.length > 3 && g.measureText(words).width > to - from - 2) {
			words = `${words.slice(0, -2).trimEnd()}…`;
		}
		if (g.measureText(words).width <= to - from) {
			g.fillText(words, Math.max(x, from) + 1, y);
		}
	}
}

let context: AudioContext | undefined;
let current: PlaybackHandle | undefined;
function audio() {
	context ??= new AudioContext();
	if (context.state === "suspended") {
		context.resume();
	}
	return context;
}

export function stopAll() {
	current?.stop();
}

export function play(
	tracks: Float32Array[],
	{ fromMs = 0, playbackRate = 1, onTime, onEnd, gains }: PlaybackOptions = {},
): PlaybackHandle {
	stopAll();
	const ctx = audio();
	let startAt = ctx.currentTime + 0.04;
	let live = true;
	const duration = (Math.max(...tracks.map((s) => s.length)) / RATE) * 1000;
	const position = () => fromMs + Math.max(0, ctx.currentTime - startAt) * playbackRate * 1000;
	const start = (buffer: AudioBuffer, gain: GainNode) => {
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.playbackRate.value = playbackRate;
		source.connect(gain);
		source.start(startAt, fromMs / 1000);
		return source;
	};
	const nodes = tracks.map((samples, i) => {
		const buffer = ctx.createBuffer(1, Math.max(1, samples.length), RATE);
		buffer.getChannelData(0).set(samples);
		const gain = ctx.createGain();
		gain.gain.value = gains ? gains[i] : 1;
		gain.connect(ctx.destination);
		return { buffer, gain, source: start(buffer, gain) };
	});
	const handle: PlaybackHandle = {
		stop() {
			if (!live) {
				return;
			}
			live = false;
			for (const { source } of nodes) {
				source.onended = null;
				source.stop();
			}
			if (current === handle) {
				current = undefined;
			}
			onEnd?.(Math.min(position(), duration));
		},
		seek(ms) {
			if (!live) return;
			fromMs = Math.max(0, Math.min(ms, duration));
			startAt = ctx.currentTime;
			for (const node of nodes) {
				node.source.stop();
				node.source = start(node.buffer, node.gain);
			}
		},
		mix(values) {
			nodes.forEach(({ gain }, i) => {
				gain.gain.setTargetAtTime(values[i], ctx.currentTime, 0.015);
			});
		},
	};
	const frame = () => {
		if (!live) {
			return;
		}
		const ms = position();
		if (ms >= duration) {
			handle.stop();
			return;
		}
		onTime?.(ms);
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
	current = handle;
	return handle;
}

function whenSized(element: HTMLElement, measure: () => void) {
	let width = -1;
	const run = () => {
		if (element.isConnected && element.clientWidth > 0) {
			width = element.clientWidth;
			measure();
		}
	};
	run();
	document.fonts?.ready.then(run);
	new ResizeObserver(() => {
		if (element.clientWidth !== width) {
			requestAnimationFrame(run);
		}
	}).observe(element);
}

export function settle(root: HTMLElement) {
	for (const row of root.querySelectorAll<HTMLElement>(".readout")) {
		let width = row.clientWidth;
		const keep = () => {
			if (row.clientWidth !== width) {
				width = row.clientWidth;
				row.style.minHeight = "";
			}
			const height = Math.ceil(row.getBoundingClientRect().height);
			if (height > (Number.parseFloat(row.style.minHeight) || 0)) {
				row.style.minHeight = `${height}px`;
			}
		};
		new MutationObserver(keep).observe(row, { childList: true, characterData: true, subtree: true });
	}
}

export function steady(button: HTMLElement, labels: string[]) {
	const measure = () => {
		const own = button.textContent;
		button.style.minWidth = "";
		button.style.minHeight = "";
		let { width: widest, height: tallest } = button.getBoundingClientRect();
		for (const label of labels) {
			button.textContent = label;
			const box = button.getBoundingClientRect();
			widest = Math.max(widest, box.width);
			tallest = Math.max(tallest, box.height);
		}
		button.textContent = own;
		button.style.minWidth = `${Math.ceil(widest)}px`;
		button.style.minHeight = `${Math.ceil(tallest)}px`;
	};
	if (button.clientWidth > 0) {
		measure();
	}
	document.fonts?.ready.then(() => button.isConnected && button.clientWidth > 0 && measure());
}

export function reserve(element: HTMLElement, longest: string | string[]) {
	const samples = [longest].flat();
	whenSized(element, () => {
		const saved = [...element.childNodes];
		element.style.minHeight = "";
		let tallest = 0;
		for (const sample of samples) {
			element.textContent = sample;
			tallest = Math.max(tallest, element.getBoundingClientRect().height);
		}
		element.replaceChildren(...saved);
		element.style.minHeight = `${Math.ceil(tallest)}px`;
	});
}

export function playButton(button: HTMLButtonElement, get: () => PlaybackOptions & { tracks: Float32Array[] }) {
	const label = button.textContent;
	let handle: PlaybackHandle | undefined;
	button.classList.add("play");
	steady(button, ["stop"]);
	button.addEventListener("click", () => {
		if (handle) {
			handle.stop();
			return;
		}
		const { tracks, onEnd, ...options } = get();
		button.textContent = "stop";
		handle = play(tracks, {
			...options,
			onEnd(ms) {
				handle = undefined;
				button.textContent = label;
				onEnd?.(ms);
			},
		});
	});
	return {
		get handle() {
			return handle;
		},
	};
}

export function cursor(holder: HTMLElement) {
	holder.style.position = "relative";
	const line = h("div", {
		style:
			"position:absolute;top:0;bottom:0;width:2px;background:var(--cursor,var(--pale));border-radius:1px;pointer-events:none",
		hidden: true,
	});
	holder.append(line);
	return {
		at(fraction?: number) {
			line.hidden = fraction === undefined || fraction < 0 || fraction > 1;
			if (fraction !== undefined && !line.hidden) {
				line.style.left = `calc(${fraction * 100}% - 1px)`;
			}
		},
	};
}

export async function decode(bytes: ArrayBuffer, seconds = 12) {
	const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes);
	const length = Math.min(decoded.length, seconds * RATE);
	const out = new Float32Array(length);
	for (let c = 0; c < decoded.numberOfChannels; c++) {
		const data = decoded.getChannelData(c);
		for (let i = 0; i < length; i++) {
			out[i] += data[i] / decoded.numberOfChannels;
		}
	}
	return out;
}

let speech: Promise<Float32Array> | undefined;
export function loadSpeech() {
	speech ??= fetch("/audio/neteq/speech.mp3")
		.then((response) => {
			if (!response.ok) {
				throw new Error(`speech.mp3: ${response.status}`);
			}
			return response.arrayBuffer();
		})
		.then((bytes) => decode(bytes))
		.catch((error) => {
			speech = undefined;
			throw error;
		});
	return speech;
}

// Captions from Xiph.Org's Digital Show & Tell (CC BY-SA 3.0).
export const PHRASES = [
	{ from: 550, to: 2150, text: "And when we look at the output signal" },
	{ from: 2150, to: 3540, text: "that's been converted from digital" },
	{ from: 3540, to: 4990, text: "back to analog, we see…" },
	{ from: 5770, to: 7700, text: "it's exactly like the original sine wave." },
];

export function heard(phrases: Phrase[], position: ArrayLike<number>) {
	const when = (ms: number) => {
		const sample = (ms * RATE) / 1000;
		for (let t = 0; t < position.length; t++) {
			if (position[t] >= sample - (TICK_MS * RATE) / 1000) {
				return t * TICK_MS;
			}
		}
		return position.length * TICK_MS;
	};
	return phrases.map((p) => ({ text: p.text, from: when(p.from), to: when(p.to) }));
}

export function hover(
	target: HTMLElement,
	describe: (fx: number, fy: number) => Node | string | (string | Node)[] | null | undefined,
) {
	const article = target.closest(".neteq-article");
	if (!article) return;
	const tip =
		article.querySelector<HTMLDivElement>(".neteq-tooltip") ??
		article.appendChild(h("div", { class: "neteq-tooltip", hidden: true, role: "status" }));
	const show = (event: PointerEvent) => {
		const box = target.getBoundingClientRect();
		const content = describe((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
		if (content === null || content === undefined) {
			tip.hidden = true;
			return;
		}
		tip.replaceChildren(...[content].flat());
		tip.hidden = false;
		const width = tip.offsetWidth;
		const left = event.clientX + 14 + width > window.innerWidth ? event.clientX - 14 - width : event.clientX + 14;
		tip.style.left = `${Math.max(4, left)}px`;
		tip.style.top = `${Math.max(4, event.clientY - tip.offsetHeight - 10)}px`;
	};
	target.addEventListener("pointermove", show);
	target.addEventListener("pointerdown", show);
	target.addEventListener("pointerleave", () => {
		tip.hidden = true;
	});
}

export const tipLine = (value: string | number, label: string) => h("div", {}, h("b", {}, value), ` ${label}`);

export const ms = (value: number) => `${Math.round(value)} ms`;
export const seconds = (value: number) => `${(value / 1000).toFixed(2)} s`;
