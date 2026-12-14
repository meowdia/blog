// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { BUCKET_MS, lateness, PACKET_MS, targetModel } from "./sim.ts";
import { $, $$, arrow, h, halo, histogram, ms, packetBox, painter, reserve, steady, timeAxis, token } from "./ui.ts";

const BOX_W = 26;
const BOX_H = 22;
const DROP = 9;

function pile(xs: number[], width: number) {
	const levels: number[] = [];
	const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x || a.i - b.i);
	const level = new Array<number>(xs.length).fill(0);
	for (const { x, i } of order) {
		let l = 0;
		while (levels[l] !== undefined && x - levels[l] < width + 2) {
			l++;
		}
		levels[l] = x;
		level[i] = l;
	}
	return level;
}

function landed(
	g: CanvasRenderingContext2D,
	x: number,
	y: number,
	level: number,
	width: number,
	label: number,
	color: string,
) {
	const top = y + DROP + level * (BOX_H + 3);
	g.fillStyle = color;
	g.fillRect(Math.round(x) - 0.5, y, 1.5, top - y);
	g.beginPath();
	g.arc(x, y, 3.2, 0, Math.PI * 2);
	g.fill();
	packetBox(g, x - width / 2, top, width, BOX_H, label, { fill: color });
}

const SVG = "http://www.w3.org/2000/svg";
function svg(tag: string, attributes: Record<string, string | number> = {}, ...children: (Node | string)[]) {
	const element = document.createElementNS(SVG, tag);
	for (const [key, value] of Object.entries(attributes)) {
		element.setAttribute(key, String(value));
	}
	element.append(...children);
	return element;
}
const envelope = () =>
	svg(
		"g",
		{ class: "letter" },
		svg("rect", { class: "paper", x: -20, y: -14, width: 40, height: 28, rx: 4 }),
		svg("path", { class: "fold", d: "m-18 11 14-12m22 12L5-1" }),
		svg("path", { d: "m-18-11 15 13q3 3 6 0l15-13" }),
	);
const cat = () => {
	const art = "/art/reviewer.svg";
	const use = (part: string) => svg("use", { href: `${art}#${part}` });
	const eyes = svg("g", {}, use("eyes"));
	const head = svg("g", {}, use("head"), use("ears"), use("eye-rims"), eyes, use("muzzle"));
	const face = svg("svg", { width: 260, height: 150, overflow: "visible" }, head);
	const left = svg("use", { href: `${art}#paw`, x: 28, y: 128 });
	const right = svg("use", { href: `${art}#paw`, x: 184, y: 128 });
	const huh = svg("text", { class: "hand huh", x: 236, y: 40 }, "?");
	const el = svg(
		"svg",
		{ class: "cat", viewBox: "0 0 260 176", width: 78, height: 53, overflow: "visible", "aria-hidden": "true" },
		face,
		left,
		right,
		huh,
	);
	const pose = (look: number, down: number, tilt: number, reachLeft: number, reachRight: number, puzzled: boolean) => {
		eyes.setAttribute("transform", `translate(${look * 14} ${down * 10})`);
		head.setAttribute("transform", `rotate(${tilt} 130 150)`);
		left.setAttribute("transform", `translate(${-reachLeft * 14} ${-reachLeft * 50})`);
		right.setAttribute("transform", `translate(${reachRight * 14} ${-reachRight * 50})`);
		huh.style.opacity = puzzled ? "1" : "0";
	};
	pose(0, 0, 0, 0, 0, false);
	return { el, pose };
};

export function pair(root: HTMLElement) {
	const scene = $(".wire", root);
	const tray = $(".got", root);
	const slider = $<HTMLInputElement>("input[type=range]", root);
	const lostBox = $<HTMLInputElement>("input[type=checkbox]", root);
	const button = $<HTMLButtonElement>("button", root);
	const status = $("[data-out=verdict]", root);
	const FIRST = 39;
	const COUNT = 6;
	const USUAL = 25;
	const SLOW = 28;
	const HEIGHT = 84;
	const MID = 50;
	steady(button, ["stop"]);
	reserve(status, "41 lands 30 ms after 40, and 42 only 10 ms after that: they left 20 ms apart, so that's jitter");
	let now: number | undefined;
	let frame = 0;

	const packets = () =>
		Array.from({ length: COUNT }, (_, i) => {
			const seq = FIRST + i;
			const slow = seq === 41;
			const sent = i * PACKET_MS;
			return {
				seq,
				slow,
				sent,
				arrival: slow && lostBox.checked ? undefined : sent + (slow ? Number(slider.value) : USUAL),
			};
		});
	const arrived = () =>
		packets()
			.filter((p): p is ReturnType<typeof packets>[number] & { arrival: number } => p.arrival !== undefined)
			.sort((a, b) => a.arrival - b.arrival || a.seq - b.seq);

	const wire = svg("svg", { class: "scene", height: HEIGHT, role: "img" });
	const line = svg("path", { class: "line" });
	const hint = svg("text", { class: "hand", x: 4, y: 18 }, "one every 20 ms");
	const flying = packets().map((p) => {
		const g = svg(
			"g",
			{ class: p.slow ? "env slow" : "env" },
			envelope(),
			svg("text", { class: "num", y: -15 }, String(p.seq)),
		);
		g.firstElementChild?.setAttribute("transform", "scale(0.62)");
		return g;
	});
	wire.append(line, hint, ...flying);
	scene.append(wire);
	const kitty = cat();
	tray.append(kitty.el);
	const chips = h("span", { class: "chips" });
	tray.prepend(h("span", { class: "label" }, "arrived"), chips);

	const fill = (time: number) => {
		const there = arrived().filter((p) => p.arrival <= time);
		const items: Node[] = [];
		there.forEach((p, i) => {
			if (i > 0) {
				const gap = p.arrival - there[i - 1].arrival;
				items.push(h("i", { class: gap === PACKET_MS ? "gap" : "gap odd" }, gap));
			}
			const icon = svg("svg", { viewBox: "-22 -16 44 32", width: 26, height: 19, "aria-hidden": "true" }, envelope());
			items.push(h("span", { class: p.slow ? "chip slow" : "chip" }, icon, h("b", {}, p.seq)));
		});
		chips.replaceChildren(...items);
		if (tray.clientWidth !== shelfWidth) {
			shelfWidth = tray.clientWidth;
			tray.style.minHeight = "";
		}
		const height = Math.ceil(tray.getBoundingClientRect().height);
		if (height > (Number.parseFloat(tray.style.minHeight) || 0)) {
			tray.style.minHeight = `${height}px`;
		}
	};
	let shelfWidth = 0;
	const draw = () => {
		const w = scene.clientWidth || 600;
		wire.setAttribute("width", String(w));
		wire.setAttribute("viewBox", `0 0 ${w} ${HEIGHT}`);
		const from = 22;
		const to = w - 104;
		line.setAttribute("d", `M4 ${MID}H${w - 4}`);
		const time = now ?? Number.POSITIVE_INFINITY;
		packets().forEach((p, i) => {
			const g = flying[i];
			const end = p.arrival ?? p.sent + USUAL;
			const progress = (time - p.sent) / (end - p.sent);
			const fell = p.arrival === undefined && progress > 0.45;
			const shown = now !== undefined && progress >= 0 && progress < 1;
			g.style.display = shown ? "" : "none";
			const x = from + Math.min(progress, fell ? 0.45 : 1) * (to - from);
			const drop = fell ? Math.min(1, (progress - 0.45) / 0.25) : 0;
			g.setAttribute("transform", `translate(${x} ${MID + drop * 26}) rotate(${drop * 28})`);
			g.style.opacity = String(1 - drop);
		});
		hint.style.display = now === undefined ? "" : "none";
		fill(time);
		react(time);
	};
	const react = (time: number) => {
		if (now === undefined) {
			kitty.pose(0, 0, 0, 0, 0, false);
			return;
		}
		const CATCH = 10;
		const there = arrived();
		const landing = there.findIndex((p) => time >= p.arrival && time < p.arrival + CATCH);
		const reach = landing < 0 ? 0 : Math.sin((Math.PI * (time - there[landing].arrival)) / CATCH);
		const late = there.findIndex((p, i) => i > 0 && p.seq < there[i - 1].seq);
		const lost = packets().find((p) => p.arrival === undefined);
		const fallAt = lost ? lost.sent + USUAL * 0.45 : undefined;
		const puzzled =
			(late >= 0 && time >= there[late].arrival && time < there[late].arrival + 45) ||
			(fallAt !== undefined && time >= fallAt && time < fallAt + 45);
		const coming = packets()
			.filter((p) => time >= p.sent && time < (p.arrival ?? p.sent + USUAL * 0.45))
			.map((p) => (time - p.sent) / ((p.arrival ?? p.sent + USUAL) - p.sent));
		const look = coming.length ? -1 + Math.max(...coming) : 0;
		const watchingFall = fallAt !== undefined && time >= fallAt && time < fallAt + 30;
		kitty.pose(
			watchingFall ? -1 : look,
			watchingFall ? 1 : 0,
			puzzled ? -14 : 0,
			landing >= 0 && landing % 2 === 0 ? reach : 0,
			landing % 2 === 1 ? reach : 0,
			puzzled,
		);
	};

	const update = () => {
		const list = packets();
		const transit = Number(slider.value);
		const there = arrived();
		const between = there.slice(1).map((p, i) => p.arrival - there[i].arrival);
		const ahead = there.filter((p) => p.seq > 41 && p.arrival < (list[2].arrival ?? 0)).map((p) => p.seq);
		let verdict: string;
		if (lostBox.checked) {
			verdict = "41 never arrives, and nobody sends it again: that's loss";
		} else if (transit === USUAL) {
			verdict = "they arrive the way they left, 20 ms apart";
		} else if (ahead.length === 0) {
			const after = (list[2].arrival ?? 0) - (list[1].arrival ?? 0);
			const before = (list[3].arrival ?? 0) - (list[2].arrival ?? 0);
			verdict =
				before === 0
					? "41 and 42 land at the same moment: they left 20 ms apart, so that's jitter"
					: `41 lands ${ms(after)} after 40, and 42 only ${ms(before)} after that: they left 20 ms apart, so that's jitter`;
		} else {
			const names = ahead.length < 3 ? ahead.join(" and ") : `${ahead.slice(0, -1).join(", ")} and ${ahead.at(-1)}`;
			verdict = `${names} ${ahead.length === 1 ? "gets" : "get"} there before 41: that's reordering`;
		}
		$("output", root).textContent = lostBox.checked ? "lost" : ms(transit);
		slider.disabled = lostBox.checked;
		status.textContent = verdict;
		wire.setAttribute(
			"aria-label",
			`Packets 39 to 44 fly along a wire to a cat. They arrive in the order ${there.map((p) => p.seq).join(", ")}, ${between.join(", ")} ms apart: ${verdict}.`,
		);
		draw();
	};
	const stop = () => {
		cancelAnimationFrame(frame);
		now = undefined;
		button.textContent = "send";
		draw();
	};
	button.addEventListener("click", () => {
		if (now !== undefined) {
			stop();
			return;
		}
		button.textContent = "stop";
		const started = performance.now();
		const last = Math.max(...packets().map((p) => (p.arrival ?? p.sent + USUAL) + 10));
		const step = () => {
			now = (performance.now() - started) / SLOW;
			if (now >= last) {
				stop();
				return;
			}
			draw();
			frame = requestAnimationFrame(step);
		};
		step();
	});
	const changed = () => {
		cancelAnimationFrame(frame);
		now = undefined;
		button.textContent = "send";
		update();
	};
	slider.addEventListener("input", changed);
	lostBox.addEventListener("input", changed);
	new ResizeObserver(() => requestAnimationFrame(draw)).observe(scene);
	update();
	return () => cancelAnimationFrame(frame);
}

export function late(root: HTMLElement) {
	const [packetCanvas, histogramCanvas] = $$("canvas", root);
	const FIRST = 40;
	const COUNT = 6;
	const FASTEST = 30;
	const STEP = 20;
	const SPAN: [number, number] = [-12, (COUNT - 1) * PACKET_MS + FASTEST + 3 * STEP + 20];
	let held = [0, 20, 0, 0, 0, 0];
	let model = targetModel();
	let last: { late: number; times: number; before: number } | undefined;

	const arrivals = () => {
		let ahead = 0;
		return held.map((extra, i) => {
			ahead = Math.max(ahead, i * PACKET_MS + FASTEST + extra);
			return ahead;
		});
	};
	const measured = () => lateness(arrivals().map((arrival, i) => arrival - i * PACKET_MS));
	const worst = () => Math.max(0, ...measured().map((m) => m.late));

	const paintPackets = painter(packetCanvas, ({ g, w, h: hh }) => {
		const x = (t: number) => ((t - SPAN[0]) / (SPAN[1] - SPAN[0])) * w;
		const width = Math.min(BOX_W, x(PACKET_MS) - x(0) - 3);
		const sendY = 30;
		const arriveY = hh - 132;
		const found = measured();
		const at = arrivals();
		const levels = pile(at.map(x), width);
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "bottom";
		g.textAlign = "left";
		g.fillStyle = token("muted");
		g.fillText("Sent", 0, sendY - 5);
		g.fillText("Arrived", 0, arriveY - 6);
		g.fillStyle = token("grid");
		g.fillRect(0, arriveY, w, 1);
		const noteY = arriveY + DROP + 2 * (BOX_H + 3) + 6;
		at.forEach((arrival, i) => {
			const sent = i * PACKET_MS;
			const lateBy = found[i].late;
			const color = lateBy > 0 ? token("pale") : i === 0 ? token("lavender") : token("op-normal");
			packetBox(g, x(sent) - width / 2, sendY, width, BOX_H, FIRST + i, { stroke: color, ink: color });
			arrow(g, x(sent), sendY + BOX_H, x(arrival), arriveY, lateBy > 0 ? color : token("axis"), {
				width: lateBy > 0 ? 1.8 : 1.2,
				head: 0,
			});
			landed(g, x(arrival), arriveY, levels[i], width, FIRST + i, color);
			const due = x(sent + FASTEST);
			g.font = `11px ${token("mono")}`;
			g.textBaseline = "top";
			g.textAlign = "center";
			if (lateBy > 0) {
				g.strokeStyle = token("axis");
				g.setLineDash([3, 3]);
				g.lineWidth = 1.2;
				g.beginPath();
				g.moveTo(x(sent), sendY + BOX_H);
				g.lineTo(due, arriveY);
				g.stroke();
				g.setLineDash([]);
				g.beginPath();
				g.arc(due, arriveY, 3.2, 0, Math.PI * 2);
				g.fillStyle = token("surface");
				g.fill();
				g.stroke();
				const row = noteY + (i % 2) * 24;
				g.fillStyle = color;
				g.fillRect(due, row + 3, x(arrival) - due, 2);
				g.fillRect(due, row, 1.5, 8);
				g.fillRect(x(arrival) - 1.5, row, 1.5, 8);
				halo(g, `${FIRST + i}: +${lateBy}`, (due + x(arrival)) / 2, row + 10, color);
			} else if (i === 0) {
				g.font = `10px ${token("sans")}`;
				halo(g, "fastest", x(arrival), arriveY + DROP + BOX_H + 3, color);
			}
		});
		timeAxis(g, 0, hh - 18, w, SPAN[0], SPAN[1], { unit: "ms" });
	});
	packetCanvas.addEventListener("click", (event) => {
		const t = SPAN[0] + (event.offsetX / packetCanvas.clientWidth) * (SPAN[1] - SPAN[0]);
		const at = arrivals();
		let best = 1;
		for (let i = 1; i < COUNT; i++) {
			const middle = (j: number) => (j * PACKET_MS + at[j]) / 2;
			if (Math.abs(middle(i) - t) < Math.abs(middle(best) - t)) {
				best = i;
			}
		}
		hold(best);
	});

	const paintHistogram = painter(histogramCanvas, (c) => {
		const target = model.targetMs;
		const shares = model.count === 0 ? [] : [...model.buckets];
		const buckets = Math.max(8, Math.ceil(target / BUCKET_MS) + 1, shares.length + 1);
		const drawn = histogram(c, shares, {
			buckets,
			bucketMs: BUCKET_MS,
			targetMs: target,
			cover: 0.95,
			landed: last && model.count > 0 ? Math.floor(last.late / BUCKET_MS) : undefined,
			words: last && last.times > 1 ? `${last.times} went in here` : "it went in here",
		});
		if (!drawn) {
			const { g, w } = c;
			g.font = `11px ${token("sans")}`;
			g.textAlign = "left";
			g.textBaseline = "top";
			halo(
				g,
				w < 420 ? "Nothing in it yet." : "Nothing in it yet, so NetEq aims for 80 ms.",
				w < 420 ? 0 : (w * 80) / (buckets * BUCKET_MS) + 8,
				8,
				token("muted"),
			);
		}
	});

	const buttons = $("[data-out=hold]", root);
	reserve(
		$("[data-out=reading]", root),
		"Nobody is late here, so the worst of these six is 0 ms late. NetEq keeps the worst lateness of each half second, and this one would go in the first bucket, 0 to 20 ms.",
	);
	reserve(
		$("[data-out=said]", root),
		"The first one sets the target on its own: 100 ms. So will the next, at the start of a call a new half second counts for 100%.",
	);
	const update = () => {
		const most = worst();
		const from = Math.floor(most / BUCKET_MS) * BUCKET_MS;
		const reading =
			most === 0
				? "Nobody is late here, so the worst of these six is 0 ms late. NetEq keeps the worst lateness of each half second, and this one would go in the first bucket, 0 to 20 ms."
				: `The worst of these six is ${ms(most)} late. NetEq keeps the worst lateness of each half second, and this one would go in the ${from} to ${from + BUCKET_MS} ms bucket.`;
		$("[data-out=reading]", root).textContent = reading;
		$("[data-out=count]", root).textContent = `${model.count} half ${model.count === 1 ? "second" : "seconds"}`;
		$("[data-out=weight]", root).textContent = `${(model.nextWeight * 100).toFixed(model.nextWeight < 0.1 ? 1 : 0)}%`;
		const shares = model.count === 0 ? [] : [...model.buckets];
		const beyond = shares.some((share, i) => share > 0 && (i + 1) * BUCKET_MS > model.targetMs);
		for (const item of $$("[data-key]", root)) {
			item.classList.toggle("off", item.dataset.key === "beyond" ? !beyond : model.count === 0);
		}
		$("[data-out=target]", root).textContent = ms(model.targetMs);
		const said = $("[data-out=said]", root);
		if (!last) {
			said.textContent = "";
		} else if (model.count === last.times) {
			said.textContent = `The first one sets the target on its own: ${ms(model.targetMs)}. So will the next, at the start of a call a new half second counts for 100%.`;
		} else if (model.targetMs > last.before) {
			said.textContent = `target ${ms(last.before)} → ${ms(model.targetMs)}`;
		} else if (model.targetMs < last.before) {
			said.textContent = `target down, ${ms(last.before)} → ${ms(model.targetMs)}`;
		} else {
			said.textContent = `target stays at ${ms(model.targetMs)}`;
		}
		$$("button", buttons).forEach((b, i) => {
			b.textContent = held[i + 1] ? `${FIRST + i + 1} +${held[i + 1]} ms` : String(FIRST + i + 1);
			b.setAttribute("aria-pressed", String(held[i + 1] > 0));
		});
		packetCanvas.setAttribute(
			"aria-label",
			`Packets 40 to 45, each with where it was due and where it landed. ${reading}`,
		);
		histogramCanvas.setAttribute(
			"aria-label",
			`The histogram after ${model.count} half seconds, with its running total. The target is ${ms(model.targetMs)}.`,
		);
		paintPackets();
		paintHistogram();
	};
	const hold = (i: number) => {
		held[i] = (held[i] + STEP) % (4 * STEP);
		update();
	};
	for (let i = 1; i < COUNT; i++) {
		buttons.append(
			h("button", { type: "button", class: "small", "aria-pressed": "false", onclick: () => hold(i) }, FIRST + i),
		);
	}
	for (const button of $$("button", buttons)) {
		steady(button, ["45 +60 ms"]);
	}
	const add = (lateMs: number, times = 1) => {
		const before = model.targetMs;
		for (let n = 0; n < times; n++) {
			model.add(lateMs);
		}
		last = { late: lateMs, times, before };
		update();
	};
	const actions: Record<string, () => void> = {
		add: () => add(worst()),
		calm: () => add(0, 20),
		reset() {
			model = targetModel();
			held = [0, 20, 0, 0, 0, 0];
			last = undefined;
			update();
		},
	};
	for (const button of $$("[data-do]", root)) {
		button.addEventListener("click", () => actions[button.dataset.do ?? ""]?.());
	}
	update();
}
