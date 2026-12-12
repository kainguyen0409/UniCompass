import assert from "node:assert/strict";
import test from "node:test";
import { runAssistant, type ModelCall } from "../src/assistant/agent.js";
import { AssistantError, config } from "../src/assistant/contracts.js";
import { buildEvidence } from "../src/assistant/evidence.js";
import { createTools, programKey, type Readers } from "../src/assistant/tools.js";
import { benchmarks, benchmarkSources } from "../src/data/admissions2025.js";

const student = { interests: { universityIds: [], categoryIds: [] }, completedTaskIds: ["start"] };
const db: Readers = {
  benchmarks: async () => benchmarks,
  sources: async () => benchmarkSources,
  milestones: async () => []
};
const search = { query: "", universityIds: [], categoryIds: [], useSavedInterests: false };
const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data), "utf8");
const answer = { sections: [{ text: "Dữ liệu 2025.", sourceIds: [] as string[] }], programRefs: [] as string[], milestoneIds: [] as string[] };

async function chat(lookups: [string, unknown][], reply = answer, readers = db, message = "Tìm ngành đại học.") {
  const requests: Parameters<ModelCall>[0][] = [];
  const model: ModelCall = async p => {
    assert.ok(bytes(p) <= config().maxInput);
    requests.push(structuredClone(p));
    const step = lookups[requests.length - 1];
    assert.equal(!!p.tools, !!step);
    const output = step ? [{ type: "function_call", call_id: String(requests.length), name: step[0], arguments: JSON.stringify(step[1]) }] : [];
    return { status: "completed", output, output_text: JSON.stringify(reply) } as Awaited<ReturnType<ModelCall>>;
  };
  const result = await runAssistant({ message, history: [] }, student, new AbortController().signal, model, readers);
  const input = requests.at(-1)!.input as {content: string}[];
  const { evidence } = JSON.parse(input.at(-1)!.content);
  return { ...result, evidence, requests };
}

test("IT-E10 has three distinct methods in two calls, with complete database cards and links", async () => {
  const records = benchmarks.filter(r => r.code === "IT-E10");
  const programRef = programKey(records[0]);
  const result = await chat([["search_programs", { ...search, universityIds: ["hust"], query: "IT-E10" }]],
    { ...answer, programRefs: [programRef] }, db, "Điểm chuẩn IT-E10 tại HUST theo từng phương thức năm 2025?");
  assert.equal(result.metrics.calls, 2);
  assert.deepEqual(result.answer.programs, [{ programRef, records }]);
  assert.deepEqual(result.answer.sources, benchmarkSources.filter(s => s.id === "SOICT25"));
  const { programs, notes } = result.evidence;
  assert.equal(programs.length, 1);
  assert.equal(programs[0].methods.length, 3);
  for (const [i, method] of programs[0].methods.entries()) {
    const row = records[i];
    assert.deepEqual([method.methodLabel, method.score, method.scale, method.subjectGroups, method.sourceId, notes[method.noteId]],
      [row.methodLabel, row.score, row.scale, row.subjectGroups, row.sourceId, row.note]);
  }
  assert.ok(!JSON.stringify(result.evidence).includes("https://"));
});

test("a computing list samples both schools, reports the full count, and cuts evidence bytes by at least 70%", async () => {
  const query = { ...search, universityIds: ["hust", "uet"], categoryIds: ["computing"], detailLevel: "summary" };
  const { evidence, metrics } = await chat([["search_programs", query]], answer, db, "Tìm các chương trình CNTT ở UET và HUST.");
  assert.equal(metrics.calls, 2);
  assert.deepEqual(evidence.searchSummary, { total: 18, returned: 12, partial: true });
  assert.equal(evidence.programs.length, 12);
  for (const id of query.universityIds) {
    assert.equal(evidence.programs.filter((p: any) => p.university === id).length, 6);
  }
  assert.ok(evidence.programs.every((p: any) => !p.methods && !p.records && p.sourceIds.length));
  const full = {
    programs: evidence.programs.map(({programRef}: {programRef:string}) => ({
      programRef, records: benchmarks.filter(r => programKey(r) === programRef)
    })),
    sources: benchmarkSources.filter(s => evidence.sources.some((item: any) => item.id === s.id))
  };
  assert.ok(bytes(evidence) <= bytes(full) * 0.3);
});

test("dependent lookups upgrade one summary and keep explicitly requested metadata free of URLs", async () => {
  const ref = programKey(benchmarks.find(r => r.code === "CN1")!);
  const { evidence, requests, answer: result } = await chat([
    ["search_programs", { ...search, universityIds: ["uet"], detailLevel: "summary", moreLookups: true }],
    ["get_program_details", { programRef: ref, moreLookups: true }],
    ["get_sources", { sourceIds: ["UET25", "UET25"], moreLookups: true }],
    ["get_sources", { sourceIds: ["FTU25"] }]
  ], { ...answer, sections: [{text: "Nguồn UET", sourceIds: ["UET25"]}] });
  assert.deepEqual(evidence.programs.filter((p: any) => p.methods).map((p: any) => p.programRef), [ref]);
  assert.equal(evidence.sources.length, 2);
  assert.ok(evidence.sources.every((s: any) => s.publishedAt && s.verifiedAt && s.note));
  assert.ok(!JSON.stringify(requests).includes("https://tuyensinh."));
  assert.ok(result.sources[0].url);
});

test("overlapping FTU searches retain converted-score caveats, native scales and unique notes", async () => {
  const tools = createTools(student, db);
  for (const query of ["KTEH1_1", "KTQH1_1", "NNAH1_1", "KTEH1"]) {
    await tools.execute("search_programs", { ...search, universityIds: ["ftu"], query, detailLevel: "details" });
  }
  const evidence = buildEvidence(tools, () => true);
  assert.deepEqual(evidence.searchSummary, { total: 3, returned: 3, partial: false });
  const hsa = evidence.programs.map((p: any) => p.methods.find((m: any) => m.methodLabel.includes("HSA")));
  assert.deepEqual(hsa.map(m => m.scale), [30, 30, 40]);
  assert.equal(hsa[0].noteId, hsa[1].noteId);
  assert.notEqual(hsa[0].noteId, hsa[2].noteId);
  for (const m of hsa) assert.match(evidence.notes![m.noteId], /không phải điểm HSA gốc/i);
});

test("roadmap progress is compact while instruction requests keep checklists and explanations", async () => {
  const milestones = ["start", "next"].map(id => ({
    id, title: id, phase: "register", status: "later", displayDate: "06/2025", routeIds: ["hsa"],
    sourceIds: ["UET25"], plainLanguage: "Kiểm tra thông tin.", checklist: ["Đăng nhập"]
  }));
  for (const detailLevel of ["summary", "details"]) {
    const result = await chat([["get_my_roadmap", {route:"hsa", detailLevel}]],
      {...answer, milestoneIds:["next"]}, {...db, milestones:async () => milestones}, "Lộ trình HSA của tôi?");
    assert.equal(result.metrics.calls, 2);
    assert.deepEqual(result.evidence.milestones.map((m: any) => m.status), ["complete", "next"]);
    assert.equal(result.evidence.milestoneSummary.completed, 1);
    assert.deepEqual(result.answer.milestones[0], {...milestones[1], status:"next"});
    assert.equal("checklist" in result.evidence.milestones[1], detailLevel === "details");
    assert.equal("plainLanguage" in result.evidence.milestones[1], detailLevel === "details");
  }
});

test("three broad searches fit under the default byte limit and retain all schools", async () => {
  const ids = ["hust", "neu", "ftu"];
  const result = await chat(ids.map((id, i) => ["search_programs", {...search, universityIds:[id], moreLookups:i < 2}]));
  assert.equal(result.metrics.calls, 4);
  assert.equal(result.evidence.searchSummary.partial, true);
  assert.deepEqual(result.evidence.programs.slice(0, 3).map((p: any) => p.university), ids);
  assert.equal(result.evidence.searchSummary.returned, result.evidence.programs.length);
});

test("a dependent lookup can continue after trimming a large multi-school search output", async () => {
  const rows = benchmarks.filter(r => r.code === "CN1" || r.code === "IT-E10");
  const extra = { ...rows[0], programId: "long", program: "đ".repeat(20_000) };
  const readers = { ...db, benchmarks: async () => [...rows, extra] };
  const { requests, evidence } = await chat([
    ["search_programs", { ...search, detailLevel: "summary", moreLookups: true }],
    ["get_sources", { sourceIds: ["UET25"], moreLookups: true }],
    ["get_sources", { sourceIds: ["SOICT25"] }]
  ], answer, readers);
  for (const request of requests.slice(1, 3)) {
    const outputs = request.input as {type: string, call_id: string, output: string}[];
    const item = outputs.find(x => x.type === "function_call_output" && x.call_id === "1")!;
    const sample = JSON.parse(item.output);
    assert.equal(sample.partial, true);
    assert.equal(sample.total, 3);
    assert.equal(sample.returned, 2);
    assert.deepEqual(sample.programs.map((p: any) => p.university), ["uet", "hust"]);
  }
  assert.deepEqual(evidence.searchSummary, {total:3, returned:2, partial:true});
});

test("byte trimming removes entire programs and their sources, and rejects hidden references", async () => {
  const keep = benchmarks.filter(r => r.code === "IT-E10" || r.code === "CN1");
  const large = { ...keep[0], programId: "big", code: "big", sourceId: "hidden", note: "đ".repeat(20_000) };
  const readers = { ...db, benchmarks: async () => [keep[0], large, ...keep.slice(1)],
    sources: async () => [...benchmarkSources, {...benchmarkSources[0], id:"hidden"}] };
  const steps: [string, unknown][] = [["search_programs", search]];
  const { evidence } = await chat(steps, answer, readers);
  assert.deepEqual(evidence.searchSummary, {total:3, returned:2, partial:true});
  assert.equal(evidence.programs.find((p: any) => p.code === "IT-E10").methods.length, 3);
  assert.deepEqual(new Set(evidence.sources.map((s: any) => s.id)), new Set(["UET25", "SOICT25"]));
  const invalid = (e: unknown) => e instanceof AssistantError && e.status === 502;
  await assert.rejects(chat(steps, {...answer, programRefs:[programKey(large)]}, readers), invalid);
  await assert.rejects(chat(steps, {...answer, sections:[{text:"Sai",sourceIds:["hidden"]}]}, readers), invalid);
  await assert.rejects(chat(steps, answer, {...readers, benchmarks:async () => [large]}),
    (e: unknown) => e instanceof AssistantError && e.status === 413);
});
