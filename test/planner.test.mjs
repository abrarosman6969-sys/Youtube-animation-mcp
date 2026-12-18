import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAnimationPlan,
  runMakeAnimationPlan,
  validateInput,
  PlanInputError,
} from "../src/planner.js";

const BENGALI = /[\u0980-\u09FF]/;

function plan(topic, duration, style) {
  return buildAnimationPlan(validateInput({ topic, duration, style }));
}

test("scene durations sum exactly to the requested duration and are contiguous", () => {
  for (const d of [15, 20, 33, 45, 60, 61, 90, 119, 300, 600]) {
    const p = plan("How black holes form", d);
    assert.equal(p.scenes.reduce((a, s) => a + s.durationMs, 0), d * 1000, `duration ${d}`);
    assert.equal(p.scenes[0].startMs, 0);
    assert.equal(p.scenes.at(-1).endMs, d * 1000);
    p.scenes.forEach((s, i) => {
      assert.equal(s.endMs - s.startMs, s.durationMs);
      assert.equal(s.durationSeconds * 1000, s.durationMs);
      assert.ok(s.durationSeconds >= 2);
      if (i > 0) assert.equal(s.startMs, p.scenes[i - 1].endMs);
    });
  }
});

test("scene structure: hook first, cta last, explain scenes in between", () => {
  const p = plan("Photosynthesis", 60);
  assert.equal(p.scenes[0].role, "hook");
  assert.equal(p.scenes[1].role, "setup");
  assert.equal(p.scenes.at(-2).role, "recap");
  assert.equal(p.scenes.at(-1).role, "cta");
  assert.ok(p.scenes.some((s) => s.role === "explain"));
});

test("every scene has all required production fields and Bengali narration", () => {
  const p = plan("বৃষ্টি কীভাবে হয়", 60);
  for (const s of p.scenes) {
    assert.match(s.voiceover.bn, BENGALI);
    for (const k of ["visual", "camera", "characterAction", "background"]) {
      assert.equal(typeof s[k], "string");
      assert.ok(s[k].length > 0, `${s.id}.${k}`);
    }
    assert.ok(Array.isArray(s.soundEffects) && s.soundEffects.length > 0);
    assert.ok(s.captions.length > 0);
  }
});

test("captions are ordered, non-overlapping and inside their scene", () => {
  const p = plan("How black holes form", 90);
  let prevEnd = 0;
  let expectedIndex = 1;
  for (const s of p.scenes) {
    for (const c of s.captions) {
      assert.equal(c.index, expectedIndex++);
      assert.ok(c.startMs >= s.startMs && c.endMs <= s.endMs, `${s.id} caption outside scene`);
      assert.ok(c.endMs > c.startMs);
      assert.ok(c.startMs >= prevEnd);
      prevEnd = c.endMs;
    }
    assert.equal(s.captions.map((c) => c.text).join(" ").replace(/\s+/g, " "), s.voiceover.bn.replace(/\s+/g, " "));
  }
});

test("SRT output matches the caption count and format", () => {
  const p = plan("Gravity", 45);
  const blocks = p.captionsSrt.split("\n\n");
  assert.equal(blocks.length, p.scenes.flatMap((s) => s.captions).length);
  assert.match(blocks[0], /^1\n\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}\n/);
});

test("punctuation inside the topic does not split a caption", () => {
  const p = plan("What is AI? A beginner guide", 60);
  const hook = p.scenes[0];
  assert.ok(hook.captions[0].text.startsWith("“What is AI? A"));
});

test("explain scenes carry a factSlot and the plan states its limitations honestly", () => {
  const p = plan("Gravity", 60);
  for (const s of p.scenes.filter((x) => x.role === "explain")) assert.ok(s.factSlot?.instruction);
  assert.equal(p.meta.generator.aiGenerated, false);
  const text = p.meta.limitations.join(" ");
  assert.match(text, /does not generate voice audio, render video, read YouTube analytics or research trends/);
});

test("concept, hook and ending are filled in and consistent with the scenes", () => {
  const p = plan("Gravity", 60);
  assert.equal(p.concept.hook.sceneId, p.scenes[0].id);
  assert.equal(p.concept.hook.voiceoverBn, p.scenes[0].voiceover.bn);
  assert.equal(p.ending.sceneId, p.scenes.at(-1).id);
  assert.equal(p.concept.titleOptionsBn.length, 3);
  assert.match(p.ending.closingLineBn, BENGALI);
});

test("defaults: duration 60 and style 2d-cartoon", () => {
  const p = buildAnimationPlan(validateInput({ topic: "Gravity" }));
  assert.equal(p.meta.totalDurationSeconds, 60);
  assert.equal(p.meta.style, "2d-cartoon");
});

test("topic whitespace and control characters are normalised", () => {
  const v = validateInput({ topic: "  Gra\u0000vity \n  works  " });
  assert.equal(v.topic, "Gra vity works");
});

test("invalid input is rejected with specific details", () => {
  const bad = [
    [{}, /topic/],
    [{ topic: 42 }, /topic/],
    [{ topic: "ab" }, /topic/],
    [{ topic: "x".repeat(201) }, /topic/],
    [{ topic: "Gravity", duration: 3 }, /duration/],
    [{ topic: "Gravity", duration: 601 }, /duration/],
    [{ topic: "Gravity", duration: 60.5 }, /whole number/],
    [{ topic: "Gravity", duration: "60" }, /duration/],
    [{ topic: "Gravity", duration: NaN }, /duration/],
    [{ topic: "Gravity", style: "3d" }, /style/],
    [{ topic: "Gravity", style: "__proto__" }, /style/],
    [null, /arguments/],
    [[], /arguments/],
    ["Gravity", /arguments/],
  ];
  for (const [input, pattern] of bad) {
    assert.throws(
      () => validateInput(input),
      (e) => e instanceof PlanInputError && e.details.some((d) => pattern.test(d))
    );
  }
});

test("runMakeAnimationPlan returns MCP results: JSON on success, isError on bad input", () => {
  const ok = runMakeAnimationPlan({ topic: "Gravity", duration: 30 });
  assert.equal(ok.isError, undefined);
  assert.equal(ok.content[0].type, "text");
  assert.equal(JSON.parse(ok.content[0].text).meta.totalDurationSeconds, 30);

  const bad = runMakeAnimationPlan({ topic: "x", duration: 3 });
  assert.equal(bad.isError, true);
  const body = JSON.parse(bad.content[0].text);
  assert.equal(body.error.code, "INVALID_INPUT");
  assert.equal(body.error.details.length, 2);
});

test("runMakeAnimationPlan never throws, even for hostile arguments", () => {
  for (const arg of [undefined, null, 5, "x", { topic: {} }, { topic: "Gravity", duration: {} }]) {
    const r = runMakeAnimationPlan(arg);
    assert.equal(r.isError, true);
  }
});

test("default 60s plan has no too_fast scenes and the hook is not left mostly silent", () => {
  const p = plan("How black holes form", 60);
  assert.ok(p.scenes.every((s) => s.voiceover.pacing !== "too_fast"));
  assert.notEqual(p.scenes[0].voiceover.pacing, "sparse");
  assert.match(p.concept.titleOptionsBn[2], /^১ মিনিটে /);
});
