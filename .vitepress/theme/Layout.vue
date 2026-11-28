<script setup lang="ts">
import { useData } from 'vitepress'
import { computed } from 'vue'
import { data as posts } from '../../posts/posts.data'
import { discordUrl, githubUrl } from '../profile'
import HomeHeader from './components/HomeHeader.vue'
import PeekingCat from './components/PeekingCat.vue'
import PostHeader from './components/PostHeader.vue'
import PostList from './components/PostList.vue'
import PostNav from './components/PostNav.vue'
import SiteFooter from './components/SiteFooter.vue'
import SiteNav from './components/SiteNav.vue'
import ScrollBar from './ScrollBar.vue'

const { page, frontmatter } = useData()

const isHome = computed(() => frontmatter.value.layout === 'home')
const isPost = computed(() => page.value.relativePath.startsWith('posts/'))

const isCurrent = (p: (typeof posts)[number]) =>
	`${p.url}.md` === `/${page.value.relativePath}`
// Posts with `hideNav: true` are skipped in the older/newer links.
const navPosts = computed(() => posts.filter((p) => !p.hideNav || isCurrent(p)))
const index = computed(() => navPosts.value.findIndex(isCurrent))
const post = computed(() => navPosts.value[index.value])
</script>

<template>
	<div class="page">
		<header class="banner" :class="{ 'post-banner': isPost }">
			<SiteNav />
			<HomeHeader v-if="isHome" :post="posts[0]" />
		</header>
		<main class="wrap shell">
			<PostList v-if="isHome" :posts="posts.slice(1)" />
			<section v-else-if="page.isNotFound" class="paper">
				<h1>Page not found</h1>
				<a href="/">← All posts</a>
			</section>
			<article v-else-if="isPost" class="paper">
				<PeekingCat caption="reading over your shoulder" />
				<a class="back-link" href="/">← All posts</a>
				<div class="reading-column">
					<PostHeader />
					<Content class="prose" />
				</div>
				<PostNav
					v-if="post"
					:older="navPosts[index + 1]"
					:newer="navPosts[index - 1]"
				/>
			</article>
			<Content v-else />
			<aside v-if="isHome || isPost" class="contribute">
				<PeekingCat peek caption="psst." />
				<h2>Got a patch, a question or a cat picture?</h2>
				<p>All three are welcome. Two of them will get reviewed.</p>
				<div class="actions">
					<a :href="discordUrl">Join the Discord</a>
					<a class="secondary" :href="githubUrl">Find us on GitHub</a>
				</div>
			</aside>
		</main>
		<SiteFooter />
		<ScrollBar />
	</div>
</template>
