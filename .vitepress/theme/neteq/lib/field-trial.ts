// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2019 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from rtc_base/experiments/struct_parameters_parser.cc and the typed parsers in
// rtc_base/experiments/field_trial_parser.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

export type FieldType = "bool" | "double" | "int" | "optionalDouble" | "optionalInt";

type Parsed = { value: boolean | number | undefined } | undefined;

const DOUBLE = /^[\t\n\v\f\r ]*([+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|inf(?:inity)?|nan))/i;
const INT = /^[\t\n\v\f\r ]*([+-]?\d+)/;

function parseDouble(text: string): number | undefined {
	const match = DOUBLE.exec(text);
	if (!match) {
		return void 0;
	}
	const number = match[1] as string;
	const lower = number.toLowerCase().replace(/^[+-]/, "");
	const sign = number.startsWith("-") ? -1 : 1;
	const value = lower.startsWith("inf") ? sign * Infinity : lower === "nan" ? Number.NaN : Number(number);
	const unit = text.slice(match[0].length).trimStart()[0];
	return unit === "%" ? value / 100 : value;
}

function parseInt32(text: string): number | undefined {
	const match = INT.exec(text);
	if (!match) {
		return void 0;
	}
	const value = Number(match[1]);
	return value >= -(2 ** 31) && value <= 2 ** 31 - 1 ? value : void 0;
}

function parse(type: FieldType, text: string): Parsed {
	switch (type) {
		case "bool":
			if (text === "true" || text === "1") {
				return { value: true };
			}
			if (text === "false" || text === "0") {
				return { value: false };
			}
			return void 0;
		case "double": {
			const value = parseDouble(text);
			return value === void 0 ? void 0 : { value };
		}
		case "int": {
			const value = parseInt32(text);
			return value === void 0 ? void 0 : { value };
		}
		case "optionalDouble":
		case "optionalInt": {
			if (text === "") {
				return { value: void 0 };
			}
			const value = type === "optionalDouble" ? parseDouble(text) : parseInt32(text);
			return value === void 0 ? void 0 : { value };
		}
	}
}

export function parseStructParameters<T extends object>(
	text: string,
	fields: { [K in keyof T]?: [key: string, type: FieldType] },
	target: T,
): T {
	const entries = Object.entries(fields) as [keyof T, [string, FieldType]][];
	let i = 0;
	while (i < text.length) {
		const comma = text.indexOf(",", i);
		const valueEnd = comma < 0 ? text.length : comma;
		const colon = text.indexOf(":", i);
		const keyEnd = Math.min(valueEnd, colon < 0 ? text.length : colon);
		const valueBegin = keyEnd + 1;
		const key = text.slice(i, keyEnd);
		const value = valueEnd >= valueBegin ? text.slice(valueBegin, valueEnd) : "";
		i = valueEnd + 1;
		const field = entries.find(([, [name]]) => name === key);
		if (field) {
			const parsed = parse(field[1][1], value);
			if (parsed) {
				(target as Record<keyof T, unknown>)[field[0]] = parsed.value;
			}
		}
	}
	return target;
}
