export const githubUrl = 'https://github.com/meowdia'
export const discordUrl = 'https://discord.meowdia.com/'

export const profile = {
	name: 'Meowdia',
	bio: "We're Jo Turk and Júlia Borges Paschoalinoto. We maintain a few open-source media libraries and make video tools. Our video service is coming soon.",
	links: [
		{ label: 'GitHub', url: githubUrl },
		{ label: 'Discord', url: discordUrl },
	],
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
