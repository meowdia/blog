import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { Feed } from 'feed'
import { createContentLoader, defineConfig, type HeadConfig } from 'vitepress'
import externalPosts from '../posts/external.json'
import { renderProfile } from './profile'

const hostname = 'https://meowdia.com'
const blogOrigin = 'https://blog.meowdia.com'
const title = 'Meowdia'
const description =
	'Notes from the Meowdia community on open-source media and real-time software.'
const license = 'https://creativecommons.org/licenses/by/4.0/'
const feedPath = '/feed.xml'

export default defineConfig({
	title,
	description,
	lang: 'en',
	cleanUrls: true,
	srcExclude: ['notes/**', 'stray/**'],
	lastUpdated: true,
	sitemap: { hostname },
	markdown: {
		theme: 'rose-pine-moon',
		emoji: { shortcuts: {} },
		anchor: {
			permalink(slug, _options, state, index) {
				const heading = state.tokens[index + 1]
				const open = new state.Token('link_open', 'a', 1)
				open.attrSet('class', 'header-anchor')
				open.attrSet('href', `#${slug}`)
				const close = new state.Token('link_close', 'a', -1)
				const children = heading.children ?? []
				if (children.some((token) => token.type === 'link_open')) {
					const label = new state.Token('text', '', 0)
					label.content = ' #'
					open.attrSet('aria-label', `Permalink to ${heading.content}`)
					children.push(open, label, close)
				} else {
					children.unshift(open)
					children.push(close)
				}
				heading.children = children
			},
		},
	},
	head: [
		['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
		['link', { rel: 'license', href: license }],
		[
			'link',
			{
				rel: 'alternate',
				type: 'application/rss+xml',
				title,
				href: feedPath,
			},
		],
		[
			'script',
			{
				defer: '',
				src: 'https://stats.meowdia.dev/script.js',
				'data-website-id': '15fd410d-5a3c-41b1-900d-c2110c39fe29',
			},
		],
	],

	transformHead({ pageData }) {
		const home = pageData.frontmatter.layout === 'home'
		const { image, socialImage, imageAlt = '', date } = pageData.frontmatter
		if (!socialImage && !image) return
		const url = `${blogOrigin}/${pageData.relativePath.replace(/(index)?\.md$/, '')}`
		const imageUrl = new URL(socialImage ?? image, blogOrigin).href
		const previewAlt = socialImage
			? [pageData.title, imageAlt].filter(Boolean).join(' ')
			: imageAlt
		const pageDescription = pageData.description || description
		return [
			['meta', { property: 'og:type', content: home ? 'website' : 'article' }],
			['meta', { property: 'og:site_name', content: title }],
			['meta', { property: 'og:title', content: pageData.title }],
			['meta', { property: 'og:description', content: pageDescription }],
			['meta', { property: 'og:url', content: url }],
			['meta', { property: 'og:image', content: imageUrl }],
			...(socialImage
				? ([
						['meta', { property: 'og:image:type', content: 'image/png' }],
						['meta', { property: 'og:image:width', content: '1200' }],
						['meta', { property: 'og:image:height', content: '600' }],
					] satisfies HeadConfig[])
				: []),
			['meta', { property: 'og:image:alt', content: previewAlt }],
			...(date
				? ([
						[
							'meta',
							{
								property: 'article:published_time',
								content: new Date(date).toISOString(),
							},
						],
					] satisfies HeadConfig[])
				: []),
			['meta', { name: 'twitter:card', content: 'summary_large_image' }],
			['meta', { name: 'twitter:title', content: pageData.title }],
			['meta', { name: 'twitter:description', content: pageDescription }],
			['meta', { name: 'twitter:image', content: imageUrl }],
			['meta', { name: 'twitter:image:alt', content: previewAlt }],
		]
	},

	async buildEnd(config) {
		const feed = new Feed({
			title,
			description,
			id: hostname,
			link: hostname,
			language: 'en',
			copyright: `© ${new Date().getFullYear()} The Meowdia Community, licensed under CC BY 4.0: ${license}`,
			feedLinks: { rss: `${hostname}${feedPath}` },
		})

		const posts = await createContentLoader('posts/*.md', {
			excerpt: true,
			render: true,
		}).load()

		posts
			.filter((post) => !post.frontmatter.draft)
			.sort(
				(a, b) => +new Date(b.frontmatter.date) - +new Date(a.frontmatter.date),
			)
			.forEach(({ url, frontmatter, excerpt, html }) => {
				feed.addItem({
					title: frontmatter.title,
					id: `${hostname}${url}`,
					link: `${hostname}${url}`,
					description:
						frontmatter.description ??
						excerpt?.replaceAll('&ZeroWidthSpace;', ''),
					content: html?.replaceAll('&ZeroWidthSpace;', ''),
					date: new Date(frontmatter.date),
				})
			})

		writeFileSync(path.join(config.outDir, feedPath), feed.rss2())
		writeFileSync(
			path.join(config.outDir, 'github-profile.md'),
			renderProfile(hostname, [
				...posts
					.filter(
						(post) => !post.frontmatter.draft && !post.frontmatter.hideNav,
					)
					.map(({ url, frontmatter }) => ({
						url,
						title: frontmatter.title,
						date: frontmatter.date,
					})),
				...externalPosts,
			]),
		)
	},
})
