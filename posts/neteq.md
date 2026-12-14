---
title: Why do you need a jitter buffer to play real-time audio?
date: 2026-12-08
description: How late can an audio packet be before we give up on it? Drop a few packets and listen to stray, the jitter buffer we ported from WebRTC to TypeScript.
author: Jo Turk
authorUrl: https://joturk.net/
authorAvatar: https://avatars.githubusercontent.com/u/7750446?s=96
owner: jo
topic: audio
image: /art/neteq.svg
socialImage: /social/art/neteq-f75766e3.png
imageAlt: A white kitten in yellow headphones reaches for a late packet above a little purple audio player.
---

<!-- SPDX-FileCopyrightText: 2026 Meowdia Community -->
<!-- SPDX-License-Identifier: MIT OR Apache-2.0 -->

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { mountFigures } from '../.vitepress/theme/neteq/demos/main.ts'
import '../.vitepress/theme/neteq/figures.css'

const article = ref<HTMLDivElement | null>(null)
let unmountFigures: (() => void) | undefined
onMounted(() => {
	if (article.value) unmountFigures = mountFigures(article.value)
})
onBeforeUnmount(() => unmountFigures?.())
</script>

<div ref="article" class="neteq-article">

In my [DTLS blog post](https://joturk.net/posts/dtls) I said that for real-time
media “late is the same as lost”.

So how late is late? :)

At Upwork I was experimenting with [Opus Deep Redundancy
(DRED)](https://opus-codec.org/demo/opus-1.5/). Say I send you packets 39, 40,
41 and 42, and you only receive 42. With DRED you can actually get audio for
the other three out of 42 too!

Which is very useful if you're still waiting for 39. But what if you've
already played 42?

I wanted to control that part of playback for some of our users. Months after the experiment I ended up
porting [libwebrtc's NetEq](https://webrtc.googlesource.com/src/+/HEAD/modules/audio_coding/neteq/g3doc/index.md)
to TypeScript and building [stray](https://github.com/meowdia/stray), an audio
jitter buffer for the web.

If you just want to break it, [try it with your own voice](#lab). If you
want to use it, [here's the code](#use).

<details class="neteq-contents">
<summary>On this page</summary>

[[toc]]

</details>

## So why can't I just play the audio? {#why-playback}

Well, if you have a remote WebRTC track, you can!

```js
audio.srcObject = new MediaStream([track])
await audio.play()
```

The browser does all the stuff I'm going to talk about in this post for you.

But the browser's built-in player didn't support DRED, so I used
[WebRTC Encoded Transform](https://w3c.github.io/webrtc-encoded-transform/)
to get the audio packets *before* the browser decoded them.

Now I had to figure out *when* to play the audio. You'd run into the same
problem if you were writing a custom [Media over QUIC (MoQ)](https://datatracker.ietf.org/wg/moq/about/)
player and decoding the audio yourself.

So let's write a player. I'll send you 20 ms of audio every 20 ms. You
decode the packets as they arrive and put the samples in a queue. Every
10 ms you play the next 10 ms from the queue. If it's empty, play silence.

<div id="hear">

This is 8 seconds of [Monty explaining digital audio](https://xiph.org/video/vid2.shtml),
sent over some very bad simulated Wi-Fi and gave both players the exact
same packets. Press **just the stall**, then switch to **with stray** and
play it again. Listen to the part where he says “back to analog”.

<figure class="neteq-demo" id="fig-hear">
	<header>
		<h4>one network, two players</h4>
		<div class="row">
			<button type="button" class="primary" data-play="all">play</button>
			<button type="button" data-play="stall">just the stall</button>
			<fieldset class="segmented" aria-label="Which one to hear">
				<button type="button" data-track="0" aria-pressed="true">no jitter buffer</button>
				<button type="button" data-track="1" aria-pressed="false">with stray</button>
			</fieldset>
		</div>
	</header>
	<div class="lane">
		<div class="who"><b>no jitter buffer</b>packets in arrival order</div>
		<div class="plot screen"><canvas role="img" aria-label="The waveform played with no jitter buffer, with its silences shaded"></canvas></div>
	</div>
	<div class="lane">
		<div class="who"><b>with stray</b>our port of NetEq</div>
		<div class="plot screen"><canvas role="img" aria-label="The waveform NetEq played from the same packets"></canvas></div>
	</div>
	<div class="readout">
		<span class="label">no jitter buffer</span>
		<span><b data-out="silence">…</b>silent, nothing to play</span>
		<span><b data-out="missing">…</b>skipped</span>
		<span><b data-out="queueEnd">…</b>behind at the end</span>
	</div>
	<div class="readout">
		<span class="label">with stray</span>
		<span><b data-out="concealed">…</b>made up</span>
		<span><b data-out="neteqEnd">…</b>behind at the end</span>
	</div>
	<figcaption>The shaded parts are where the queue ran out of audio. You can switch players while the clip is playing.</figcaption>
</figure>

</div>

The first player skipped 720 ms. That's 36 packets. I only lost 19 on
the network. Where did the other 17 go?

## I sent you 41 before 42 {#problem}

In a WebRTC call you'd typically get one 20 ms [Opus](https://www.rfc-editor.org/rfc/rfc6716)
frame per [RTP](https://www.rfc-editor.org/rfc/rfc3550#section-5.1) packet.
RTP gives us a sequence number so we know which packet we're missing, and
a timestamp so we know where in the audio it belongs. I'm using raw audio
in the demos so we can play with the packets without needing an Opus decoder.

Press **send**. Then make 41 take 60 ms and send them again.

<figure class="neteq-demo" id="fig-pair">
	<div class="row controls">
		<button type="button" class="primary">send</button>
		<label class="slider" style="max-width:17rem">41 takes <output>40 ms</output><input type="range" min="25" max="90" step="5" value="40" aria-label="How long packet 41 takes to arrive, in ms"></label>
		<label class="check"><input type="checkbox">lose 41</label>
	</div>
	<div class="wire"></div>
	<div class="got"></div>
	<p class="status" data-out="verdict">…</p>
	<figcaption>The packets leave 20 ms apart. Every packet except 41 takes 25 ms. The small numbers show the time between arrivals in ms.</figcaption>
</figure>

In the first run, 41 took 40 ms to get to you and 42 took 25 ms. I sent them
20 ms apart and you got them 5 ms apart. This variation in delay is called
*jitter*.

In the second run you got 42 first. WebRTC usually sends RTP over UDP and
UDP is perfectly happy to deliver 40, 42, 41. I didn't want to play the end
of a syllable before the beginning, so once my very sophisticated player
queued 42 it just threw 41 away. That's what happened to the other 17 packets!

Which is kinda stupid, because you might still be listening to 40. We have
both 41 and 42, in time to play both, and we're dropping one of them.

<details class="neteq-contents">
<summary>Where did the 20 ms come from?</summary>

[20 ms of audio per packet is the default for Opus](https://www.rfc-editor.org/rfc/rfc7587#section-6.1).
You can ask for a different duration by setting [`ptime`](https://www.rfc-editor.org/rfc/rfc8866#section-6.4)
in your SDP.

```
a=rtpmap:111 opus/48000/2
a=fmtp:111 useinbandfec=1
```

So how do I know how much audio you actually sent me in each packet?

That's where the `48000` comes in. The [RTP clock for Opus](https://www.rfc-editor.org/rfc/rfc7587#section-4.1)
ticks 48,000 times a second, or 48 times every millisecond. Say I get
these two packets while you're talking.

```
packet 41    RTP timestamp 10000
packet 42    RTP timestamp 10960
```

That's 960 ticks between them. Divide by 48 and there's our 20 ms!
At 20 ms per packet you're sending me 50 packets a second.

Those 20 ms could be [one 20 ms frame or two 10 ms frames](https://www.rfc-editor.org/rfc/rfc7587#section-4.2).
I'm using one frame per packet in this post.

As for the rest of the SDP, `111` is the payload type we picked for Opus.
The [`2` is there even for mono](https://www.rfc-editor.org/rfc/rfc7587#section-7).
And `useinbandfec=1` tells you I can use [in-band FEC](#redundancy).
Your encoder decides when to include it.

</details>

<div id="neteq-players">

So I turned off packet loss and reordering. This time I made the network
hold on to 300 ms of audio and then deliver it all at once. You get
**every single packet, in order**. Play **what was heard** and look at
how far behind you are *after* the stall.

<fieldset class="neteq-demo row presets" id="problem-networks" aria-label="Network"></fieldset>

<figure class="neteq-demo" id="fig-queue">
	<header><h4>what comes out of a plain queue</h4></header>
	<div class="lane">
		<div class="who"><b>what was said</b><button type="button" class="small">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform of the sentence as it was said"></canvas></div>
	</div>
	<div class="lane">
		<div class="who"><b>what was heard</b><button type="button" class="small">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform the plain queue played, with its silences shaded"></canvas></div>
	</div>
	<div class="lane tall">
			<div class="who"><b>how far behind</b>speaking to playback</div>
		<div><canvas role="img" aria-label="A line chart of how far behind the speaker the listener is, over the call"></canvas></div>
	</div>
	<div class="readout">
		<span><b data-out="silence">…</b>silence mid-sentence</span>
		<span><b data-out="start">…</b>behind at the start</span>
		<span><b data-out="worst">…</b>at worst</span>
		<span><b data-out="end">…</b>at the end</span>
		<span><b data-out="dropped">…</b>dropped for arriving out of order</span>
	</div>
	<figcaption>The bottom line shows how far behind the speaker you are.</figcaption>
</figure>

You started 40 ms behind me. The network is fine again and somehow
you're still 330 ms behind me!

We ran out of audio and played silence. Once the packets arrived we had
about 300 ms queued up. Every 20 ms you play 20 ms and I send you another 20 ms.
How are you ever going to catch up with me?

<details class="neteq-contents">
<summary>See the packets pile up on the network</summary>

<figure class="neteq-demo" id="fig-flight">
	<header>
		<h4>packets on their way</h4>
		<label class="slider" style="max-width:20rem">move along the call<input type="range" min="0" max="7000" step="20" value="3200" aria-label="Where in the call to look"></label>
	</header>
	<div class="plot"><canvas style="height:236px" role="img" aria-label="Packets leaving the sender every 20 ms on the top line, and the times they arrive on the bottom line"></canvas></div>
	<div class="key">
		<span><i style="background:var(--op-normal)"></i>sent</span>
		<span><i class="dot" style="background:var(--lavender)"></i>arrived</span>
		<span><i class="dot" style="background:var(--pale)"></i>arrived after a later one</span>
		<span><i style="background:#eb626355"></i>✕ lost</span>
	</div>
	<div class="readout">
		<span class="label">whole call</span>
		<span><b data-out="lost">…</b>lost</span>
		<span><b data-out="reordered">…</b>out of order</span>
		<span><b data-out="spread">…</b>transit, fastest to slowest</span>
	</div>
	<figcaption>Each line connects a packet to its arrival. Point at a packet to see how long it took.</figcaption>
</figure>

</details>

## Fine, I'll add a jitter buffer {#wait}

Say 40 is the first packet I send you. It takes 30 ms to get to you.
If you play it right away, 20 ms later you're done with 40 and you need
41. That's 50 ms into the call.

What if you give me a **60 ms head start**? You get 40 at 30 ms but you
wait until 90 ms to start playing it. Meanwhile I'm still sending you a
packet every 20 ms.

| Packet | Sent | Arrives | Plays |
| --- | --- | --- | --- |
| 40 | 0 ms | 30 ms | 90 ms |
| 41 | 20 ms | **100 ms** | **110 ms** |
| 42 | 40 ms | 70 ms | 130 ms |

Look at 41. It showed up after 42, a whole 50 ms after you would've
needed it. But now you're *still playing 40*! We keep the packets sorted
by timestamp, so we can slip 41 in front of 42.

You only wait those 60 ms **once**, at the start. That buys every packet
an extra 60 ms to get here. It also means you're now 90 ms behind me.

So how much of that 300 ms stall did we fix?

Try <a href="#fig-fixed" data-network="stall">**A 300 ms stall**</a> with
a 60 ms buffer, then drag the wait up to 300 ms.

<figure class="neteq-demo" id="fig-fixed">
	<header>
		<h4>a buffer that waits a fixed time</h4>
		<label class="note">network <select aria-label="Network for the queue and fixed buffer"></select></label>
	</header>
	<div class="row">
		<label class="slider" style="max-width:22rem">wait <output data-out="delay">60 ms</output><input type="range" min="0" max="400" step="10" value="60" aria-label="How long the buffer waits, in ms"></label>
	</div>
	<div><canvas style="height:170px" role="img" aria-label="A histogram of how much later than the fastest packet each packet arrived, with the chosen wait marked"></canvas></div>
	<div class="lane">
		<div class="who"><b>what was heard</b><button type="button" class="small" data-play="wait">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform a fixed buffer played, with a hole for every late or lost packet"></canvas></div>
	</div>
	<div class="key">
		<span><i style="background:#ad46148c"></i>arrived too late</span>
		<span><i style="background:#656a7870"></i>lost</span>
	</div>
	<div class="readout">
		<span><b data-out="late">…</b>arrived too late</span>
		<span><b data-out="lost">…</b>lost on the network</span>
		<span><b data-out="gaps">…</b>silence</span>
		<span><b data-out="total">…</b>from sender to playback</span>
	</div>
	<div class="row" style="margin-top:0.8rem">
		<button type="button" class="small" data-do="shortest">use shortest wait</button>
		<span class="note" role="status" data-out="verdict"></span>
	</div>
	<figcaption>Each bar counts packets by how much longer they took than the fastest one. We can cheat and look at the whole call to find the shortest wait that saves every late packet. A live player can't.</figcaption>
</figure>

At 60 ms we missed 13 packets. At 300 ms we missed zero. Yay fixed it!

Now leave it at 300 ms and switch to <a href="#fig-fixed" data-network="clean">**A good network**</a>.

</div>

You're still 330 ms behind me. If I ship this to everyone, even two people
on a perfectly good network have to wait an extra 600 ms between one of them
asking a question and hearing the answer. And if we're on a video call, I
either have to delay the video too or you get to see my mouth move before
you hear me.

Press **use shortest wait**. On this network even 20 ms would've been enough.

## How much should I buffer then? {#delay}

Let's say we start 40 ms on a good network and 120 ms when
I started losing packets. Then I needed rules for when to go from 40 to 120,
when to go back to 40, etc.

Also, if I lose a packet and you're never going to receive it, what exactly
did we gain by waiting another 80 ms? :)

What I actually want to know is, if I wait another 20 ms, how many more
packets will I get to play? That's going to be different for each one of
you, and for the same person five minutes into a call.

This is what an *adaptive jitter buffer* does. Here's how NetEq picks its
**target delay**, the extra time it would like to have for packets to arrive.

Press **run** and watch how long it takes the dark line to come back down.

<figure class="neteq-demo" id="fig-delay">
	<header>
		<h4>three minutes, the network gets worse then better</h4>
		<div class="row">
			<button type="button" class="primary">run</button>
			<label class="note">cover <select aria-label="Share of half-second peak delays to cover">
				<option value="0.9">90%</option>
				<option value="0.95" selected>95% (default)</option>
				<option value="0.99">99%</option>
			</select></label>
		</div>
	</header>
	<div class="plot"><canvas tabindex="0" style="height:240px" role="img" aria-label="How late each packet was over three minutes, and the target delay NetEq chose"></canvas></div>
	<div class="key">
		<span><i class="dot" style="background:#c4a8ea66"></i>how late each packet was</span>
		<span><i class="dot" style="background:var(--lavender);width:0.7em;height:0.7em"></i>worst per half second</span>
		<span><i class="line" style="border-color:var(--pale)"></i>the target</span>
	</div>
	<h4 style="margin-top:1.2rem">the histogram at <span data-out="time">…</span></h4>
	<canvas style="height:216px" role="img" aria-label="The histogram of lateness at the chosen moment, with its running total and the bucket the target is read from"></canvas>
	<div class="key">
		<span><i style="background:var(--lavender)"></i>in time if NetEq waits the target</span>
		<span><i style="background:var(--op-expand)"></i>too late even then</span>
		<span><i class="line" style="border-color:var(--pale)"></i>running total</span>
	</div>
	<dl class="delay-stats">
		<div><dt>worst in 0.5 s</dt><dd data-out="added">…</dd></div>
		<div><dt>histogram weight</dt><dd data-out="weight">…</dd></div>
		<div><dt>target delay</dt><dd data-out="target">…</dd></div>
		<div><dt>set by</dt><dd data-out="rule">…</dd></div>
	</dl>
	<figcaption>Drag along the top chart to see what NetEq knew at that point in the call.</figcaption>
</figure>

Five seconds into the bad part we're already aiming for 120 ms. We don't get
back down to 20 ms until ~168 seconds into the call. The network was bad
for 40 seconds and we kept paying for it for another 98 seconds!

NetEq doesn't know what time it is on my end. But if two packets are 20 ms
apart according to their RTP timestamps and arrive 40 ms apart, the second
one took 20 ms longer to get to you. So it can compare each packet to the
fastest in-order packet it's seen in the last two seconds.

Roughly every half second it takes the worst of those delays and adds it to
a histogram, the bar chart below the line. By default it tries to cover
95% of those peaks, giving more weight to recent ones. Change **cover** to
99% in the demo and even at the end of the three minutes it still wants
100 ms.

<details class="neteq-contents">
<summary>Make one packet really late and see what it does to the histogram</summary>

Click **41** twice to make it 60 ms late, then **add it to the histogram**.
Now add 20 calm half seconds twice and try adding that same delay again.

<figure class="neteq-demo" id="fig-late">
	<header>
		<h4>from late packets to a target</h4>
		<button type="button" data-do="reset">start over</button>
	</header>
	<div class="row">
		<span class="note">add another 20 ms to</span>
		<span class="segmented" data-out="hold"></span>
	</div>
	<canvas style="height:262px" role="img" aria-label="Packets 40 to 45, each with where it was due and where it landed"></canvas>
	<p data-out="reading" style="margin:0.6rem 0 0.7rem">…</p>
	<div class="row">
		<button type="button" data-do="add" class="primary">add it to the histogram</button>
		<button type="button" data-do="calm">add 20 calm half seconds</button>
	</div>
	<p class="note" data-out="said" role="status" style="margin:0.5rem 0 0.4rem"></p>
	<canvas style="height:206px" role="img" aria-label="The histogram of worst lateness, in 20 ms buckets, with its running total and the target"></canvas>
	<div class="readout">
		<span><b data-out="count">…</b>in the histogram</span>
		<span>next one counts for <b data-out="weight" style="margin-left:0.32em">…</b></span>
		<span><b data-out="target">…</b>target</span>
	</div>
	<figcaption>The dashed line is where a packet as fast as 40 would land, and a held-up packet holds up the ones behind it.</figcaption>
</figure>

On a new call the first observation sets the target all by itself. After
those 40 calm half seconds, the next one counts for ~4.8%. One bad interval
fits in the 5% we're willing to miss. Add another one and the target jumps.

We start with an 80 ms target. The histogram has 100 buckets, 20 ms each.
For the first few entries NetEq gives the new value a lot of weight. The
fourth gets half of it. Eventually each new entry gets about 1.7%.

Reordered packets get their own calculation. By default NetEq is willing to
add 20 ms to save one percentage point of loss due to reordering. The higher
of the two targets wins. You can [change those defaults](#delay-settings).

</details>

## But 41 still isn't here {#deadline}

Remember our [60 ms head start](#wait)? You started playing 40 at 90 ms
and 41 showed up at 100 ms. What if this time it's 110 ms and you have
42 but 41 still isn't here?

Maybe it'll show up 5 ms from now, maybe it'll never get here. Either way
you've finished playing 40 and your sound card needs more samples *now*.
What do I give it?

That's our **deadline**. I can keep changing a variable called `targetDelay`
all I want. I still owe you audio.

If you tried **A 200 ms outage** in the [fixed buffer](#wait), you'll have
seen a gap even with the slider all the way up at 400 ms. Ten packets are
gone. You can leave this tab open until tomorrow and they'll still be gone.

### Can I just play silence? {#conceal}

That's what our first jitter buffer would do. Play 20 ms of silence
and start 42 at 130 ms anyway.

Try it! Drop three packets in the middle of a word and press **with a hole
instead**. Then press **hear it**.

<figure class="neteq-demo" id="fig-conceal">
	<header><h4>drop a few packets mid-word</h4></header>
	<div class="row">
		<label class="slider">lost in a row <output data-out="lost">…</output><input type="range" min="1" max="30" step="1" value="3" aria-label="How many packets in a row are lost"></label>
		<label class="slider">where in the sentence<input type="range" min="300" max="8000" step="20" value="4160" aria-label="Where in the sentence the loss is, in ms"></label>
	</div>
	<div class="lane tall">
		<div class="who"><b>what was sent</b>shaded packets never arrive</div>
		<div class="plot"><canvas role="img" aria-label="The waveform that was sent, with the lost packets shaded"></canvas></div>
	</div>
	<div class="lane tall">
		<div class="who"><b>what NetEq played</b>faint trace is what was lost
			<button type="button" class="small">hear it</button>
			<button type="button" class="small">with a hole instead</button>
		</div>
		<div class="plot"><canvas role="img" aria-label="The waveform NetEq played across the loss, with the made-up and blended parts marked"></canvas></div>
	</div>
	<div class="key">
		<span><i style="background:var(--op-expand)"></i>Expand (concealed)</span>
		<span><i style="background:var(--op-merge)"></i>Merge (cross-faded)</span>
		<span><i style="background:var(--lavender)"></i>Normal (decoded)</span>
	</div>
	<div class="readout">
		<span><b data-out="expand">…</b>of Expand</span>
		<span><b data-out="merge">…</b>of Merge</span>
	</div>
	<figcaption>Both buttons play the same part of the sentence. “With a hole instead” fills the missing audio with silence.</figcaption>
</figure>

If I'm saying “aaaaa” and you miss 20 ms in the middle, you can make a
pretty educated guess as to what I was saying in those 20 ms :)

This is called *packet loss concealment* (PLC). Your codec might already do
it. If it doesn't, NetEq has an operation called **Expand**. It looks at the
last bit of audio it played, finds a part that repeats and keeps it going.
An “s” is mostly hiss, so for that it generates noise that sounds similar
to what it just heard. Most speech is a mix of the two.

Now If you lose 15 packets. At some point You probably done saying “aaaaa”, so
Expand gradually gives up and fades out. There's no way it can know what
word you said next.

### Is 41 lost yet? {#inside-decide}

Now for the weird part. Set 41 to **25 ms** late. NetEq has already started
making up audio for 41. Then 41 actually arrives. Do we throw it away?

<figure class="neteq-demo" id="fig-gap">
	<header>
		<h4>how late can 41 be?</h4>
		<button type="button" class="listen">hear it</button>
	</header>
	<div class="row">
		<label class="slider">41 late by <output data-out="late">25 ms</output><input type="range" min="0" max="80" step="5" value="25" aria-label="How late packet 41 arrives, in ms"></label>
		<label class="slider">min delay <output data-out="min">none</output><input type="range" min="0" max="100" step="20" value="0" aria-label="NetEq's minimum delay, in ms"></label>
		<label class="check"><input type="checkbox">41 never arrives</label>
	</div>
	<div class="plot"><canvas style="height:190px" role="img" aria-label="Packets 39 to 46 as they arrived, and what NetEq played in each 10 ms"></canvas></div>
	<p data-out="verdict" style="margin:0.7rem 0 0.2rem">…</p>
	<figcaption>Each line goes from the arrival of a packet to when you hear it. The longer the line, the longer it waited.</figcaption>
</figure>

We played ~4 ms of made-up audio, then **played 41 from the beginning**.
We met the deadline for those samples and bought ourselves enough time for
the whole packet to make it!

An on-time packet waits ~28 ms in this example. So why did we need to make
anything up at 25 ms? NetEq produces audio 10 ms at a time. It had to finish
a block that included the beginning of 41 before 41 got here.

Move it to **45 ms**. We've already moved on to 42. This time 41 really is
too late and gets discarded. Now set **min delay** to **60 ms** and make
41 **50 ms** late. We play the whole thing, but look at how long 40 had to
wait too.

That setting puts a lower bound on the *target*. It doesn't start a 60 ms
timer every time we receive a packet.

<details class="neteq-contents">
<summary>How do we join the made-up audio to the real audio?</summary>

When 41 makes it we can go back to **Normal** and fade into 41. When we
move on to 42 we use **Merge**. Imagine ending the made-up audio at the top
of a wave and starting the real audio at the bottom. You'd hear a click.
Merge slides the two against each other to find a better place to join,
matches their volume and fades one into the other.

We can also move on to 42 early if we have more than 50 ms over the target
buffered. And after a long loss we sometimes do the opposite. If we've
already faded below half volume and have less than half the target buffered,
we keep concealing a little longer. Otherwise we might start playing a word
only to run out of audio in the middle of it again.

Expand takes the last 32 ms of speech and slides a copy against itself, looking
for a pitch period between 2.5 and 15 ms. It searches a 4 kHz copy first, then
refines the match at the original sample rate. A sustained “ah” often repeats
100 to 250 times a second while an “s” is mostly hiss, so the strength of the
match tells Expand how much repeated voice to mix with noise. The noise comes
from a fixed table, filtered to match the last 20 ms of audio. Expand joins the
result with a 0.625 ms cross-fade and keeps generating a period at a time until
it has enough to play.

When 41 makes it, Normal blends one more piece from Expand into the first
millisecond of the decoded frame, then ramps the voice back up within about 32
ms. Any other time, Normal just copies samples.

Merge searches up to one pitch period (15 ms at most) at 4 kHz, matches the
volume, overlaps the best join for up to 7.5 ms, and brings the volume back
within about 31 ms.

</details>

## How do I add 20 ms to a call that's already running? {#operations}

Say everything's arriving fine now. You have two packets of my voice
buffered (40 ms), but NetEq just changed its mind and wants three (60 ms).
Where do you get the extra packet?

Well, you could stop playing for 20 ms and wait for me to send it. We just
spent all this time trying to get rid of holes in the audio and now we're
adding one ourselves lol.

What if you play my voice a little slower? Say you take 120 ms to play
the next five packets (100 ms of audio). In those 120 ms I sent you *six*
packets. You played five. There's your extra packet!

And when you want to catch up, play six in the time it takes me to send five.

### I'd like to still sound like me {#audio-basics}

So how do you actually play my voice slower?

Put a finger on your throat and say “aaaaa”. That buzz is your vocal folds
vibrating, and a mic picks up the changes in air pressure they make. Plot
those changes over time and you get a **waveform**. For a vowel like “aaaaa”
you'll see pretty much the same shape over and over. Say it louder and the
peaks get taller. Say it at a higher pitch and the shape repeats faster.

Your mic turns those changes in pressure into a voltage. The recorder
measures that voltage and writes down a number. Measures it again, writes
down another number. Each number it writes down is a **sample**. At a
**sample rate** of 48 kHz the recorder does that 48,000 times a second.
So for just one of our 20 ms packets it's already written down 960 numbers!

To play my voice back, you read those numbers at the same rate and use them
to move your speaker cone in and out. So why can't you just read them a
little slower?

Try **200 Hz**, then **400 Hz**. I used a tone here so it's easier to see
where the shape repeats.

<figure class="neteq-demo" id="fig-basics">
	<header>
		<h4>one 20 ms slice of a tone</h4>
		<fieldset class="segmented" aria-label="Choose a pitch and listen">
			<button type="button" value="200" aria-pressed="true">200 Hz</button>
			<button type="button" value="400" aria-pressed="false">400 Hz</button>
		</fieldset>
	</header>
	<canvas style="height:5.5rem" role="img" aria-label="A 200 Hz tone repeats four times in 20 ms."></canvas>
	<figcaption><output>4 cycles × 240 samples each = 960 samples.</output> Each button plays one second of it.</figcaption>
</figure>

See how those 960 samples draw the same shape four times for the first
tone? Each repeat is one *cycle*. That's one cycle every 5 ms, or 200
cycles a second (200 Hz).

Read those same samples twice as fast and all four cycles fit in 10 ms.
That's 400 Hz. You get the second tone! You also changed the **pitch**.
Go the other way and my “aaaaa” sounds deeper.

But what if you play one whole cycle of my “aaaaa” twice? If it was
repeating every 5 ms, it *still* repeats every 5 ms. You just made my
“aaaaa” 5 ms longer without changing my pitch. Do that four times over
the course of the call and there's the extra 20 ms we wanted!

You can also skip a cycle to catch up. That's the idea behind
*time stretching*.

<div id="stretch-comparison" class="vp-raw">

Listen to [**original**](#stretch-original), then [**change speed**](#stretch-speed)
and [**time stretch**](#stretch-time). I made the last two take exactly as
long to play. Which one still sounds like Monty? Switch to
[**PreemptiveExpand**](#stretch-expand) and try it again.

<figure class="neteq-demo" id="fig-stretch">
	<header>
		<h4>what a stretch does to 30 ms</h4>
		<fieldset class="segmented" aria-label="Which operation">
			<button type="button" data-kind="accelerate" aria-pressed="true">Accelerate (cut a period)</button>
			<button type="button" id="stretch-expand" data-kind="preemptiveExpand" aria-pressed="false">PreemptiveExpand (repeat one)</button>
		</fieldset>
	</header>
	<div class="row">
		<button type="button" id="stretch-original" class="listen">original</button>
		<button type="button" id="stretch-speed" class="listen">change speed</button>
		<button type="button" id="stretch-time" class="listen">time stretch</button>
		<span class="note" data-out="length" style="flex:1 1 100%;min-height:1.7em"></span>
	</div>
	<div class="plot"><canvas tabindex="0" style="height:112px;cursor:ew-resize" role="slider" aria-label="Position in the original sentence" aria-valuemin="0"></canvas></div>
	<div class="key">
		<span><i style="background:var(--pale)"></i>the 30 ms shown below</span>
		<span>a mark means we can stretch here, a faint one means quiet audio</span>
	</div>
	<canvas style="height:260px;margin-top:0.9rem" role="img" aria-label="The 30 ms going in with the two pitch periods that are compared, and what comes out"></canvas>
	<p data-out="verdict" style="margin-bottom:0.2rem">…</p>
	<div class="readout">
		<span><b data-out="period">…</b>pitch period</span>
		<span><b data-out="pitch">…</b>pitch</span>
		<span><b data-out="alike">…</b>correlation</span>
		<span><b data-out="share">…</b>stretchable</span>
	</div>
	<figcaption>Click, drag or use the arrow keys to jump around as you listen. Pause and hover to inspect 30 ms without losing your place.</figcaption>
</figure>

</div>

I exaggerated this a lot by doing it everywhere I could. On a call we
usually leave at least 50 ms between edits.

Move across the waveform. On a vowel the two highlighted parts look almost
identical. On an “s” they probably don't, so we'd rather leave that part
alone. The *correlation* is how similar they are. 1 is a perfect match.

Once we have a good match, we overlap the two pieces and fade from one to
the other. This is the idea behind [WSOLA](https://sps.ewi.tudelft.nl/Education/courses/ee4c03/assignments/audio_lpc/roelands93icassp.pdf)
(waveform similarity based synchronized overlap-add).

If I have too much audio buffered, I can skip a pitch period to catch up.
NetEq calls that **Accelerate**. If I'm running low, I can do the opposite
and repeat one. That's **PreemptiveExpand**.

Why *preemptive*? Because I'm still playing 40! I can make it last a few
more milliseconds and give 41 a chance to get here.

But if I've already finished playing 40 and 41 still isn't here? Now I
have nothing left to stretch. That's when **Expand** has to make something up.

Remember the [first demo](#hear)? stray actually finished **further**
behind the speaker than the plain queue, 274 ms vs 100 ms. The queue
caught up by throwing away parts of words. NetEq saw how late the packets
were and decided it was worth staying further behind.

<details class="neteq-contents">
<summary>When does NetEq decide to speed up or slow down?</summary>

NetEq compares where we're playing to how soon the audio could've arrived
based on the fastest recent packets. Below the target it can try
PreemptiveExpand. It leaves some room above the target too, so we don't
immediately undo the stretch we just did.

The cycle NetEq looks for, the pitch period, is between 2.5 and 15 ms long. It
searches a 4 kHz copy of the first channel, then, back at the original sample
rate, it compares the periods on either side of the midpoint. For ordinary
voiced speech it wants a correlation above 0.9, and both stereo channels get the
same edit.

NetEq can try Accelerate once the delay reaches the target plus the worst
in-order lateness in the last two seconds plus 20 ms. Ordinary edits have
a 50 ms cooldown. At four times that upper limit, NetEq skips the cooldown.
With `fastAccelerate` it also accepts correlations above 0.5 and can cut as many
periods as fit in 15 ms.

Quiet background audio gets a pass even without a good pitch match. Music
can be trickier. If you repeat the beginning of a drum hit you might end up
hearing two hits. You can [replace the stretchers](#customization) in stray.

</details>

## Anyway, wasn't this about DRED? {#redundancy}

We're finally back to what I wanted to test.

[Opus in-band FEC](https://www.rfc-editor.org/rfc/rfc6716#section-2.1.7)
(forward error correction) lets me include a lower quality version of 41's
audio in 42. So if we lose 41 but we already have 42, we can ask the decoder
to get 41 out of it.

But what if we lose 41 *and* 42? There goes our backup of 41 too.

A lot of our users had really horrible internet, think 3G, the audio would cut out mid-sentence whenever they
lost a bunch of packets in a row.

That's what got me interested in [DRED](https://opus-codec.org/demo/opus-1.5/).
A single packet can carry enough information to reconstruct up to a second
of earlier speech. So we could actually get the audio for both 41 and 42
out of 43!

Here's the part that bit me. Say I lose 10% of my packets but the other 90%
all arrive on time. How late are my packets as far as the [delay
manager](#delay) is concerned?

0 ms.

The packets I lost never made it into the histogram! And the packets carrying
the redundant audio are arriving perfectly on time **for their own timestamps**.

NetEq does something really nice here. Say 41 is missing and 42 has a
backup. We give the backup 41's timestamp and 42's arrival time. All of a
sudden we have an observation for 41 and it's ~20 ms late. Now the delay
manager has a reason to wait for it. In stray we do that for the missing
frames your decoder tells us it can recover.

Try it with one backup per packet. I'm cheating a little here and giving the
demo decoder a full copy of the samples. We're testing whether it gets to use
them. There's no Opus or DRED running on this page.

<figure class="neteq-demo" id="fig-fec">
	<header><h4>each packet carries a copy of the one before</h4></header>
	<div class="lane tall">
		<div class="who"><b>without redundancy</b><button type="button" class="small" data-play="0">play</button></div>
		<div class="plot"><canvas role="img" aria-label="What NetEq played without redundancy, with the made-up parts marked"></canvas></div>
	</div>
	<div class="lane tall">
		<div class="who"><b>with redundancy</b><button type="button" class="small" data-play="1">play</button></div>
		<div class="plot"><canvas role="img" aria-label="What NetEq played with redundancy, with the made-up parts marked"></canvas></div>
	</div>
	<div class="key">
		<span>rows from the top</span>
		<span><i style="background:var(--op-expand)"></i>Expand (concealed)</span>
		<span><i style="background:var(--op-merge)"></i>Merge (cross-faded)</span>
	</div>
	<div class="readout">
		<span><b data-out="lost">…</b>lost</span>
		<span><b data-out="without">…</b>made up, no copies</span>
		<span><b data-out="with">…</b>made up, with copies</span>
		<span><b data-out="recovered">…</b>recovered from a copy</span>
	</div>
	<figcaption>Both players get the same packets. The marks show where we still had to make up audio.</figcaption>
</figure>

We got 24 of the 26 lost packets back. If you were wondering why I'd want
to *increase* the delay for some users, imagine you're watching a stream of
our call and the video is already 100 ms behind the audio. I can use that
time to wait for backups and sync my voice with my face in the process.

<details class="neteq-contents">
<summary>How do I tell stray what's in 42?</summary>

Your decoder knows what's in the payload. Tell `push` how many preceding
frames it can reconstruct, then provide `recover` to decode one when needed.
Here's an example for one frame of FEC, where `codec` is your own Opus wrapper.

```ts
const decoder: Decoder<Uint8Array> = {
  decode: (payload) => [codec.decode(payload)],
  // The audio of the packet before this one, from the copy this one carries.
  recover: (payload, back) => (back === 1 ? [codec.decodeFec(payload)] : undefined),
};

const player = new Stray({ decoder, sampleRate: 48000 });
player.push(payload, timestamp, { redundancy: codec.hasFec(payload) ? 1 : 0 });
```

For DRED we might be able to go back 50 frames. We don't want to decode
all 50 every time we get a packet! stray only queues backups for the gaps
it can still fill. If the original and the backup are both waiting when we
need one, we pick the original.

</details>

### Why don't you just ask me to resend it? {#retransmissions}

You can! I really like a slide in [Andy Yang's RTC@Scale
talk](https://atscaleconference.com/videos/making-meta-rtc-audio-more-resilient-andy-yang/)
comparing three ways of recovering audio in WebRTC. I made it interactive
so you can try losing the same packets with each one.

- With **NACK** you tell me you missed 41 and I send it again.
- With **in-band FEC** I already sent you some audio for 41 in 42.
- With [**RED**](https://www.rfc-editor.org/rfc/rfc2198) I can include
  several older frames in each packet. Here I'm sending full copies.

Try increasing the round trip time for NACK from 60 to 140 ms. I'm even
assuming every single retransmission makes it to you.

<figure class="neteq-demo" id="fig-recover">
	<header>
		<h4>getting <span data-out="which">41 and 42</span> back</h4>
		<div class="row">
			<span class="note">packets lost</span>
			<fieldset class="segmented" aria-label="How the losses come">
				<button type="button" data-burst="1" aria-pressed="false">one at a time</button>
				<button type="button" data-burst="2" aria-pressed="true">in pairs</button>
				<button type="button" data-burst="3" aria-pressed="false">in threes</button>
			</fieldset>
		</div>
	</header>
	<div class="methods"><table>
		<thead>
			<tr><th scope="col">draw</th><th scope="col">lost, but played</th><th scope="col">made up</th><th scope="col">plays behind</th><th scope="col">sent extra</th><th scope="col">listen</th></tr>
		</thead>
		<tbody>
			<tr data-lane="none">
				<th scope="row"><button type="button" aria-pressed="false">nothing</button><span>lost is lost</span></th>
				<td data-out="back">…</td>
				<td data-out="madeUp">…</td>
				<td data-out="behind">…</td>
				<td data-out="sent">nothing</td>
				<td><button type="button" class="small" aria-label="play the call with nothing">play</button></td>
			</tr>
			<tr data-lane="nack">
				<th scope="row"><button type="button" aria-pressed="false">NACK</button><span>receiver asks again</span></th>
				<td data-out="back">…</td>
				<td data-out="madeUp">…</td>
				<td data-out="behind">…</td>
				<td data-out="sent">…</td>
				<td><button type="button" class="small" aria-label="play the call with NACK">play</button></td>
			</tr>
			<tr data-lane="fec">
				<th scope="row"><button type="button" aria-pressed="false">In-band FEC</button><span>copy of the one before</span></th>
				<td data-out="back">…</td>
				<td data-out="madeUp">…</td>
				<td data-out="behind">…</td>
				<td data-out="sent">a copy in every packet</td>
				<td><button type="button" class="small" aria-label="play the call with in-band FEC">play</button></td>
			</tr>
			<tr data-lane="red">
				<th scope="row"><button type="button" aria-pressed="false">RED</button><span>copies of the last few</span></th>
				<td data-out="back">…</td>
				<td data-out="madeUp">…</td>
				<td data-out="behind">…</td>
				<td data-out="sent">…</td>
				<td><button type="button" class="small" aria-label="play the call with RED">play</button></td>
			</tr>
		</tbody>
	</table></div>
	<div class="row" style="margin-top:0.8rem">
		<label class="slider">round trip, NACK row <output data-out="rtt">60 ms</output><input type="range" name="rtt" min="20" max="240" step="20" value="60" aria-label="Round-trip time for a retransmission, in ms"></label>
		<label class="slider">copies per packet, RED row <output data-out="copies">2</output><input type="range" name="copies" min="1" max="3" step="1" value="2" aria-label="How many earlier packets each RED packet carries"></label>
	</div>
	<p data-out="how" style="margin:0.8rem 0 0.5rem">…</p>
	<div class="plot"><canvas style="height:200px" role="img" aria-label="The packets around the loss as they arrived, and what NetEq played"></canvas></div>
	<div class="readout">
		<span><b data-out="lost">…</b>lost over the call</span>
	</div>
	<figcaption>Pick a row to see one loss up close. The tabs are copies. “Plays behind” is the average delay relative to the fastest recent packets.</figcaption>
</figure>

At 60 ms we get 18 out of 26 back. At 140 ms we only get **4**. I resent
all 26 packets and you got every single one of them!

But how did you find out 41 and 42 were missing? You got 43. That's
already ~40 ms after you expected 41, *before* you even ask me to resend it.
And the retransmissions themselves can convince NetEq to wait longer. In
the 60 ms run the average playout delay goes from 42 ms to 119 ms.

Now compare FEC with RED. With one backup in 43 we can only get 42 back.
With two we get both 41 and 42 back. In this run we went from saving 12
out of 26 to saving 24, at the cost of sending three frames in every packet.

## I didn't lose anything, I just stopped talking {#dtx}

There's one more way to reproduce packet loss with a perfectly good
network. Stop sending packets :)

With *discontinuous transmission* (DTX), Opus can skip sending most of
the packets while I'm quiet. Every now and then you get a small packet
that lets your decoder generate background sound, aka *comfort noise*.

I ran the same packets through NetEq twice. In the last row I “forgot”
to tell it the sender was using DTX.

<figure class="neteq-demo" id="fig-dtx">
	<header><h4>one pause, two ways to report it</h4></header>
	<div class="lane tall">
		<div class="who"><b>what was sent</b>a DTX packet now and then in a pause<button type="button" class="small" data-play="source">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform of the call, with the pauses shaded and a mark under it for every packet that was sent"></canvas></div>
	</div>
	<div class="lane tall">
		<div class="who"><b>what NetEq played</b>the small packets pushed as DTX<button type="button" class="small" data-play="0">play</button></div>
		<div class="plot"><canvas role="img" aria-label="What NetEq played, with the comfort noise marked"></canvas></div>
	</div>
	<div class="lane tall">
		<div class="who"><b>not marked as DTX</b>same packets, pushed as speech<button type="button" class="small" data-play="1">play</button></div>
		<div class="plot"><canvas role="img" aria-label="What NetEq played when the small packets were pushed as speech, with the made-up and blended parts marked"></canvas></div>
	</div>
	<div class="key">
		<span>under the sender</span>
		<span><i style="background:var(--op-normal)"></i>a speech packet</span>
		<span><i style="background:var(--op-cng)"></i>a DTX packet</span>
		<span><i style="background:#656a7833"></i>a pause, nothing else sent</span>
	</div>
	<div class="key">
		<span>under NetEq, top row first</span>
		<span><i style="background:var(--op-cng)"></i>codec comfort noise</span>
		<span><i style="background:var(--op-expand)"></i>Expand (concealed)</span>
		<span><i style="background:var(--op-merge)"></i>Merge (cross-faded)</span>
	</div>
	<div class="readout">
		<span class="label">sender</span>
		<span><b data-out="sent">…</b>sent</span>
		<span><b data-out="pauses">…</b>paused</span>
	</div>
	<div class="readout">
		<span class="label">NetEq</span>
		<span><b data-out="noise">…</b>comfort noise</span>
		<span><b data-out="concealed">…</b>taken for loss</span>
		<span><b data-out="later">…</b>most speech moved, vs DTX off</span>
	</div>
	<div class="readout">
		<span class="label">not marked as DTX</span>
		<span><b data-out="wrong">…</b>taken for loss</span>
	</div>
	<figcaption>The marks under the top waveform are the packets the sender actually sent.</figcaption>
</figure>

Zero packets lost, ~750 ms of loss concealment. We spent all that time
trying to guess what I said when I wasn't saying anything!

<details class="neteq-contents">
<summary>How do I handle a pause in stray?</summary>

Mark DTX packets when you push them. stray treats the decoded audio as
comfort noise and asks the codec for more while you're quiet. Without a
`comfortNoise` callback it fills the pauses with silence.

```ts
const decoder: Decoder<Uint8Array> = {
  decode: (payload) => [codec.decode(payload)],
  // Called while the sender is quiet, for the noise to play.
  comfortNoise: (samples) => [codec.comfortNoise(samples)],
};

const player = new Stray({ decoder, sampleRate: 48000 });
player.push(payload, timestamp, { dtx: codec.isDtx(payload) });
```

In this demo I start skipping packets after 200 ms of quiet and send an
update every 400 ms. When speech comes back, NetEq can keep playing noise
until at least half its target has built up. If even the noise updates
stop for about a second, it goes back to concealment.

</details>

## Try breaking it with your own voice {#lab}

If you're tired of listening to Monty, record yourself saying something
or pick a file. It all runs in your browser.

Try **Packet loss** and turn on **copy in the next packet**. Watch how much
audio we had to make up. Now turn off the copy and check **fill losses with
silence**. Same packets lost, very different sounding call.

<div id="neteq-lab">

<div class="neteq-demo lab-panel">
	<fieldset>
		<legend>network</legend>
		<div class="row presets" id="lab-networks"></div>
	</fieldset>
	<div id="lab-controls">
		<fieldset>
			<legend>the network</legend>
			<div class="row">
				<label class="slider">base transit <output for="lab-base"></output><input id="lab-base" name="base" type="range" min="0" max="200" step="5" value="40"></label>
				<label class="slider">jitter <output for="lab-jitter"></output><input id="lab-jitter" name="jitter" type="range" min="0" max="60" step="1" value="14"></label>
				<label class="slider">loss <output for="lab-loss"></output><input id="lab-loss" name="loss" type="range" min="0" max="30" step="1" value="4"></label>
				<label class="slider">out of order <output for="lab-reorder"></output><input id="lab-reorder" name="reorder" type="range" min="0" max="30" step="1" value="3"></label>
			</div>
		</fieldset>
		<fieldset>
			<legend>stray options</legend>
			<div class="row">
				<label class="slider">min delay <output for="lab-minDelay"></output><input id="lab-minDelay" name="minDelay" type="range" min="0" max="400" step="20" value="0"></label>
				<label class="slider">max delay <output for="lab-maxDelay"></output><input id="lab-maxDelay" name="maxDelay" type="range" min="0" max="600" step="20" value="0"></label>
			</div>
			<div class="row" style="margin-top:0.6rem">
				<label class="check"><input type="checkbox" name="fec">copy in the next packet</label>
				<label class="check"><input type="checkbox" name="noStretch">no time stretching</label>
				<label class="check"><input type="checkbox" name="fast">fast accelerate</label>
				<label class="check"><input type="checkbox" name="silent">fill losses with silence</label>
			</div>
		</fieldset>
	</div>
	<fieldset>
		<legend>audio</legend>
		<div class="row">
			<label class="button">choose a file<input class="visually-hidden" type="file" name="file" accept="audio/*"></label>
			<button type="button" data-do="record">record 6 seconds</button>
			<button type="button" data-do="reset">reset audio</button>
			<span class="note" data-out="source">default audio</span>
		</div>
		<p class="note" style="margin:0.5rem 0 0">Your audio stays in this tab. A file gets cut to its first 12 seconds.</p>
	</fieldset>
</div>

<figure class="neteq-demo" id="lab-figure">
	<header>
		<h4>two players, one network</h4>
		<div class="row">
			<label class="note">show <select name="view" aria-label="How much of the call to show">
				<option value="0" selected>the whole call</option>
				<option value="4000">4 seconds</option>
				<option value="2000">2 seconds</option>
				<option value="1000">1 second</option>
				<option value="400">0.4 seconds</option>
			</select></label>
			<input type="range" name="pan" min="0" max="1" step="0.002" value="0" aria-label="Move along the call" disabled>
			<span class="note" data-out="window" style="display:inline-block;min-width:9.5em"></span>
		</div>
	</header>
	<div class="lane" data-lane="sent">
		<div class="who"><b>sent</b>what was said<button type="button" class="small" data-play="sent">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform that was sent"></canvas></div>
	</div>
	<div class="lane" data-lane="queue">
		<div class="who"><b>no jitter buffer</b>a plain queue<button type="button" class="small" data-play="queue">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform a plain queue played"></canvas></div>
	</div>
	<div class="lane" data-lane="neteq">
		<div class="who"><b>stray</b>with the options above<button type="button" class="small" data-play="neteq">play</button></div>
		<div class="plot"><canvas role="img" aria-label="The waveform stray played"></canvas></div>
	</div>
	<div class="lane ops" data-lane="ops">
		<div class="who"><ul class="rows" aria-label="What each row of marks means"></ul></div>
		<div class="plot"><canvas role="img" aria-label="A row of marks for each operation NetEq used, over the call"></canvas></div>
	</div>
	<figcaption>Point at a gap to see which operation NetEq chose.</figcaption>
</figure>

<figure class="neteq-demo" id="lab-delay">
	<header><h4>delay over the call</h4></header>
	<canvas style="height:230px" role="img" aria-label="How late each packet was, the target delay, and the delay NetEq played at, over the call"></canvas>
	<div class="key">
		<span><i class="dot" style="background:var(--lavender)"></i>how late each packet was, by NetEq's measure</span>
		<span><i class="line" style="border-color:var(--pale)"></i>the target</span>
		<span><i class="line" style="border-color:var(--op-accelerate)"></i>how far behind NetEq played</span>
	</div>
	<details data-do="table">
		<summary>as a table</summary>
		<div class="table-wrap numbers" id="lab-delay-table">
			<table>
				<thead><tr><th>From</th><th>Worst lateness in the next half second</th><th>Target</th><th>Playout delay</th></tr></thead>
				<tbody></tbody>
			</table>
		</div>
	</details>
</figure>

<details class="neteq-contents">
<summary>What would I see in getStats()?</summary>

If you've used WebRTC's `getStats()` you'll recognize a few of these
counters. At 48 kHz, 960 concealed samples is 20 ms. In the table I
converted the sample counts to milliseconds for you.

<div class="table-wrap wide" id="lab-stats">
	<table>
		<thead><tr><th>What</th><th>Value</th><th>What it means</th></tr></thead>
		<tbody></tbody>
	</table>
</div>

</details>

</div>

## What happens when I push a packet into stray? {#inside}

So far I've been saying “when a packet arrives” a lot. But most of the
interesting stuff actually happens when you ask for audio.

<details class="neteq-contents" id="history">
<summary>A little bit of NetEq lore</summary>

NetEq is older than WebRTC. It came from Global IP Sound in Stockholm, a
company building software for internet phones. In 2003 Henrik Åström
described a playout controller that handled both delay and missing audio. The
idea is that if you stretch 20 ms of a vowel to 22 ms, you've given the next
packet another 2 ms to arrive without interrupting whoever's talking. You can
see the design in [Åström's workshop
slides](https://portal.etsi.org/stq/workshop2003/presentations2003/06henrikastrompresentation%20.pdf#page=6).

Global IP Sound later became Global IP Solutions (GIPS), and [Google bought GIPS
in June 2010](https://kistefos.no/portfolio/cases/global-ip-sound-gips/). The
next year Google [open-sourced
WebRTC](https://webrtc.github.io/webrtc-org/blog/2011/05/03/introducing-webrtc-an-open-realtime-communications-project.html)
with the GIPS voice engine inside, and that's how NetEq ended up in your
browser.

The original was C. `WebRtcNetEQ_RecIn` took a packet and `WebRtcNetEQ_RecOut`
gave back audio, [the 2011
header](https://webrtc.googlesource.com/src/+/77ae29bc8159630133704c15024a5cd6cd4f233e/modules/audio_coding/NetEQ/main/interface/webrtc_neteq.h#193).
The WebRTC team called the C++ rewrite NetEq4 and [removed the C version in
2014](https://webrtc.googlesource.com/src/+/c3e8abda7c97f568c9c8fc06b6d48b1fe4b65c33),
but those two calls survived into the C++ we ported for stray. They're
`insertPacket` and `getAudio` in our port.

</details>

### `insertPacket` {#inside-insert}

When you call `push`, we ask the decoder what frames are in the packet,
put them in a *packet buffer* sorted by timestamp and update the arrival
history. If we're still missing 41 and haven't played past it, a single
packet carrying 42 and a backup of 41 gives us two entries in there.

We've decoded exactly zero samples so far.

### `getAudio` {#inside-get}

Say you ask me for 10 ms. I have a 20 ms packet. What happens to the other
10 ms? Or the extra 5 ms I made by stretching a vowel?

We have a second buffer! This one's called the *sync buffer* and holds
decoded samples. Step through a few pulls with **+10 ms**, then switch to
**five at once**.

<figure class="neteq-demo" id="fig-tiny">
	<header>
		<h4>two buffers and a speaker</h4>
		<div class="row">
			<span class="note">packets arrive</span>
			<fieldset class="segmented" aria-label="How the packets arrive">
				<button type="button" data-scenario="steady" aria-pressed="true">one every 20 ms</button>
				<button type="button" data-scenario="burst" aria-pressed="false">five at once</button>
			</fieldset>
		</div>
	</header>
	<canvas style="height:150px" role="img" aria-label="Packets on their way, the packet buffer, the sync buffer and the speaker, as they are at the pull being looked at"></canvas>
	<div class="row" style="margin-top:0.7rem">
		<button type="button" data-do="back">−10 ms</button>
		<button type="button" data-do="forward" class="primary">+10 ms</button>
		<button type="button" data-do="play">play</button>
		<span class="note clock"></span>
	</div>
	<div class="plot" style="margin-top:0.7rem"><canvas tabindex="0" style="height:84px" role="img" aria-label="What came out of the speaker, by packet number, with the 10 ms of the pull being looked at marked"></canvas></div>
	<div class="panel decision" style="margin-top:0.6rem">
		<div class="why"></div>
	</div>
	<div class="key">
		<span><i style="background:var(--op-normal)"></i>on the way</span>
		<span><i style="background:var(--lavender)"></i>in the packet buffer</span>
		<span><i style="background:var(--pale)"></i>being decoded</span>
		<span><i style="background:var(--op-expand)"></i>Expand (audio NetEq made up)</span>
	</div>
	<figcaption>Click the strip or use the arrow keys to follow the audio coming out of the speaker.</figcaption>
</figure>

On a good network one pull decodes a packet and the next one can just take
what's left. In the second case we run out, Expand fills in, then we suddenly
have five packets sitting in the packet buffer.

You might expect Accelerate to kick in immediately. But those packets were
up to 80 ms late, so NetEq has also raised the threshold for speeding up.

Every 10 ms, `DecisionLogic` gets to pick an operation based on what's
in both buffers, the timing and what we did last time. Here's the same
thing for a whole call. **Next event** skips the boring parts.

<figure class="neteq-demo" id="fig-machine">
	<header>
		<h4>a call, 10 ms at a time</h4>
		<label class="note">network <select aria-label="Network"></select></label>
	</header>
	<div class="machine">
		<div class="panel decision">
			<div class="op"><i></i><span>…</span></div>
			<div class="why"></div>
			<div class="clock"></div>
		</div>
		<div class="panel">
			<h5>packets around the playhead</h5>
			<canvas style="height:88px" role="img" aria-label="The packets just before and after the place being played: played, waiting, lost, or still on the way"></canvas>
			<div class="key" style="margin-top:0.2rem">
				<span><i style="background:#656a7840"></i>played</span>
				<span><i style="background:var(--lavender)"></i>waiting</span>
				<span><i style="border:1.5px dashed var(--axis);background:none"></i>on the way</span>
				<span><i style="border:1.5px dashed var(--lost);background:none"></i>lost</span>
			</div>
		</div>
		<div class="panel">
			<h5>playout delay and target</h5>
			<canvas style="height:112px" role="img" aria-label="The delay NetEq is playing at, against its target and the limits at which it plays faster or slower"></canvas>
			<div class="note" data-out="limits" style="margin-top:0.3rem"></div>
		</div>
	</div>
	<div class="row" style="margin-top:0.9rem">
		<button type="button" data-do="play" aria-pressed="false">play</button>
		<button type="button" data-do="slow" aria-pressed="false">slow motion</button>
		<button type="button" data-do="back">−10 ms</button>
		<button type="button" data-do="forward">+10 ms</button>
		<button type="button" data-do="next">next event</button>
	</div>
	<div class="plot" style="margin-top:0.8rem"><canvas style="height:160px" role="img" aria-label="The whole call as NetEq played it, with a row of marks for each operation"></canvas></div>
	<div class="key">
		<span>rows from the top</span>
		<span><i style="background:var(--op-expand)"></i>Expand (made-up audio)</span>
		<span><i style="background:var(--op-merge)"></i>Merge (back to real audio)</span>
		<span><i style="background:var(--op-accelerate)"></i>Accelerate (played faster)</span>
		<span><i style="background:var(--op-preemptiveExpand)"></i>PreemptiveExpand (played slower)</span>
	</div>
	<figcaption>Drag through the call or use the arrow keys to step 10 ms at a time.</figcaption>
</figure>

<details class="neteq-contents">
<summary>Operation names in the trace</summary>

| Operation | What it plays | When |
| --- | --- | --- |
| **Normal**<br>`normal` | Play the decoded samples. | The packet is here and the timing works. |
| **Expand**<br>`expand` | Continue the last sound and gradually fade it out. | The packet we need hasn't arrived. |
| **Merge**<br>`merge` | Line up the decoded voice with the end of Expand and fade it in. | We're resuming with a packet from further ahead. |
| **Accelerate**<br>`accelerate` | Look for one pitch period to cut. | Playout delay has reached its upper limit. |
| **Fast accelerate**<br>`fastAccelerate` | Skip the cooldown. With `fastAccelerate`, accept a looser match and cut multiple periods if they fit. | Playout delay is at least four times the upper limit. |
| **PreemptiveExpand**<br>`preemptiveExpand` | Look for one pitch period to play twice. | Playout delay has fallen below the target. |
| **Comfort noise**<br>`comfortNoise` | Ask the codec for background noise. | The sender signaled a pause in speech. |

The names under each one are what stray's `operation` gives you. A codec can
also do its own concealment, through your decoder's `conceal`. NetEq still
reports the operation as `expand`, but the trace calls it codec concealment, and
Normal can resume playback. If the codec returns nothing, Expand has to do the
concealment. Upstream also has two operations for RFC 3389 comfort noise (with
and without a packet) and one for DTMF.

</details>

<details class="neteq-contents">
<summary>Why does it say Normal when I can hear concealment?</summary>

The operation tells you what the engine just did. The samples you're
hearing might've been sitting in the sync buffer since the previous pull.
The engine also reports the type of audio it emitted, which is how we can
tell decoded speech, concealment and comfort noise apart in the demos.

</details>

## Did we port it correctly? {#checked}

If I change something in Accelerate and hear a click, how do I know if I
broke it, if I ported it wrong, or if it also clicks in Chrome?

We built [the C++ version we ported](https://webrtc.googlesource.com/src/+/7ee28f0a632f490d12f8e9ad79f455d01c6abb19)
and gave both implementations the same inputs. We compared the output
sample by sample. We also tested the controller and its individual parts
against their C++ equivalents. doing tests like these is easier these days with AI AGENTS. We even compared some parts with Lean!

One of the tests sent two packets with the same RTP timestamp. The second
packet had more audio. Our TypeScript arrival history kept both. The C++
one used a map keyed by timestamp, so it only kept the first one. We fixed
ours to do the same.

After the fixes we had zero differences in **95,749,040 samples**. At
which point you have to wonder if the comparison itself works. So we
intentionally broke the port in 49 different ways and it caught 47 of them.

Once the port matched we took the comparison out. I wanted to make sure we
had a working port before we started changing things. We used a decoder that gave
both implementations exactly the same samples, so I'd still like to hear
how it works on a real call with a real codec and a bad connection.

## Using stray in a player {#use}

The first version of stray wanted RTP sequence numbers and payload types
just like NetEq. Which is a bit annoying if you aren't using RTP and now
have to invent a payload type to play some audio.

Give stray a decoder and a sample rate. Then for each packet all I need
from you is the payload and the timestamp of its first sample in
**microseconds**.

```sh
npm install @meowdia/stray
```

Here's the player in an AudioWorklet with the same kind of audio we used in
the demos. Each message contains 20 ms of mono PCM at 48 kHz, so our
“decoder” just hands the samples back.

```ts
import { type Decoder, Stray } from "@meowdia/stray";

const decoder: Decoder<Float32Array> = { decode: (pcm) => [pcm] };

class Playout extends AudioWorkletProcessor {
  player = new Stray({ decoder, sampleRate: 48000 });

  constructor() {
    super();
    // Each message carries a packet and its timestamp in µs.
    this.port.onmessage = ({ data }) => this.player.push(data.pcm, data.timestamp);
  }

  process(_inputs: Float32Array[][], [output]: Float32Array[][]) {
    if (output) this.player.pull(output);
    return true;
  }
}

registerProcessor("playout", Playout);
```

An AudioWorklet typically asks for 128 samples. NetEq gives us 480 at a
time. `pull` takes care of that last bit of buffering and fills whatever
size arrays you pass in. Before the first packet it writes silence and
returns `false`. Make sure your AudioContext runs at the same sample rate
as the decoder. stray doesn't resample for you.

One gotcha with WebCodecs is that `AudioDecoder` gives you the samples
[asynchronously](https://developer.mozilla.org/en-US/docs/Web/API/AudioDecoder/AudioDecoder).
stray needs them immediately when it calls `decode`. You can decode ahead of
time and push PCM like in the example, or use a synchronous decoder.

<details class="neteq-contents">
<summary>What should my decoder implement?</summary>

Return an array of `Float32Array`s, one per channel, with samples between
-1 and 1. Only `decode` is required.

| Decoder method | What it does |
| --- | --- |
| `decode(payload)` | Decodes the packet. If it returns `undefined`, stray conceals that audio instead. |
| `recover(payload, back)` | Optional. Rebuilds the frame `back` frames before this packet from a [backup](#redundancy) it carries. |
| `conceal(samples)` | Optional. The codec's own concealment, at least `samples` per channel. If it returns nothing, stray uses Expand. |
| `comfortNoise(samples)` | Optional. Noise for while a [DTX](#dtx) sender is quiet. Without it, that's silence. |
| `reset()` | Optional. Forgets the codec's state. |

</details>

### Which timestamp? {#transport}

Say 41 and 42 both arrived at the exact same time after a stall. If I give
them both `performance.now()` converted to microseconds, I've just told
stray they're the same audio!

If 41 starts at 1,000,000 µs then 42 starts at 1,020,000 µs. That's the
timestamp I want. `EncodedAudioChunk.timestamp` already uses µs.

For WebRTC I used [`RTCRtpScriptTransform`](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpScriptTransform)
on the receiver. I get the RTP timestamp from the encoded audio frame's
metadata. For Opus the clock runs at 48 kHz and wraps at 2³². Here's how
you can convert it, keeping a separate `last` per stream.

```ts
let last: number | undefined;

function rtpToMicroseconds(rtpTimestamp: number) {
  // Count from the last timestamp, so a wrap past 2^32 keeps going up.
  last = last === undefined ? rtpTimestamp : last + ((rtpTimestamp - (last >>> 0)) | 0);
  return (last * 1000) / 48;
}
```

If you're sending frames yourself over WebTransport you can just send the
timestamp along with the payload.

### Setting the delay {#delay-settings}

`targetDelay` tells you how much delay stray wants. `delay` tells you how
much audio is actually buffered, smoothed a bit. Both are in ms.
You can change the limits on the target in the middle of a call.

```ts
const player = new Stray({ decoder, sampleRate: 48000, minimumDelay: 40, maximumDelay: 400 });

// Later, while it plays.
player.minimumDelay = 60;
player.maximumDelay = 300; // 0 takes the maximum away
```

If you're syncing to video, `player.playoutTimestamp` tells you the sender
timestamp of the next sample you'll get from `pull`. It's in µs, on the
same timeline as the timestamps you pushed.

<details class="neteq-contents">
<summary>How do I change the histogram settings?</summary>

| Option | What it does |
| --- | --- |
| `minimumDelay` | Give the target a floor. For example, you can hold audio back to keep someone's voice in sync with their lips. |
| `maximumDelay` | Cap the target. Zero removes the cap. A maximum below the minimum wins. |
| `maxPackets` | The buffer holds 200 packets by default. NetEq caps its target at three quarters of that capacity. With 20 ms packets that's 3 seconds. |

Both limits throw a `RangeError` outside 0 to 10 seconds.

| Setting | Default | What it means |
| --- | --- | --- |
| `quantile` | 0.95 | How much of the weighted histogram the target should cover. |
| `forgetFactor` | 0.983 | How much weight old entries keep on each update. Closer to 1 means a longer memory. |
| `startForgetWeight` | 2 | Entry *k* starts with weight 2/*k*, capped at 1. The fourth entry gets half the weight. Eventually each new entry gets the steady 1.7% share. |
| `resampleIntervalMs` | 500 | Record the worst lateness in each interval. |
| `useReorderOptimizer` | true | Track the cost of reordering in a second histogram. |
| `reorderForgetFactor` | 0.9993 | How much weight that second histogram keeps on each update. |
| `msPerLossPercent` | 20 | Extra delay worth spending to save one percentage point of packet loss from reordering. |

```ts
import { Stray } from "@meowdia/stray";

// Cover 99% of the weighted peak delays and give older entries more weight.
const careful = new Stray({
  decoder,
  sampleRate: 48000,
  delayManager: { quantile: 0.99, forgetFactor: 0.99 },
});
```

</details>

<details class="neteq-contents">
<summary>Reading what it did</summary>

```ts
player.targetDelay; // the delay it aims for, inside your limits, in ms
player.delay; // what is waiting, smoothed, in ms
player.operation; // "normal", "expand", "merge", "accelerate", ... for the last 10 ms
player.playoutTimestamp; // the timestamp of the next sample pull hands out, in µs

// Totals since the start, under the names WebRTC's getStats uses.
const stats = player.stats;
stats.concealedSamples; // audio that was made up
stats.concealmentEvents; // how many separate times
stats.removedSamplesForAcceleration; // taken out by Accelerate
stats.insertedSamplesForDeceleration; // added by PreemptiveExpand
stats.packetsDiscarded; // too old, or twice
// How long audio waited in the buffer, on average, in ms.
const waited = stats.jitterBufferEmittedCount ? stats.jitterBufferDelayMs / stats.jitterBufferEmittedCount : 0;
```

`playoutTimestamp` is `undefined` before the first packet is decoded and
while comfort noise plays.

</details>

### Can I change how it sounds? {#customization}

Yes! If you want to handle loss yourself you can implement `conceal` on
the decoder or replace `Expand`. You can replace the stretchers too.
And if you disagree with everything I said about how long to wait for 41,
you can write your own controller :)

I used that last one to record why the target jumped in the
[three-minute demo](#fig-delay).

<details class="neteq-contents">
<summary>Replacing concealment or tracing the controller</summary>

Here's an `Expand` that silences its output, so you can hear exactly where
concealment took over. It still produces the same number of samples as the
default.

```ts
import { Stray } from "@meowdia/stray";
import { type AudioMultiVector, Expand } from "@meowdia/stray/parts";

class SilentExpand extends Expand {
  override process(output: AudioMultiVector) {
    const status = super.process(output);
    output.zeros(output.size);
    return status;
  }
}

const mine = new Stray({
  decoder,
  sampleRate: 48000,
  expand: (...args) => new SilentExpand(...args),
});
```

The controller wrapper records the target after each update and returns it
to `DecisionLogic`.

```ts
import { Stray } from "@meowdia/stray";
import {
  DecisionLogic,
  DelayManager,
  type DelayManagerInterface,
  type NetEqControllerFactory,
} from "@meowdia/stray/parts";

const log: { atMs: number; lateMs: number; reordered: boolean; targetMs: number }[] = [];

const controller: NetEqControllerFactory = (config, settings) => {
  const inner = new DelayManager(config.clock, settings);
  const delayManager: DelayManagerInterface = {
    update(lateMs, reordered) {
      inner.update(lateMs, reordered);
      log.push({ atMs: config.clock.now(), lateMs, reordered, targetMs: inner.targetDelayMs });
    },
    reset: () => inner.reset(),
    get targetDelayMs() {
      return inner.targetDelayMs;
    },
  };
  return new DecisionLogic(config, { delayManager });
};

const watched = new Stray({ decoder, sampleRate: 48000, controller });
```

</details>

### Why is 44.1 kHz special? {#aac}

I wanted to play AAC-LC at 44.1 kHz. libwebrtc's NetEq supports 8, 16, 32
and 48 kHz ([here's the check](https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/neteq_impl.cc#1914)).
So I added 44.1 kHz to stray. How hard could adding one more number be?

Remember how we looked for two similar cycles in a vowel? To make that
search cheaper NetEq first makes a 4 kHz copy of the audio. At 48 kHz we
can filter it and keep every 12th sample. At 44.1 kHz we need every
11.025th sample.

And if I send you 5 ms of audio, that's 220.5 samples. Good luck sending
me half a sample back :)

<figure class="neteq-demo" id="fig-rates">
	<header>
		<h4>milliseconds against samples</h4>
		<fieldset class="segmented" aria-label="Sample rate">
			<button type="button" data-rate="48000" aria-pressed="false">48 kHz</button>
			<button type="button" data-rate="44100" aria-pressed="true">44.1 kHz</button>
		</fieldset>
	</header>
	<div class="row">
		<label class="slider">move along <output data-out="at">…</output><input type="range" min="0" max="25" step="0.25" value="5" aria-label="Where to look, in ms"></label>
	</div>
	<div class="lane">
		<div class="who"><b>up close</b>a tick is one sample</div>
		<div class="plot"><canvas role="img" aria-label="A ruler of samples, with the copy's samples marked"></canvas></div>
	</div>
	<div class="lane">
		<div class="who"><b>5 ms packets</b>how many samples each gets</div>
		<div class="plot"><canvas style="height:56px" role="img" aria-label="Five 5 ms packets and how many samples each one is"></canvas></div>
	</div>
	<div class="key">
		<span><i style="background:var(--lavender)"></i>a sample of the 4 kHz copy</span>
		<span><i style="background:var(--pale)"></i>a packet edge</span>
		<span>▼ where stray starts the next packet</span>
	</div>
	<div class="readout">
		<span><b data-out="copy">…</b>samples from one copy sample to the next</span>
		<span><b data-out="packet">…</b>samples in a 5 ms packet</span>
		<span><b data-out="again">…</b>until they line up again</span>
	</div>
	<p class="status" data-out="where">…</p>
	<figcaption>A filled dot sits on a sample, a hollow one falls between two, and the shaded band over the packets is the part shown up close.</figcaption>
</figure>

We calculate where each packet starts relative to a fixed point and round
*that*. So two 5 ms packets get 221 and 220 samples, adding up to exactly
441. If I rounded each packet's length I'd be off by a sample every 10 ms.

For AAC-LC with 1024 samples per frame, set `sampleRate: 44100`, use a
44.1 kHz AudioContext and tell stray the duration on the first push. It
defaults to 20 ms and remembers the last duration you gave it.

```ts
player.push(payload, timestamp, { duration: (1024 * 1_000_000) / 44100 });
```

<details class="neteq-contents">
<summary>How do we get a 4 kHz signal out of 44.1 kHz?</summary>

At 8, 16, 32 and 48 kHz NetEq smooths with a 3 to 7 tap low-pass filter made for
that rate, then keeps every 2nd, 4th, 8th or 12th sample. At 44.1 kHz, 10 ms is
441 samples and its 4 kHz copy is 40, so the copy's samples are 11.025 samples
apart. stray uses a Blackman-windowed sinc low-pass at 1.55 kHz, 160 taps long,
in 40 versions each shifted by 1/40 of a sample. That spacing is 441 of those
1/40 steps, so each copy sample is computed exactly where it falls. The cycle
found in the copy is fitted in 4 kHz steps and rounded once, to a 44.1 kHz
sample.

stray only keeps fractions at 44.1 kHz, at the other rates it rounds every
length to whole samples. So at 44.1 kHz it has to tell a real fraction from a
length that was rounded to whole µs. An AAC-LC frame of 1024 samples is
23,219.95… µs. A `duration` within 1 µs of a whole number of samples counts as
that whole number, so 23,220 µs is still 1024 samples, while 5 ms (220.5
samples) keeps its fraction and its packets take turns at 221 and 220 samples.
The count starts at the first packet, and again from the end of the latest
packet whenever the packet length changes.

There's no C++ NetEq at 44.1 kHz to compare against, so this part is checked by
stray's own tests instead. The filter keeps a 700 Hz tone and removes a 3.3 kHz
one that would otherwise fold onto it at 4 kHz. Expand, Merge, Normal and both
stretchers are tested on 44.1 kHz stereo. And with stretching off, 1024-sample
frames, 5 ms packets that lose two and get them back from a backup, and packets
of mixed lengths arriving out of order all come out sample for sample.

</details>

## Where to look in the source {#parts}

If you want to follow 41 through the [source](https://github.com/meowdia/stray/tree/main/src),
start with [`stray.ts`](https://github.com/meowdia/stray/blob/main/src/stray.ts).
[`decision-logic.ts`](https://github.com/meowdia/stray/blob/main/src/decision-logic.ts)
is where we decide if we should keep waiting. And
[`expand.ts`](https://github.com/meowdia/stray/blob/main/src/expand.ts) is
what you've been listening to every time you lost 41.

<details class="neteq-contents">
<summary>What didn't we port?</summary>

stray doesn't parse RTP headers, unpack RED, play DTMF tones or handle
[RFC 3389](https://www.rfc-editor.org/rfc/rfc3389) comfort noise packets.
You can unpack RED yourself and use `redundancy` and `recover` for the copies.
We also left out libwebrtc's UMA metrics and `stats.totalProcessingDelayUs`
is always zero.

</details>

So how late is late? We played 41 when it was 25 ms late, threw it away
at 45 ms and then managed to play it 50 ms late.

The part I conveniently left out of my DTLS post is that you can change
the answer by making me say “aaaaa” a little longer :)

If you build something with stray, or manage to break it, come tell us on
[Discord](https://discord.meowdia.com/).

### Thank you

Thanks to **Fengdeng Lyu** for [How WebRTC's NetEQ Jitter Buffer Provides Smooth
Audio](https://webrtchacks.com/how-webrtcs-neteq-jitter-buffer-provides-smooth-audio/)
on webrtcHacks.

Thanks to **Philipp Hancke** for sending me [RTC@Scale 2022 summary and
insights](https://bloggeek.me/rtcscale-2022/), which includes Andy's slide,
and for sharing some more NetEq lore.

And thanks to **Andy Yang** for [Making Meta RTC Audio More
Resilient](https://atscaleconference.com/videos/making-meta-rtc-audio-more-resilient-andy-yang/).
I turned his slide comparing NACK, FEC and RED into [the demo above](#fig-recover).

### Credits

stray is on [GitHub](https://github.com/meowdia/stray) and
[npm](https://www.npmjs.com/package/@meowdia/stray). The package license is
`(MIT OR Apache-2.0) AND BSD-3-Clause`. The ported files retain The WebRTC
project authors' copyright and [BSD-3-Clause license](/licenses/neteq/BSD-3-Clause.txt).
The rest is available under [MIT](/licenses/neteq/MIT.txt) or
[Apache-2.0](/licenses/neteq/Apache-2.0.txt).

Audio from [*Digital Show & Tell*](https://xiph.org/video/vid2.shtml) by Monty Montgomery
and the Xiph.Org community ([CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)).

---

Like most things, this isn't the only way it can be done. As
[Tim Panton](https://www.linkedin.com/in/timpanton/) pointed out,
[NetEq's approach](#operations) might not work so well for music (or race
cars!). At [|pipe|](https://pi.pe/) they do it differently, using ideas
they inherited from Voxeo's Phono project.

</div>
