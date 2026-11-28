import { createContentLoader } from 'vitepress'
// Posts published elsewhere, linked from the list and older/newer nav.
import externalPosts from './external.json'

export interface Post {
	title: string
	url: string
	date: string
	description?: string
	image?: string
	topic?: string
	owner?: string
	external?: boolean
	hideNav?: boolean
}

declare const data: Post[]

export { data }

export default createContentLoader('posts/*.md', {
	transform(raw): Post[] {
		const linked: Post[] = externalPosts
		const articles = raw
			.filter(({ frontmatter }) => !frontmatter.draft)
			.map<Post>(({ url, frontmatter }) => ({
				title: frontmatter.title,
				url,
				date: frontmatter.date,
				description: frontmatter.description,
				image: frontmatter.image,
				topic: frontmatter.topic,
				owner: frontmatter.owner,
				hideNav: !!frontmatter.hideNav,
			}))
		return articles
			.concat(linked.map((post) => ({ ...post, external: true })))
			.sort((a, b) => +new Date(b.date) - +new Date(a.date))
	},
})
