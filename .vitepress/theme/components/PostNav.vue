<script setup lang="ts">
import type { Post } from '../../../posts/posts.data'

defineProps<{ older?: Post; newer?: Post }>()
</script>

<template>
	<nav v-if="older || newer" class="post-nav" aria-label="More posts">
		<a v-if="older" :href="older.url">
			<span>Up next</span>
			{{ older.title }}{{ older.external ? ' ↗' : '' }}
		</a>
		<a v-if="newer" class="newer" :href="newer.url">
			<span>Newer post →</span>
			{{ newer.title }}{{ newer.external ? ' ↗' : '' }}
		</a>
	</nav>
</template>
