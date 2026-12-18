// src/planner.js
//
// Rule-based planner for the `make_animation_plan` MCP tool.
//
// - Pure ES module, zero dependencies, no Node-only APIs: safe for Cloudflare Workers.
// - It builds a structured plan from fixed templates. It is NOT an AI generator and it
//   does not research the topic. It does not generate audio, render video, read YouTube
//   analytics or look at trends. The plan says so itself in `meta.limitations`.

export class PlanInputError extends Error {
  constructor(details) {
    super("Invalid input for make_animation_plan");
    this.name = "PlanInputError";
    this.details = details;
  }
}

export const LIMITS = Object.freeze({
  topicMin: 3,
  topicMax: 200,
  durationMin: 15,
  durationMax: 600,
  durationDefault: 60,
});

const PLANNER_VERSION = "2.0.0";
const WORDS_PER_SECOND = 2.2; // estimated Bengali narration pace (not measured from audio)
const MIN_SCENE_SECONDS = 2;
const CAPTION_MAX_CHARS = 42;

const STYLES = {
  "2d-cartoon":
    "Bright flat-colour 2D cartoon with bold outlines and expressive character animation.",
  whiteboard:
    "Hand-drawn whiteboard look: dark marker lines on a white board, selective colour accents, draw-on reveals.",
  "motion-graphics":
    "Clean vector motion graphics with geometric shapes, smooth easing and minimal character use.",
};
export const SUPPORTED_STYLES = Object.freeze(Object.keys(STYLES));
const DEFAULT_STYLE = "2d-cartoon";

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export function validateInput(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PlanInputError([
      "arguments: expected an object like { topic, duration?, style? }",
    ]);
  }

  const details = [];

  let topic = raw.topic;
  if (typeof topic !== "string") {
    details.push("topic: required, must be a string");
  } else {
    topic = topic
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const len = [...topic].length;
    if (len < LIMITS.topicMin || len > LIMITS.topicMax) {
      details.push(
        `topic: must be ${LIMITS.topicMin}-${LIMITS.topicMax} characters after trimming (got ${len})`
      );
    }
  }

  let duration = raw.duration;
  if (duration === undefined || duration === null) {
    duration = LIMITS.durationDefault;
  } else if (typeof duration !== "number" || !Number.isInteger(duration)) {
    details.push("duration: must be a whole number of seconds");
  } else if (duration < LIMITS.durationMin || duration > LIMITS.durationMax) {
    details.push(
      `duration: must be between ${LIMITS.durationMin} and ${LIMITS.durationMax} seconds (got ${duration})`
    );
  }

  let style = raw.style;
  if (style === undefined || style === null) {
    style = DEFAULT_STYLE;
  } else if (typeof style !== "string" || !Object.hasOwn(STYLES, style)) {
    details.push(`style: must be one of ${SUPPORTED_STYLES.join(", ")}`);
  }

  if (details.length > 0) throw new PlanInputError(details);
  return { topic, duration, style };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const toBn = (n) => String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
const cpLen = (s) => [...s].length;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function countWords(text) {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function pad(n, w = 2) {
  return String(n).padStart(w, "0");
}

function srtTime(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

// ---------------------------------------------------------------------------
// Scene structure and exact durations
// ---------------------------------------------------------------------------

const ROLE_WEIGHT = { hook: 1, setup: 1.3, explain: 2, recap: 1.3, cta: 1 };

function planRoles(totalSeconds) {
  const count = Math.min(20, Math.max(5, Math.round(totalSeconds / 12)));
  const explainCount = count - 4; // hook, setup, recap, cta are fixed
  return [
    "hook",
    "setup",
    ...Array.from({ length: explainCount }, () => "explain"),
    "recap",
    "cta",
  ];
}

// Whole-second durations that always sum exactly to totalSeconds
// (largest-remainder allocation on top of a per-scene minimum).
function allocateSeconds(totalSeconds, roles) {
  const remaining = totalSeconds - MIN_SCENE_SECONDS * roles.length;
  const weights = roles.map((r) => ROLE_WEIGHT[r]);
  const wSum = sum(weights);
  const raw = weights.map((w) => (remaining * w) / wSum);
  const floors = raw.map(Math.floor);
  let leftover = remaining - sum(floors);
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  const extra = roles.map(() => 0);
  for (let k = 0; k < leftover; k++) extra[order[k].i] = 1;
  return roles.map((_, i) => MIN_SCENE_SECONDS + floors[i] + extra[i]);
}

// ---------------------------------------------------------------------------
// Bengali narration templates (framing only: no researched facts)
// Sentences are ordered; a scene uses as many as fit its duration.
// ---------------------------------------------------------------------------

const quote = (topic) => `“${topic}”`;

const HOOK_LINES = (T) => [
  `${T} — এই বিষয়টা কি তুমি জানো?`,
  `আজ আমরা খুব সহজ ভাষায় এর পেছনের গল্পটা জেনে নেব।`,
  `শেষ পর্যন্ত দেখলে বিষয়টা তোমার কাছে পরিষ্কার হয়ে যাবে।`,
];

const SETUP_LINES = (T) => [
  `আজকের বিষয়: ${T}।`,
  `প্রথমে দেখে নিই, বিষয়টা আসলে কী এবং কেন এটা জানা দরকার।`,
  `চলো, ধাপে ধাপে শুরু করি।`,
];

const RECAP_LINES = (T) => [
  `সংক্ষেপে মনে করে নিই।`,
  `${T} এর মূল কথাগুলো আরেকবার ঝালিয়ে নিই।`,
  `আশা করি এখন বিষয়টা আগের চেয়ে অনেক পরিষ্কার।`,
];

const CTA_LINES = () => [
  `ভালো লাগলে লাইক দাও।`,
  `চ্যানেলটা সাবস্ক্রাইব করো, যাতে পরের ভিডিও মিস না হয়।`,
  `কোন বিষয়ে ভিডিও চাও, কমেন্টে জানিয়ে দাও।`,
  `দেখার জন্য ধন্যবাদ, আবার দেখা হবে।`,
];

const ANGLES = [
  {
    en: "Core idea",
    bn: "মূল ধারণা",
    lines: (T) => [
      `প্রথমে মূল ধারণাটা বুঝে নিই।`,
      `${T} নিয়ে সবচেয়ে গুরুত্বপূর্ণ কথাটা এখানেই।`,
      `এটা মাথায় রাখলে বাকিটা সহজ লাগবে।`,
    ],
    production: () => ({
      visual:
        "Central illustration of the key idea with 2-3 labelled callouts appearing one by one.",
      camera: "Slow zoom-in on the central illustration (about 100% to 110%).",
      characterAction:
        "Guide stands beside the illustration and points to each callout in turn.",
      background:
        "Plain, low-detail backdrop so the illustration stays the focus.",
      soundEffects: ["Soft pop for each callout", "Gentle chime when the key idea lands"],
    }),
  },
  {
    en: "How it works",
    bn: "কীভাবে ঘটে",
    lines: () => [
      `এবার দেখি, এটা কীভাবে ঘটে।`,
      `পুরো প্রক্রিয়াটা আমরা একটা একটা ধাপে দেখব।`,
      `প্রতিটি ধাপ মন দিয়ে লক্ষ করো।`,
    ],
    production: () => ({
      visual:
        "Step-by-step animated sequence (3-4 numbered steps) showing the process from start to finish.",
      camera: "Pan left to right along the sequence, pausing briefly on each step.",
      characterAction: "Guide walks alongside the sequence and counts the steps on their fingers.",
      background: "Horizontal timeline-style backdrop with a subtle progress line.",
      soundEffects: ["Tick for each step", "Short whoosh between steps"],
    }),
  },
  {
    en: "Simple example",
    bn: "সহজ উদাহরণ",
    lines: () => [
      `একটা সহজ উদাহরণ দিয়ে বুঝি।`,
      `প্রতিদিনের চেনা একটা ঘটনার সঙ্গে মিলিয়ে দেখলে বিষয়টা আরও পরিষ্কার হয়।`,
      `তুমি নিজেও এটা কল্পনা করে দেখতে পারো।`,
    ],
    production: () => ({
      visual:
        "Everyday scene (home, street or school) acting out the idea with simple props.",
      camera: "Medium shot with a slight, slow drift for warmth.",
      characterAction:
        "Guide acts out the example with exaggerated gestures; a thought bubble links it back to the topic.",
      background: "Warm everyday environment with a few recognisable objects.",
      soundEffects: ["Light ambient room tone", "Cartoon boing on the key moment"],
    }),
  },
  {
    en: "Common misconception",
    bn: "সাধারণ ভুল ধারণা",
    lines: () => [
      `এবার একটা সাধারণ ভুল ধারণা ভেঙে দিই।`,
      `অনেকে ভাবে একরকম, কিন্তু আসল ব্যাপারটা একটু আলাদা।`,
      `কেন এই ভুলটা হয়, সেটাও জেনে নাও।`,
    ],
    production: () => ({
      visual:
        "Split screen: a red-tinted 'myth' panel on the left, a green 'fact' panel on the right.",
      camera: "Hard cut to the split screen, then a slow push-in on the fact panel.",
      characterAction:
        "Guide shakes their head at the myth panel, then nods and gives a thumbs-up at the fact panel.",
      background: "Two-tone backdrop (warm left, cool right).",
      soundEffects: ["Short buzzer for the myth", "Bright ding for the fact"],
    }),
  },
  {
    en: "Why it matters",
    bn: "কেন গুরুত্বপূর্ণ",
    lines: () => [
      `কিন্তু এটা জানা কেন জরুরি?`,
      `আমাদের জীবনের সঙ্গে এর সম্পর্কটা এবার দেখি।`,
      `এটা জানলে তুমি আশপাশের জিনিস অন্যভাবে দেখবে।`,
    ],
    production: () => ({
      visual: "Montage of three quick real-life vignettes connected to the topic.",
      camera: "Quick whip-pans between vignettes, settling on a calm final frame.",
      characterAction:
        "Guide watches each vignette with a thoughtful expression, then turns to the viewer.",
      background: "Changing mini-environments, one per vignette.",
      soundEffects: ["Whip swish between vignettes", "Gentle uplifting swell"],
    }),
  },
  {
    en: "A closer look",
    bn: "একটু গভীরে",
    lines: () => [
      `চলো, আরেকটু গভীরে যাই।`,
      `এখানে একটা মজার দিক আছে, যেটা অনেকেই খেয়াল করে না।`,
      `এই দিকটা পুরো ছবিটাকে আরও সম্পূর্ণ করে।`,
    ],
    production: () => ({
      visual:
        "Close-up reveal of a small detail, with a magnifying-glass effect over the illustration.",
      camera: "Macro zoom into the magnified area, then ease back out.",
      characterAction: "Guide peeks through a magnifying glass, eyes widening.",
      background: "Soft vignette framing that darkens the edges.",
      soundEffects: ["Magnifier zoom whoosh", "Sparkle on the reveal"],
    }),
  },
];

const FIXED_ROLES = {
  hook: {
    en: "Hook",
    bn: "শুরুর আকর্ষণ",
    lines: HOOK_LINES,
    onScreen: (_T, topic) => topic,
    production: (ctx) => ({
      visual: `Fast, high-contrast opening: a bold Bengali title card for "${ctx.topic}" pops in over an animated teaser image of the subject.`,
      camera: "Quick push-in (about 100% to 115%) over the first two seconds, then hold.",
      characterAction:
        "Guide leans toward the camera with a curious, surprised look and points at the title.",
      background: "Simple gradient backdrop in the video palette with subtle floating shapes.",
      soundEffects: ["Whoosh on title pop-in", "Short rising sting on the question"],
      music: "Energetic intro loop, mixed low under the voice.",
    }),
  },
  setup: {
    en: "Setup",
    bn: "বিষয় পরিচিতি",
    lines: SETUP_LINES,
    onScreen: (_T, topic) => `আজকের বিষয়: ${topic}`,
    production: () => ({
      visual:
        "Topic label animates in; a simple context diagram sketches where the subject fits.",
      camera: "Gentle pan left to right (about 10% travel).",
      characterAction: "Guide waves, then gestures to the topic label with an open palm.",
      background: "Clean studio-style backdrop matching the video palette.",
      soundEffects: ["Soft pop for each label", "Light page-turn swish"],
      music: "Same loop, slightly calmer.",
    }),
  },
  recap: {
    en: "Recap",
    bn: "সারসংক্ষেপ",
    lines: RECAP_LINES,
    onScreen: () => "সংক্ষেপে",
    production: () => ({
      visual:
        "Key visuals from earlier scenes shrink into cards that fly into a checklist.",
      camera: "Static wide shot while the cards animate in.",
      characterAction: "Guide ticks the checklist items off with a pen and smiles.",
      background: "Checklist board on a plain backdrop.",
      soundEffects: ["Check-tick per item", "Soft success chime"],
      music: "Warm, resolving version of the loop.",
    }),
  },
  cta: {
    en: "Ending and call to action",
    bn: "সমাপ্তি ও আহ্বান",
    lines: CTA_LINES,
    onScreen: () => "লাইক • সাবস্ক্রাইব • কমেন্ট",
    production: () => ({
      visual:
        "Like and subscribe button animations, with an end-screen layout that leaves space for a next-video suggestion.",
      camera: "Slow pull-back to reveal the end-screen layout.",
      characterAction:
        "Guide gives a thumbs-up, points at the subscribe button and waves goodbye.",
      background: "Bright branded backdrop with light confetti.",
      soundEffects: ["Click for the like button", "Bell ring for subscribe", "Outro swell and fade"],
      music: "Outro swell, fading out by the final second.",
    }),
  },
};

// ---------------------------------------------------------------------------
// Narration sizing and captions
// ---------------------------------------------------------------------------

function speechWindowMs(sceneDurationMs) {
  const leadInMs = Math.min(300, Math.round(sceneDurationMs * 0.1));
  const tailMs = Math.min(200, Math.round(sceneDurationMs * 0.05));
  return { leadInMs, tailMs, windowMs: sceneDurationMs - leadInMs - tailMs };
}

function composeVoiceover(sentences, durationSeconds) {
  const { windowMs } = speechWindowMs(durationSeconds * 1000);
  const budget = Math.floor((windowMs / 1000) * WORDS_PER_SECOND);
  const chosen = [sentences[0]];
  let words = countWords(sentences[0]);
  for (let i = 1; i < sentences.length; i++) {
    const w = countWords(sentences[i]);
    if (words + w > budget) break;
    chosen.push(sentences[i]);
    words += w;
  }
  return chosen.join(" ");
}

function greedyWrap(words, limit) {
  const out = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if (cpLen(cur) + 1 + cpLen(w) <= limit) cur += " " + w;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Split a long sentence into roughly equal lines of at most maxChars.
function wrapWords(sentence, maxChars) {
  const words = sentence.split(" ");
  const lines = Math.ceil(cpLen(sentence) / maxChars);
  for (let limit = Math.ceil(cpLen(sentence) / lines); limit < maxChars; limit++) {
    const out = greedyWrap(words, limit);
    if (out.length <= lines) return out;
  }
  return greedyWrap(words, maxChars);
}

function captionChunks(text, protectedTopic) {
  // Keep punctuation inside the quoted topic from splitting a caption.
  const token = "\uE000";
  const masked = protectedTopic ? text.split(protectedTopic).join(token) : text;
  const sentences = masked.match(/[^।?!]+[।?!]?/g) ?? [masked];
  const chunks = [];
  for (const s of sentences) {
    const restored = s.split(token).join(protectedTopic).trim();
    if (!restored) continue;
    chunks.push(...(cpLen(restored) > CAPTION_MAX_CHARS ? wrapWords(restored, CAPTION_MAX_CHARS) : [restored]));
  }
  return chunks;
}

function buildTiming(sceneStartMs, sceneDurationMs, text, protectedTopic) {
  const words = countWords(text);
  const rawSpeechMs = Math.round((words / WORDS_PER_SECOND) * 1000);
  const { leadInMs, windowMs } = speechWindowMs(sceneDurationMs);
  const speechMs = Math.min(windowMs, rawSpeechMs);

  let pacing = "ok";
  if (rawSpeechMs > windowMs) pacing = "too_fast";
  else if (rawSpeechMs < sceneDurationMs * 0.5) pacing = "sparse";

  const chunks = captionChunks(text, protectedTopic);
  const totalChars = sum(chunks.map(cpLen));
  const start = sceneStartMs + leadInMs;
  let cum = 0;
  const captions = chunks.map((c) => {
    const s = start + Math.round((speechMs * cum) / totalChars);
    cum += cpLen(c);
    const e = start + Math.round((speechMs * cum) / totalChars);
    return { startMs: s, endMs: e, text: c };
  });

  return {
    words,
    estimatedSpeechSeconds: Math.round(rawSpeechMs / 100) / 10,
    pacing,
    captions,
  };
}

// ---------------------------------------------------------------------------
// Plan assembly
// ---------------------------------------------------------------------------

function durationLabelBn(seconds) {
  return seconds < 60
    ? `${toBn(seconds)} সেকেন্ডে`
    : `${seconds % 60 === 0 ? "" : "প্রায় "}${toBn(Math.round(seconds / 60))} মিনিটে`;
}

export function buildAnimationPlan({ topic, duration, style }) {
  const T = quote(topic);
  const roles = planRoles(duration);
  const seconds = allocateSeconds(duration, roles);

  let cursorMs = 0;
  let explainIndex = 0;
  let captionIndex = 1;

  const scenes = roles.map((role, i) => {
    const durationSeconds = seconds[i];
    const durationMs = durationSeconds * 1000;
    const startMs = cursorMs;
    cursorMs += durationMs;

    let spec;
    let factSlot;
    if (role === "explain") {
      const angle = ANGLES[explainIndex % ANGLES.length];
      explainIndex += 1;
      spec = {
        en: `Explain: ${angle.en}`,
        bn: angle.bn,
        lines: angle.lines,
        onScreen: () => angle.bn,
        production: angle.production,
      };
      factSlot = {
        angle: angle.en,
        instruction:
          "Add 1-2 verified facts about the topic for this angle before recording. The planner does not research facts.",
      };
    } else {
      spec = FIXED_ROLES[role];
    }

    const voiceoverBn = composeVoiceover(spec.lines(T), durationSeconds);
    const timing = buildTiming(startMs, durationMs, voiceoverBn, T);
    const production = spec.production({ topic });

    const captions = timing.captions.map((c) => ({ index: captionIndex++, ...c }));

    const scene = {
      id: `scene-${pad(i + 1)}`,
      order: i + 1,
      role,
      name: spec.en,
      nameBn: spec.bn,
      startMs,
      endMs: startMs + durationMs,
      durationMs,
      durationSeconds,
      voiceover: {
        bn: voiceoverBn,
        wordCount: timing.words,
        estimatedSpeechSeconds: timing.estimatedSpeechSeconds,
        pacing: timing.pacing,
      },
      onScreenTextBn: spec.onScreen(T, topic),
      visual: production.visual,
      camera: production.camera,
      characterAction: production.characterAction,
      background: production.background,
      soundEffects: production.soundEffects,
      ...(production.music ? { music: production.music } : {}),
      captions,
    };
    if (factSlot) scene.factSlot = factSlot;
    return scene;
  });

  // Internal integrity checks: a failure here is a planner bug, not a user error.
  const totalMs = duration * 1000;
  if (
    sum(scenes.map((s) => s.durationMs)) !== totalMs ||
    scenes[scenes.length - 1].endMs !== totalMs ||
    scenes.some((s, i) => i > 0 && s.startMs !== scenes[i - 1].endMs)
  ) {
    throw new Error("planner invariant violated: scene timing is inconsistent");
  }

  const allCaptions = scenes.flatMap((s) => s.captions);
  const srt = allCaptions
    .map((c) => `${c.index}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${c.text}`)
    .join("\n\n");

  const hookScene = scenes[0];
  const ctaScene = scenes[scenes.length - 1];
  const ctaSentences = ctaScene.voiceover.bn.split(/(?<=[।?!])\s+/);

  const warnings = [];
  for (const s of scenes) {
    if (s.voiceover.pacing === "too_fast") {
      warnings.push(
        `${s.id} (${s.name}): narration is estimated at ${s.voiceover.estimatedSpeechSeconds}s but the scene is ${s.durationSeconds}s. Increase the total duration or shorten the line.`
      );
    } else if (s.voiceover.pacing === "sparse") {
      warnings.push(
        `${s.id} (${s.name}): narration fills under half of the ${s.durationSeconds}s scene. Add more narration, e.g. the facts for its factSlot.`
      );
    }
  }

  return {
    schemaVersion: "1.0",
    meta: {
      topic,
      language: "bn",
      style,
      totalDurationSeconds: duration,
      totalDurationMs: totalMs,
      sceneCount: scenes.length,
      generator: {
        name: "rule-based-template-planner",
        version: PLANNER_VERSION,
        aiGenerated: false,
      },
      limitations: [
        "The Bengali narration is assembled from fixed templates around your topic. It contains no researched facts: fill each explain scene's factSlot and have a Bengali speaker review the script.",
        `Caption timings are estimates from word count (about ${WORDS_PER_SECOND} words per second), not from recorded audio. Re-time them after recording the voiceover.`,
        "This tool only produces a plan. It does not generate voice audio, render video, read YouTube analytics or research trends.",
      ],
    },
    concept: {
      titleOptionsBn: [
        `${topic} — সহজ ভাষায় বুঝে নিই`,
        `${topic}: যা তোমার জানা দরকার`,
        `${durationLabelBn(duration)} ${topic}`,
      ],
      logline: `A ${duration}-second Bengali-narrated ${style} explainer about "${topic}".`,
      targetAudience: {
        description: "Bengali-speaking general audience, beginner level",
        isAssumption: true,
      },
      visualStyle: STYLES[style],
      character: {
        name: "Guide",
        description:
          "A friendly guide character who appears in every scene and reacts to what the narration says.",
      },
      hook: {
        sceneId: hookScene.id,
        technique: "Open with a direct question to the viewer.",
        voiceoverBn: hookScene.voiceover.bn,
        onScreenTextBn: hookScene.onScreenTextBn,
      },
    },
    scenes,
    ending: {
      sceneId: ctaScene.id,
      closingLineBn: ctaSentences[ctaSentences.length - 1],
      cta: {
        voiceoverBn: ctaScene.voiceover.bn,
        onScreenTextBn: ctaScene.onScreenTextBn,
        endScreenNote:
          "Reserve space near the end for end-screen elements, which are added later in YouTube Studio.",
      },
    },
    captionsSrt: srt,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// MCP tool result wrapper: use this as the tool handler body
// ---------------------------------------------------------------------------

function errorResult(code, message, details) {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          { error: { code, message, ...(details ? { details } : {}) } },
          null,
          2
        ),
      },
    ],
  };
}

export function runMakeAnimationPlan(args) {
  try {
    const input = validateInput(args);
    const plan = buildAnimationPlan(input);
    return { content: [{ type: "text", text: JSON.stringify(plan, null, 2) }] };
  } catch (err) {
    if (err instanceof PlanInputError) {
      return errorResult("INVALID_INPUT", err.message, err.details);
    }
    console.error("make_animation_plan failed:", err);
    return errorResult(
      "INTERNAL_ERROR",
      "The planner failed unexpectedly. No plan was produced."
    );
  }
}
