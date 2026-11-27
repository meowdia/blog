export const profile = {
	name: 'Meowdia',
	bio: 'We develop modern open-source media and real-time software.',
	links: [{ label: 'github', url: 'https://github.com/Meowdia' }],
}

export function renderProfile(
	hostname: string,
	posts: { title: string; url: string; date: string | Date }[],
) {
	const escapeMarkdown = (text: string) => text.replace(/[\\`*_[\]<>]/g, '\\$&')
	const latest = [...posts]
		.sort((a, b) => +new Date(b.date) - +new Date(a.date))
		.slice(0, 5)
	return [
		'# Hello 👋',
		'',
		profile.bio,
		'',
		[
			`[blog](${hostname})`,
			...profile.links.map(({ label, url }) => `[${label}](${url})`),
		].join(' · '),
		'',
		'## Latest writing',
		'',
		...latest.map(
			(post) =>
				`- [${escapeMarkdown(post.title)}](${new URL(post.url, hostname).href}) — ${new Date(post.date).toISOString().slice(0, 10)}`,
		),
		'',
	].join('\n')
}
